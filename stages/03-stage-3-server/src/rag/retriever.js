/**
 * ============================================================
 * rag/retriever.js —— 混合检索（向量 + BM25）
 * ============================================================
 *
 * 【为什么必须混合】
 *   向量检索 → 语义召回：「怎么退钱」能找到「退款政策」
 *   BM25     → 精确召回：「20241112」能精确命中那一块
 *   纯向量的盲区：订单号、错误码、人名、型号 —— 这些符号串在向量空间里分不开
 *
 * 【加权求和的前提：归一化】
 *   向量相似度天然在 [-1, 1]
 *   BM25 分数无上界（可能几十上百）
 *   不归一化直接加权 = BM25 直接淹没向量分
 *   所以两边都先 min-max 归一化到 [0, 1]，再加权。
 *
 * 【权重怎么定】
 *   语料以自然语言为主（政策、说明）→ 向量权重高（0.7）
 *   语料含大量编号/专有名词        → BM25 权重高（0.5+）
 *   本项目混合两种语料，先用 0.7 / 0.3，3.5 调参实验验证。
 *
 * 【阈值】
 *   低于阈值 = 「没找到」→ 走诚实降级，而不是把最不像的硬塞给模型。
 *   ★ 阈值跟着 embedding 模型走，不能抄别人的数字。
 */

import { cosineSimilarityBatch, normalizeScores } from './similarity.js'
import { BM25Index } from './bm25.js'

export const DEFAULT_VECTOR_WEIGHT = 0.7
export const DEFAULT_BM25_WEIGHT = 0.3

/**
 * 内存向量索引 + 混合检索器。
 *
 * 用法：
 *   const retriever = new HybridRetriever()
 *   retriever.add({ id, text, embedding, source, section })
 *   const hits = retriever.search(queryEmbedding, '订单 20241112', { topK: 20 })
 */
export class HybridRetriever {
  /**
   * @param {object} [options]
   * @param {number} [options.vectorWeight=0.7]
   * @param {number} [options.bm25Weight=0.3]
   * @param {number} [options.bm25K1=1.5]
   * @param {number} [options.bm25B=0.75]
   */
  constructor(options = {}) {
    this.vectorWeight = options.vectorWeight ?? DEFAULT_VECTOR_WEIGHT
    this.bm25Weight = options.bm25Weight ?? DEFAULT_BM25_WEIGHT
    /** @type {Array<{id:string, text:string, embedding:number[], meta:object}>} */
    this.docs = []
    this.bm25 = new BM25Index({ k1: options.bm25K1, b: options.bm25B })
  }

  get size() {
    return this.docs.length
  }

  /**
   * 加入一个带向量的 chunk。
   *
   * @param {{id:string, text:string, embedding:number[], source?:string, section?:string, chunkId?:string}} chunk
   */
  add(chunk) {
    if (!chunk || typeof chunk.text !== 'string') {
      throw new TypeError('HybridRetriever.add: chunk.text 必须是字符串')
    }
    if (!Array.isArray(chunk.embedding)) {
      throw new TypeError('HybridRetriever.add: chunk.embedding 必须是数组')
    }
    const meta = { ...chunk }
    delete meta.text
    delete meta.embedding

    this.docs.push({
      id: chunk.id,
      text: chunk.text,
      embedding: chunk.embedding,
      meta,
    })

    this.bm25.add({ id: chunk.id, text: chunk.text, ...meta })
    return this
  }

  /** 批量加入 */
  addMany(chunks) {
    for (const c of chunks) this.add(c)
    return this
  }

  /**
   * 混合检索。
   *
   * @param {number[]} queryEmbedding 查询向量
   * @param {string} queryText         查询原文（给 BM25 用）
   * @param {object} [options]
   * @param {number} [options.topK=20]        召回条数
   * @param {number} [options.minScore=0.25]   混合分阈值，低于它视为「没找到」
   * @param {boolean} [options.useBm25=true]   是否启用 BM25
   * @returns {Array<{id:string, score:number, vectorScore:number, bm25Score:number, text:string, meta:object}>}
   */
  search(queryEmbedding, queryText, options = {}) {
    const {
      topK = 20,
      minScore = 0.25,
      useBm25 = true,
    } = options

    if (this.docs.length === 0) return []

    // ---- 1. 向量召回：算全部余弦 ----
    const vectorScores = cosineSimilarityBatch(queryEmbedding, this.docs.map((d) => d.embedding))
    const vectorNorm = normalizeScores(vectorScores)

    // ---- 2. BM25 召回 ----
    let bm25Raw = new Array(this.docs.length).fill(0)
    let bm25Norm = new Array(this.docs.length).fill(0)
    if (useBm25) {
      const hits = this.bm25.search(queryText, this.docs.length)
      const byId = new Map(hits.map((h) => [h.id, h.score]))
      bm25Raw = this.docs.map((d) => byId.get(d.id) ?? 0)
      bm25Norm = normalizeScores(bm25Raw)
    }

    // ---- 3. 加权求和 ----
    const results = this.docs.map((d, i) => ({
      id: d.id,
      text: d.text,
      meta: d.meta,
      vectorScore: vectorScores[i],
      bm25Score: bm25Raw[i],
      score: vectorNorm[i] * this.vectorWeight + bm25Norm[i] * this.bm25Weight,
    }))

    // ---- 4. 过滤 + 排序 ----
    return results
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
  }

  /**
   * 纯向量检索（用于调参实验做对比）。
   */
  searchVectorOnly(queryEmbedding, options = {}) {
    const { topK = 20, minScore = 0.25 } = options
    if (this.docs.length === 0) return []
    const scores = cosineSimilarityBatch(queryEmbedding, this.docs.map((d) => d.embedding))
    return this.docs
      .map((d, i) => ({
        id: d.id,
        text: d.text,
        meta: d.meta,
        vectorScore: scores[i],
        bm25Score: 0,
        score: scores[i],
      }))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
  }

  /**
   * 纯 BM25 检索（用于调参实验做对比）。
   */
  searchBm25Only(queryText, options = {}) {
    const { topK = 20, minScore = 0.25 } = options
    const hits = this.bm25.search(queryText, this.docs.length)
    const norm = normalizeScores(hits.map((h) => h.score))
    return hits
      .map((h, i) => ({
        id: h.id,
        text: h.text,
        meta: h.meta,
        vectorScore: 0,
        bm25Score: h.score,
        score: norm[i],
      }))
      .filter((r) => r.score >= minScore)
      .slice(0, topK)
  }
}
