/**
 * ============================================================
 * rag/embeddings.js —— embedding 接入层（可切换 provider + 缓存）
 * ============================================================
 *
 * 【为什么要一层封装】
 *   1. 换 provider 只改 baseURL（国内模型走 OpenAI 兼容协议）
 *   2. 不用 key 也能学：MockEmbedding 用确定性哈希生成假向量，
 *      整个 RAG 链路（检索→引用→前端）照样能跑通、能写测试
 *   3. 缓存：同一段文本反复 embedding 很贵也很慢
 *
 * 【缓存 key 怎么设计】
 *   key = hash(model + text)
 *   ★ model 必须在 key 里 —— 换 embedding 模型后旧缓存全部失效，
 *     否则会拿 A 模型的向量配 B 模型的阈值，排序全乱。
 *
 * 【维度】
 *   不同模型维度不同（bge-m3=1024 / text-embedding-v3=1024或可变 /
 *   nomic-embed-text=768 / text-embedding-3-small=1536）。
 *   ★ 索引和查询必须同维度，不同维度直接报错而不是悄悄算错。
 */

import { createHash } from 'node:crypto'
import { createOpenAI } from '@ai-sdk/openai'
import { cosineSimilarity } from './similarity.js'

/**
 * 确定性哈希 embedding（不需要 API key）。
 *
 * 原理：把文本按 unicode 码点分桶，每桶累加一个由 (桶索引, 码点) 决定的伪随机数，
 * 再归一化。这样同一段文本永远得到同一个向量，不同文本得到不同向量。
 *
 * ★ 它没有语义能力 —— 「退款政策」和「怎么退钱」不会靠近。
 *   所以它只能用来验证「链路通不通」，不能用来验证「检索准不准」。
 *   3.5 的调参对比必须用真实 embedding 重跑一遍。
 */
export class MockEmbedding {
  constructor(options = {}) {
    this.dim = options.dim ?? 64
    this.model = options.model ?? 'mock-hash-embedding'
  }

  /**
   * @param {string} text
   * @returns {Promise<number[]>}
   */
  async embed(text) {
    if (typeof text !== 'string') {
      throw new TypeError('MockEmbedding.embed: text 必须是字符串')
    }
    const vec = new Array(this.dim).fill(0)
    if (text.length === 0) return vec

    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      // 用字符码同时决定「落在哪个维度」和「加多少」，保证确定性
      const dim = (code * 31 + i) % this.dim
      const weight = 1 + ((code % 17) / 17)
      vec[dim] += weight
    }
    // 归一化，让余弦相似度落在合理范围
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0))
    if (norm === 0) return vec
    return vec.map((v) => v / norm)
  }

  /**
   * 批量 embedding。
   * @param {string[]} texts
   * @returns {Promise<number[][]>}
   */
  async embedMany(texts) {
    const out = []
    for (const t of texts) out.push(await this.embed(t))
    return out
  }
}

/**
 * 真实 embedding provider（走 OpenAI 兼容协议）。
 *
 * 国内模型：
 *   阿里 DashScope  baseURL: https://dashscope.aliyuncs.com/compatible-mode/v1
 *                     model:    text-embedding-v3
 *   智谱            baseURL: https://open.bigmodel.cn/api/paas/v4
 *                     model:    embedding-3
 *   Ollama 本地      baseURL: http://localhost:11434/v1
 *                     model:    bge-m3 或 nomic-embed-text
 *
 * ⚠️ 不要用 qwen2.5:7b / deepseek-chat 这类对话模型做 embedding ——
 *    它们没有 embeddings 接口，也不产出稳定的句向量。
 */
export class OpenAIEmbedding {
  /**
   * @param {object} options
   * @param {string} options.apiKey
   * @param {string} options.baseURL
   * @param {string} options.model
   */
  constructor(options) {
    const { apiKey, baseURL, model } = options
    if (!apiKey) throw new Error('OpenAIEmbedding: apiKey 必填')
    if (!model) throw new Error('OpenAIEmbedding: model 必填')
    this.model = model
    this.provider = createOpenAI({ apiKey, baseURL })
  }

  async embed(text) {
    const res = await this.provider.embedding(this.model, { value: text })
    return res.embedding
  }

  async embedMany(texts) {
    const res = await this.provider.embedding(this.model, { value: texts })
    return res.embeddings
  }
}

/**
 * 带缓存的 embedding 包装器。
 */
export class CachedEmbedding {
  /**
   * @param {{model:string, embed:(t:string)=>Promise<number[]>, embedMany?:(t:string[])=>Promise<number[][]>}} inner
   */
  constructor(inner) {
    this.inner = inner
    this.cache = new Map()
    this.hits = 0
    this.misses = 0
  }

  /** key 必须包含 model：换模型 = 缓存全部失效 */
  key(text) {
    return `${this.inner.model}::${createHash('sha1').update(text).digest('hex')}`
  }

  async embed(text) {
    const k = this.key(text)
    if (this.cache.has(k)) {
      this.hits++
      return this.cache.get(k)
    }
    this.misses++
    const v = await this.inner.embed(text)
    this.cache.set(k, v)
    return v
  }

  async embedMany(texts) {
    const out = []
    for (const t of texts) out.push(await this.embed(t))
    return out
  }

  /** 缓存统计（面试可讲：命中率、成本） */
  stats() {
    const total = this.hits + this.misses
    return {
      hits: this.hits,
      misses: this.misses,
      size: this.cache.size,
      hitRate: total === 0 ? 0 : this.hits / total,
    }
  }
}

/**
 * 根据环境变量创建 embedding provider。
 *
 * @param {object} [env=process.env]
 * @returns {Promise<{provider: object, model: string, dimension: number|null, mocked: boolean}>}
 */
export async function createEmbeddingProvider(env = process.env) {
  const apiKey = env.EMBEDDING_API_KEY ?? env.LLM_API_KEY
  const baseURL = env.EMBEDDING_BASE_URL ?? env.LLM_BASE_URL
  const model = env.EMBEDDING_MODEL

  if (!model || !apiKey || !baseURL) {
    // 没有任何 embedding 配置 → 用 mock，保证「不用 key 也能跑全链路」
    const mock = new MockEmbedding({ dim: Number(env.EMBEDDING_DIM ?? 64) })
    return {
      provider: mock,
      model: mock.model,
      dimension: mock.dim,
      mocked: true,
    }
  }

  const inner = new OpenAIEmbedding({ apiKey, baseURL, model })
  const provider = new CachedEmbedding(inner)
  // 探一次拿到真实维度
  const probe = await provider.embed('dimension probe')
  return {
    provider,
    model,
    dimension: probe.length,
    mocked: false,
  }
}

/**
 * 校验「索引维度」与「查询维度」是否一致。
 * @param {number} indexDim
 * @param {number} queryDim
 */
export function assertSameDimension(indexDim, queryDim) {
  if (indexDim !== queryDim) {
    throw new TypeError(
      `向量维度不一致：索引 ${indexDim} 维，查询 ${queryDim} 维。` +
        `换 embedding 模型后必须重建索引。`,
    )
  }
}

export { cosineSimilarity }
