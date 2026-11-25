/**
 * ============================================================
 * rag/bm25.js —— 手写 BM25 关键词检索
 * ============================================================
 *
 * 【BM25 在 RAG 里的角色】
 * 向量检索解决「换个说法也能找到」（语义召回）
 * BM25    解决「一字不差也能找到」（精确召回）
 * 混合检索 = 两者归一化后加权求和
 *
 * 纯向量检索会漏掉的东西（真实项目最高频的 bug）：
 *   - 订单号 20241112
 *   - 错误码 E_TIMEOUT_504
 *   - 人名、产品型号
 * 因为 embedding 是「语义」表示，这些符号串在向量空间里彼此挨得很近，分不开。
 *
 * 【BM25 公式】
 *
 *   score(D, Q) = Σ IDF(qi) × ( f(qi,D) × (k1+1) ) / ( f(qi,D) + k1 × (1 - b + b × |D|/avgdl) )
 *
 *   f(qi,D)  词 qi 在文档 D 中出现的次数（词频）
 *   |D|      文档 D 的长度（词数）
 *   avgdl    所有文档的平均长度
 *   k1 (≈1.5) 词频饱和系数：词频收益会递减，不会无限增长
 *   b (≈0.75)  长度归一化系数：长文档不会因为词多就天然占便宜
 *   IDF(qi)  逆文档频率：词越罕见，权重越高
 *
 * 【两个参数的直觉】
 *   k1=0 → 词频完全不计数（退化成只看 IDF）
 *   k1→∞ → 词频线性计数（不做饱和）
 *   k1=1.5 → 词频出现 2 次的收益约为 1 次的 1.6 倍，3 次以后收益递减
 *
 *   b=0 → 不做长度归一化（短文档天然高分）
 *   b=1 → 完全按长度归一化（长文档惩罚过度）
 *   b=0.75 → 通用起点
 *
 * 【中文分词】
 * 中文没有空格分隔。这里用两种策略：
 *   - Intl.Segmenter（Node 16+ 内置）：按词典切，中文效果最好
 *   - bigram 兜底：切二元组，不需要词典，召回略高但有噪声
 * 两者都实现，默认优先 Segmenter。
 */

/** BM25 默认参数（教材通用起点） */
export const DEFAULT_BM25_K1 = 1.5
export const DEFAULT_BM25_B = 0.75

/**
 * 中文分词。
 *
 * @param {string} text
 * @param {object} [options]
 * @param {boolean} [options.useSegmenter=true] 优先用 Intl.Segmenter
 * @returns {string[]} 词数组
 */
export function tokenize(text, options = {}) {
  const { useSegmenter = true } = options
  if (typeof text !== 'string' || text === '') return []

  const tokens = []

  if (useSegmenter && typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      const seg = new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      for (const s of seg.segment(text)) {
        // isWordLike 过滤掉标点和空白
        if (s.isWordLike && s.segment.length > 0) {
          tokens.push(s.segment.toLowerCase())
        }
      }
      if (tokens.length > 0) return tokens
    } catch {
      // 某些 Node 版本/ICU 数据缺失时会抛错，走 bigram 兜底
    }
  }

  return bigramTokenize(text)
}

/**
 * bigram 分词兜底：把中文切成相邻两字组合。
 * 优点：不需要词典，永远可用。
 * 缺点：有噪声（「退款」会被切成「退款」和「款政」这种，但只有相邻组合还算能用）。
 */
export function bigramTokenize(text) {
  const cleaned = text.toLowerCase()
  const tokens = []

  // 先把连续的英文/数字当成一个词（订单号、错误码这类必须整体保留）
  const latinWords = cleaned.match(/[a-z0-9_.-]+/g) ?? []
  tokens.push(...latinWords)

  // 中文部分：单字 + 二元组
  const cjk = cleaned.replace(/[a-z0-9_.\-\s]/g, '')
  for (let i = 0; i < cjk.length; i++) {
    tokens.push(cjk[i])
    if (i + 1 < cjk.length) {
      tokens.push(cjk.slice(i, i + 2))
    }
  }
  return tokens
}

/**
 * BM25 索引。
 *
 * 用法：
 *   const index = new BM25Index()
 *   index.add({ id: 'c1', text: '...' })
 *   index.addMany([...])
 *   const results = index.search('订单 20241112', 10)
 */
