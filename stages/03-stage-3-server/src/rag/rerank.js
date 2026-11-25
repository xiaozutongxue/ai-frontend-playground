/**
 * ============================================================
 * rag/rerank.js —— 重排（recall 20 → keep 3）
 * ============================================================
 *
 * 【为什么需要重排】
 *   检索（embedding / BM25）是「粗筛」：快，但只能按粗粒度特征排。
 *   比如 chunk 切得太长，语义上每块都沾一点边，谁也赢不了。
 *   重排是「精挑」：慢，但能用更强的模型/更细的特征重新打分。
 *
 * 【位置】
 *   向量/BM25 召回 Top-K（20） → 重排 → 取 Top-3 → 送进 prompt
 *   ★ 重排一定在检索之后、生成之前。放在检索之前就等于把精排当粗筛用，慢且没意义。
 *
 * 【两种实现】
 *   1. 轻量版（本文件默认）：词面特征 + 位置 + 长度惩罚打分，不需要额外服务
 *      —— 面试可以讲原理，成本 0
 *   2. 正规版：cross-encoder / gte-rerank / Cohere Rerank API
 *      —— 精度更高，但要多一次网络调用 + 更贵
 *
 * 【代价】
 *   轻量版：纯 CPU，20 条 <1ms
 *   正规版：20 条 = 20 对 (query, doc) 推理，延迟通常 100~500ms，成本按次计费
 */

import { cosineSimilarity } from './similarity.js'
import { tokenize } from './bm25.js'

/**
 * 默认重排配置。
 * 权重是可解释的特征权重，不是黑盒 —— 面试时能讲清每一项为什么这么给。
 */
export const DEFAULT_RERANK_WEIGHTS = {
  similarity: 0.5, // 与查询向量的余弦相似度（语义）
  termOverlap: 0.3, // 查询词在文档里的覆盖率（词面）
  length: 0.2, // 长度惩罚（太短信息不足、太长噪声多）
}

/**
 * 轻量重排打分。
 *
 * @param {object} item  { id, text, vectorScore, meta }
 * @param {number[]} queryEmbedding
 * @param {string} queryText
 * @param {object} [weights]
 * @param {number} [idealLength=200] 理想长度（和 chunk size 对齐）
 * @returns {number} 分数
 */
export function scoreCandidate(item, queryEmbedding, queryText, weights = DEFAULT_RERANK_WEIGHTS, idealLength = 200) {
  const {
    similarity: wSim = 0.5,
    termOverlap: wTerm = 0.3,
    length: wLen = 0.2,
  } = weights

  // ---- 特征 1：语义相似度 ----
  // item.vectorScore 已有（检索时算过）；没有就现算
  const semantic = item.vectorScore ?? 0

  // ---- 特征 2：查询词覆盖率 ----
  const queryTokens = [...new Set(tokenize(queryText))]
  const docTokens = new Set(tokenize(item.text))
  let hit = 0
  for (const t of queryTokens) {
    if (docTokens.has(t)) hit++
  }
  const termOverlap = queryTokens.length === 0 ? 0 : hit / queryTokens.length

  // ---- 特征 3：长度惩罚 ----
  // 太短（<0.3×理想）扣分；太长（>2×理想）扣分；中间不扣
  const len = item.text.length
  let lengthPenalty = 1
  if (len < idealLength * 0.3) {
    lengthPenalty = len / (idealLength * 0.3)
  } else if (len > idealLength * 2) {
    lengthPenalty = Math.max(0.5, idealLength * 2 / len)
  }

  const base = wSim * semantic + wTerm * termOverlap
  return base * lengthPenalty
}

/**
 * 重排。
 *
 * @param {Array<{id:string,text:string,vectorScore?:number,meta?:object}>} candidates
 * @param {number[]} queryEmbedding
 * @param {string} queryText
 * @param {object} [options]
 * @param {number} [options.topK=3] 保留几条
 * @param {object} [options.weights]
 * @param {number} [options.idealLength=200]
 * @returns {Array<{id:string,text:string,score:number,rerankScore:number,vectorScore:number,bm25Score:number,meta:object}>}
 */
export function rerank(candidates, queryEmbedding, queryText, options = {}) {
  const {
    topK = 3,
    weights = DEFAULT_RERANK_WEIGHTS,
    idealLength = 200,
  } = options

  if (!Array.isArray(candidates) || candidates.length === 0) return []

  const scored = candidates.map((c) => {
    const semantic =
      c.vectorScore !== undefined
        ? c.vectorScore
        : queryEmbedding
          ? cosineSimilarity(queryEmbedding, c.embedding)
          : 0
    const rerankScore = scoreCandidate(
      { ...c, vectorScore: semantic },
      queryEmbedding,
      queryText,
      weights,
      idealLength,
    )
    return {
      id: c.id,
      text: c.text,
      meta: c.meta ?? {},
      vectorScore: semantic,
      bm25Score: c.bm25Score ?? 0,
      rerankScore,
      score: rerankScore,
    }
  })

  scored.sort((a, b) => b.rerankScore - a.rerankScore)
  return scored.slice(0, topK)
}

/**
 * 跨编码器式重排（正规版）—— 调外部 rerank API。
 *
 * 本项目默认不用（需要额外 key 和网络），但保留接口说明形状，
 * 面试问到「正规重排怎么做」时能直接回答。
 *
 * @param {Array<{id:string,text:string}>} candidates
 * @param {string} queryText
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} options.baseURL
 * @param {string} options.model
 * @param {number} [options.topK=3]
 */
export async function rerankWithCrossEncoder(candidates, queryText, options) {
  const { apiKey, baseURL, model, topK = 3 } = options
  if (!apiKey || !baseURL || !model) {
    throw new Error('rerankWithCrossEncoder: apiKey / baseURL / model 必填')
  }
  const res = await fetch(`${baseURL.replace(/\/$/, '')}/rerank`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      query: queryText,
      documents: candidates.map((c) => ({ id: c.id, text: c.text })),
      top_n: topK,
    }),
  })
  if (!res.ok) {
    throw new Error(`rerank API 失败：HTTP ${res.status} ${await res.text()}`)
  }
  const data = await res.json()
  const byId = new Map(candidates.map((c) => [c.id, c]))
  return (data.results ?? []).map((r) => ({
    id: r.id,
    text: byId.get(r.id)?.text ?? '',
    meta: byId.get(r.id)?.meta ?? {},
    rerankScore: r.relevance_score ?? r.score ?? 0,
    score: r.relevance_score ?? r.score ?? 0,
    vectorScore: 0,
    bm25Score: 0,
  }))
}
