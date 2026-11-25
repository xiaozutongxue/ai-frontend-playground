import { Router } from 'express'
import { convertToModelMessages, streamText } from 'ai'
import { getModel } from './llm.js'
import { createEmbeddingProvider } from './rag/embeddings.js'
import { buildKnowledgeIndex } from './rag/knowledge.js'
import { retrieveAndPrepare, assembleAnswer, RAG_SYSTEM_PROMPT } from './rag/answer.js'
import { rerank } from './rag/rerank.js'

export const chatRouter = Router()

/**
 * ============================================================
 * 阶段 3：RAG + 引用溯源
 * ============================================================
 *
 * 【和阶段 2 的最大不同】
 *   阶段 2：用户问 → 模型答（模型自己编）
 *   阶段 3：用户问 → **先检索知识库** → 把资料塞进 prompt → 模型答（基于资料）
 *
 * 【请求流程】
 *   1. 拿用户最后一条消息当 query
 *   2. embedding(query) → 混合检索（向量 + BM25）Top-K=20
 *   3. 低于阈值 → 诚实降级，直接返回「资料里没有」
 *   4. 重排（rerank）→ 取 Top-3
 *   5. 后端给这 3 块编号 [1][2][3]，拼成 context
 *   6. 带 context 调模型，流式输出
 *   7. 模型输出里的 [n] → 后端用白名单过滤 → 把引用元数据映射给前端
 *
 * 【★ 为什么编号由后端分配】
 *   模型如果自己编号，会造出 [99]。后端分配 + 白名单过滤 = 前端永远不会拿到死引用。
 *
 * 【接口形态】
 *   为了让前端能同时拿到「正文 + 来源列表」，
 *   这里用 **NDJSON 自定义协议**（阶段 1 手写过的那套），
 *   而不是 AI SDK 的 UI Message Stream —— 因为 UI Message Stream
 *   没有「自定义 data 载荷」的通用位置，塞 sources 很别扭。
 *
 *   事件类型：
 *     {type:'retrieval', ...}   检索状态（检索中/找到几条/重排保留几条）
 *     {type:'delta', content}   正文增量
 *     {type:'sources', sources} 来源列表（citationId → 真实 chunk）
 *     {type:'citations', ...}   模型实际用到的引用 + 被丢弃的伪造编号
 *     {type:'degraded', ...}    诚实降级
 *     {type:'error', message}   错误
 *     {type:'done'}             结束
 */

const RAG_CONFIG = {
  topK: Number(process.env.RAG_TOP_K ?? 20),
  finalK: Number(process.env.RAG_FINAL_K ?? 3),
  minScore: Number(process.env.RAG_MIN_SCORE ?? 0.25),
  vectorWeight: Number(process.env.RAG_VECTOR_WEIGHT ?? 0.7),
  bm25Weight: Number(process.env.RAG_BM25_WEIGHT ?? 0.3),
  useRerank: (process.env.RAG_RERANK ?? '1') !== '0',
  chunkSize: Number(process.env.RAG_CHUNK_SIZE ?? 200),
  chunkOverlap: Number(process.env.RAG_CHUNK_OVERLAP ?? 50),
}

/** 知识库索引（启动时建一次，进程内复用） */
let indexPromise = null

async function getIndex() {
  if (!indexPromise) {
    indexPromise = (async () => {
      const { provider, model, dimension, mocked } = await createEmbeddingProvider()
      const built = await buildKnowledgeIndex({
        knowledgeDir: new URL('../knowledge/', import.meta.url).pathname.replace(/^\//, ''),
        embedding: provider,
        chunkOptions: { size: RAG_CONFIG.chunkSize, overlap: RAG_CONFIG.chunkOverlap },
        retrieverOptions: {
          vectorWeight: RAG_CONFIG.vectorWeight,
          bm25Weight: RAG_CONFIG.bm25Weight,
        },
      })
      console.log(
        `[rag] 知识库就绪：${built.chunks.length} chunks / ${built.sources.join(',')} / ` +
          `embedding=${model}${mocked ? '(mock)' : ''} dim=${dimension}`,
      )
      return { ...built, embedding: provider, embeddingModel: model, mocked }
    })()
  }
  return indexPromise
}

/** 从 UI messages 里取最后一条用户消息的纯文本 */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== 'user') continue
    const parts = Array.isArray(m.parts) ? m.parts : []
    const text = parts
      .filter((p) => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
      .trim()
    if (text) return text
    if (typeof m.content === 'string' && m.content.trim()) return m.content.trim()
  }
  return ''
}

