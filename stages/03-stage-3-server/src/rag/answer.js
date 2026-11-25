/**
 * ============================================================
 * rag/answer.js —— 引用注入 + 引用白名单 + 诚实降级
 * ============================================================
 *
 * 【★ 引用编号必须由后端分配】
 *   错误做法：把「[1] [2]」直接交给模型，让它自己决定编号。
 *     → 模型会造出 [3] [99]，前端渲染出来就是死链。
 *   正确做法：
 *     1. 后端给检索结果编号：{ citationId: 1, chunkId: 'c_orders_3', ... }
 *     2. 把带编号的文本发给模型，并告诉它「只能引用已给编号」
 *     3. 模型输出 [1] [2]
 *     4. 后端解析输出里的 [n]，用白名单过滤掉不存在的编号
 *     5. 后端把 { citationId → 真实 chunk 元数据 } 映射给前端
 *   ★ 模型负责「引用哪个」，后端负责「编号是什么」—— 职责不能混。
 *
 * 【诚实降级：四种情况】
 *   1. 检索为空            → 直接回答「知识库里没有相关内容」，不调模型
 *   2. 最高分低于阈值      → 同上，并说明「没找到足够相关的内容」
 *   3. 模型输出全是白名单外编号 → 视为无依据
 *   4. 模型明说「资料不足」 → 前端展示「基于 N 条资料生成」而不是伪装有依据
 *
 * 【为什么必须有降级】
 *   RAG 最大的风险不是答错，而是「一本正经地编」。
 *   检索不到还硬答 = 幻觉；诚实说不知道 = 可用产品。
 */

import { chunkDocuments } from './chunker.js'
import { HybridRetriever } from './retriever.js'
import { rerank } from './rerank.js'

/**
 * 构建带编号的资料上下文。
 *
 * @param {Array<{chunkId:string, source:string, section?:string, text:string}>} chunks
 * @returns {{context:string, citations:Array<{citationId:number, chunkId:string, source:string, section?:string, text:string}>}}
 */
export function buildContext(chunks) {
  const citations = chunks.map((c, i) => ({
    citationId: i + 1, // 编号从 1 开始，天然对齐模型习惯的 [1] [2]
    chunkId: c.chunkId,
    source: c.source,
    section: c.section,
    text: c.text,
  }))

  const context = citations
    .map((c) => {
      const loc = c.section ? `${c.source} / ${c.section}` : c.source
      return `[${c.citationId}] (来源：${loc})\n${c.text}`
    })
    .join('\n\n---\n\n')

  return { context, citations }
}

/**
 * RAG 系统提示词。
 *
 * 三条硬约束：
 *   1. 只根据资料回答，资料没说的不要编
 *   2. 每个结论后面标引用编号，如 [1] 或 [1][2]
 *   3. 资料不足就明说「提供的资料中没有相关信息」
 */
export const RAG_SYSTEM_PROMPT = `你是一个严格基于「参考资料」回答问题的客服助手。

必须遵守以下规则：
1. 只使用参考资料中的信息回答。参考资料里没有的内容，一律不要编造。
2. 每一条结论后面都要标注引用编号，格式为 [1] 或 [1][2]。编号只能来自参考资料中给出的编号。
3. 如果参考资料不足以回答问题，直接说明「提供的资料中没有相关信息」，不要猜测。
4. 不要引用资料中没有出现过的编号。
5. 回答要简洁、有条理，直接给结论。`

/**
 * 从模型输出里解析引用编号。
 *
 * @param {string} text 模型输出
 * @returns {number[]} 去重后的编号数组（升序）
 */
export function parseCitations(text) {
  if (typeof text !== 'string') return []
  const matches = text.match(/\[(\d{1,3})\]/g) ?? []
  const ids = new Set()
  for (const m of matches) {
    const n = Number(m.slice(1, -1))
    if (Number.isInteger(n) && n > 0) ids.add(n)
  }
  return [...ids].sort((a, b) => a - b)
}

/**
 * 引用白名单过滤。
 *
 * 只保留真实存在过的 citationId；模型编的 [99] 直接丢掉。
 *
 * @param {number[]} parsedIds
 * @param {Array<{citationId:number}>} citations
 * @returns {{valid:number[], invalid:number[]}}
 */
export function filterCitations(parsedIds, citations) {
  const allowed = new Set(citations.map((c) => c.citationId))
  const valid = []
  const invalid = []
  for (const id of parsedIds) {
    if (allowed.has(id)) {
      if (!valid.includes(id)) valid.push(id)
    } else {
      if (!invalid.includes(id)) invalid.push(id)
    }
  }
  return { valid, invalid }
}

/**
 * 诚实降级：判断检索结果是否足以支撑一次回答。
 *
 * @param {Array<{score:number}>} hits
 * @param {number} minScore
 * @returns {{ok:boolean, reason:string}}
 */