export class BM25Index {
  /**
   * @param {object} [options]
   * @param {number} [options.k1=1.5]
   * @param {number} [options.b=0.75]
   */
  constructor(options = {}) {
    this.k1 = options.k1 ?? DEFAULT_BM25_K1
    this.b = options.b ?? DEFAULT_BM25_B
    /** @type {Array<{id:string, text:string, tokens:string[], length:number, meta:object}>} */
    this.docs = []
    /** @type {Map<string, number>} 词 → 包含该词的文档数 */
    this.df = new Map()
    /** @type {Map<string, Map<string, number>>} 词 → (docId → 词频) */
    this.tf = new Map()
  }

  get size() {
    return this.docs.length
  }

  /** 平均文档长度 */
  get avgdl() {
    if (this.docs.length === 0) return 0
    let total = 0
    for (const d of this.docs) total += d.length
    return total / this.docs.length
  }

  /**
   * 加入一篇文档。
   * @param {{id:string, text:string, [key:string]:any}} doc
   */
  add(doc) {
    if (!doc || typeof doc.text !== 'string') {
      throw new TypeError('BM25Index.add: doc.text 必须是字符串')
    }
    const tokens = tokenize(doc.text)
    const meta = { ...doc }
    delete meta.text

    this.docs.push({
      id: doc.id,
      text: doc.text,
      tokens,
      length: tokens.length,
      meta,
    })

    // 统计词频和文档频率
    const seen = new Set()
    for (const tok of tokens) {
      if (!this.tf.has(tok)) this.tf.set(tok, new Map())
      const m = this.tf.get(tok)
      m.set(doc.id, (m.get(doc.id) ?? 0) + 1)
      if (!seen.has(tok)) {
        seen.add(tok)
        this.df.set(tok, (this.df.get(tok) ?? 0) + 1)
      }
    }
    return this
  }

  /** 批量加入 */
  addMany(docs) {
    for (const d of docs) this.add(d)
    return this
  }

  /**
   * 逆文档频率。
   *
   * 标准 BM25 用 log((N - df + 0.5) / (df + 0.5) + 1)（Lucene 变体），
   * 加上 +1 保证结果非负 —— 词出现在一半以上文档里时，
   * 原始公式会算出负数（这类词几乎没有区分度，应该是 0 而不是负分）。
   */
  idf(term) {
    const N = this.docs.length
    const df = this.df.get(term) ?? 0
    if (df === 0) return 0
    return Math.log(1 + (N - df + 0.5) / (df + 0.5))
  }

  /**
   * 给单篇文档打分。
   * @param {object} doc
   * @param {string[]} queryTokens
   */
  score(doc, queryTokens) {
    let score = 0
    const avgdl = this.avgdl
    if (avgdl === 0) return 0

    for (const q of queryTokens) {
      const f = this.tf.get(q)?.get(doc.id) ?? 0
      if (f === 0) continue
      const idf = this.idf(q)
      const norm = 1 - this.b + this.b * (doc.length / avgdl)
      score += idf * ((f * (this.k1 + 1)) / (f + this.k1 * norm))
    }
    return score
  }

  /**
   * 检索。
   *
   * @param {string} query
   * @param {number} [topK=10]
   * @param {object} [options]
   * @param {boolean} [options.useSegmenter=true]
   * @returns {Array<{id:string, score:number, meta:object, text:string}>}
   */
  search(query, topK = 10, options = {}) {
    if (this.docs.length === 0) return []
    const queryTokens = tokenize(query, options)
    if (queryTokens.length === 0) return []

    const scored = this.docs.map((doc) => ({
      id: doc.id,
      score: this.score(doc, queryTokens),
      meta: doc.meta,
      text: doc.text,
    }))

    // 只保留有分的（score > 0），按分数降序
    const hit = scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)

    return hit.slice(0, topK)
  }
}

/**
 * 便捷函数：一次性建索引并检索。
 *
 * @param {Array<{id:string, text:string}>} docs
 * @param {string} query
 * @param {number} [topK=10]
 */
export function bm25Search(docs, query, topK = 10) {
  const index = new BM25Index()
  index.addMany(docs)
  return index.search(query, topK)
}