chatRouter.post('/chat', async (req, res) => {
  const { messages = [] } = req.body ?? {}

  if (!Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({ error: 'messages 不能为空' })
    return
  }

  // SSE 头（和阶段 1 一致：告诉 nginx 之类不要缓冲）
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()

  const send = (obj) => {
    res.write(`data: ${JSON.stringify(obj)}\n\n`)
  }

  try {
    const query = lastUserText(messages)
    if (!query) {
      send({ type: 'error', message: '没有找到用户问题' })
      send({ type: 'done' })
      res.end()
      return
    }

    // ---- 1. 检索 ----
    send({ type: 'retrieval', stage: 'retrieving', query })

    const index = await getIndex()
    const queryEmbedding = await index.embedding.embed(query)

    const prep = retrieveAndPrepare({
      retriever: index.retriever,
      queryEmbedding,
      queryText: query,
      options: {
        topK: RAG_CONFIG.topK,
        finalK: RAG_CONFIG.finalK,
        minScore: RAG_CONFIG.minScore,
        useRerank: RAG_CONFIG.useRerank,
      },
    })

    // ---- 2. 诚实降级 ----
    if (!prep.ok) {
      send({
        type: 'retrieval',
        stage: 'degraded',
        reason: prep.reason,
        foundCount: 0,
        keptCount: 0,
      })
      send({ type: 'degraded', message: prep.degradedAnswer, reason: prep.reason })
      send({ type: 'done' })
      res.end()
      return
    }

    send({
      type: 'retrieval',
      stage: 'retrieved',
      foundCount: prep.hits.length,
      keptCount: prep.citations.length,
    })

    // ---- 3. 生成（带 context）----
    const modelMessages = await convertToModelMessages(messages)
    const result = streamText({
      model: getModel(),
      system: `${RAG_SYSTEM_PROMPT}\n\n# 参考资料\n\n${prep.context}`,
      messages: modelMessages,
      abortSignal: req.signal,
    })

    let fullText = ''
    for await (const delta of result.textStream) {
      fullText += delta
      send({ type: 'delta', content: delta })
    }

    // ---- 4. 引用映射 + 白名单 ----
    const assembled = assembleAnswer({
      text: fullText,
      citations: prep.citations,
      hits: prep.hits,
      finalK: RAG_CONFIG.finalK,
    })

    send({ type: 'sources', sources: assembled.sources })
    send({
      type: 'citations',
      used: assembled.usedCitationIds,
      dropped: assembled.droppedCitationIds,
      citations: assembled.citations,
    })

    const usage = await result.usage
    if (usage) {
      send({
        type: 'usage',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
      })
    }

    send({ type: 'done' })
    res.end()
  } catch (err) {
    console.error('[rag-chat] fatal:', err)
    if (!res.headersSent) {
      res.status(500).json({ error: err?.message ?? '服务端错误' })
    } else {
      send({ type: 'error', message: err?.message ?? '服务端错误' })
      send({ type: 'done' })
      res.end()
    }
  }
})

/** GET /api/rag/config —— 前端拉当前 RAG 配置（调参实验用） */
chatRouter.get('/rag/config', (_req, res) => {
  res.json(RAG_CONFIG)
})

export { RAG_CONFIG, rerank }