export function checkRetrievalQuality(hits, minScore = 0.25) {
  if (!hits || hits.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  const top = hits[0]
  if (top.score < minScore) {
    return { ok: false, reason: 'below_threshold' }
  }
  return { ok: true, reason: 'ok' }
}

/**
 * 组装最终回答 + 引用映射（给前端）。
 *
 * @param {object} params
 * @param {string} params.text 模型输出原文
 * @param {Array<{citationId:number,chunkId:string,source:string,section?:string,text:string}>} params.citations
 * @param {Array<{id:string,score:number,vectorScore:number,bm25Score:number,text:string,meta:object}>} [params.hits]
 * @param {number} [params.finalK=3]
 * @returns {{answer:string, citations:Array, usedCitationIds:number[], droppedCitationIds:number[], sources:Array}}
 */
export function assembleAnswer(params) {
  const { text, citations, hits = [], finalK = 3 } = params

  const parsed = parseCitations(text)
  const { valid, invalid } = filterCitations(parsed, citations)

  // 只把真实存在的引用映射给前端
  const usedCitations = citations.filter((c) => valid.includes(c.citationId))

  // sources = 检索到的原始命中（给「来源侧边栏」展示，含相似度）
  const sources = hits.slice(0, finalK).map((h, i) => ({
    index: i + 1,
    id: h.id,
    chunkId: h.meta?.chunkId ?? h.id,
    source: h.meta?.source ?? 'unknown',
    section: h.meta?.section ?? '',
    text: h.text,
    score: h.score,
    vectorScore: h.vectorScore,
    bm25Score: h.bm25Score,
  }))

  return {
    answer: text,
    citations: usedCitations,
    usedCitationIds: valid,
    droppedCitationIds: invalid,
    sources,
  }
}

/**
 * 降级回答（检索不到时的标准话术）。
 *
 * @param {string} reason 'empty' | 'below_threshold'
 * @returns {string}
 */
export function degradedAnswer(reason) {
  if (reason === 'empty') {
    return '知识库中没有检索到任何相关内容，无法回答这个问题。你可以换个说法，或者把问题交给人工客服。'
  }
  if (reason === 'below_threshold') {
    return '知识库中检索到的内容与你的问题相关度不够高，为了不提供不准确的信息，我没有直接作答。你可以补充更多细节后重试。'
  }
  return '暂时无法基于知识库回答这个问题。'
}

/**
 * 端到端 RAG 流程（不调模型部分：检索 → 重排 → 建上下文）。
 *
 * 调用方拿 context 去调模型，再调 assembleAnswer。
 *
 * @param {object} params
 * @param {HybridRetriever} params.retriever
 * @param {number[]} params.queryEmbedding
 * @param {string} params.queryText
 * @param {object} [params.options]
 * @param {number} [params.options.topK=20]
 * @param {number} [params.options.finalK=3]
 * @param {number} [params.options.minScore=0.25]
 * @param {boolean} [params.options.useRerank=true]
 * @param {boolean} [params.options.useBm25=true]
 * @returns {{ok:boolean, reason:string, context:string, citations:Array, hits:Array, sources:Array, degradedAnswer?:string}}
 */
export function retrieveAndPrepare(params) {
  const {
    retriever,
    queryEmbedding,
    queryText,
    options = {},
  } = params
  const {
    topK = 20,
    finalK = 3,
    minScore = 0.25,
    useRerank = true,
    useBm25 = true,
  } = options

  // 1. 粗筛
  const hits = retriever.search(queryEmbedding, queryText, { topK, minScore, useBm25 })

  // 2. 质量检查 —— 不过关就诚实降级
  const quality = checkRetrievalQuality(hits, minScore)
  if (!quality.ok) {
    return {
      ok: false,
      reason: quality.reason,
      context: '',
      citations: [],
      hits,
      sources: [],
      degradedAnswer: degradedAnswer(quality.reason),
    }
  }

  // 3. 精排
  const ranked = useRerank
    ? rerank(hits, queryEmbedding, queryText, { topK: finalK })
    : hits.slice(0, finalK)

  // 4. 建带编号的上下文
  const { context, citations } = buildContext(ranked)

  return {
    ok: true,
    reason: 'ok',
    context,
    citations,
    hits: ranked,
    sources: ranked.map((h, i) => ({
      index: i + 1,
      id: h.id,
      chunkId: h.meta?.chunkId ?? h.id,
      source: h.meta?.source ?? 'unknown',
      section: h.meta?.section ?? '',
      text: h.text,
      score: h.score,
      vectorScore: h.vectorScore ?? 0,
      bm25Score: h.bm25Score ?? 0,
    })),
  }
}

export { chunkDocuments, HybridRetriever }
