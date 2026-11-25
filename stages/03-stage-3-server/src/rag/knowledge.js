/**
 * ============================================================
 * rag/knowledge.js —— 知识库装载（读 markdown → 切块 → embedding → 建索引）
 * ============================================================
 *
 * 【流程】
 *   knowledge/*.md
 *      ↓ chunkDocuments（3.1 手写切分）
 *   chunks[]
 *      ↓ embedMany（带缓存）
 *   chunks + embedding
 *      ↓ HybridRetriever.add（3.2 手写混合索引）
 *   可检索索引
 *
 * 【文档 → 章节 section】
 *   切块时用 Markdown 标题做 section，让引用能显示「订单 20241112」而不是整篇文件名。
 *   实现：按 `## ` 标题切段，每段作为一个 section。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { chunkDocuments } from './chunker.js'
import { HybridRetriever } from './retriever.js'

/**
 * 把一篇 markdown 按二级标题切成「带 section 的片段」。
 *
 * @param {string} markdown
 * @param {string} source 文件名
 * @returns {Array<{source:string, section:string, text:string}>}
 */
export function splitByMarkdownSections(markdown, source) {
  const lines = markdown.split(/\r?\n/)
  const parts = []
  let currentSection = ''
  let buffer = []

  const flush = () => {
    const text = buffer.join('\n').trim()
    if (text.length > 0) {
      parts.push({ source, section: currentSection, text })
    }
    buffer = []
  }

  for (const line of lines) {
    const m = line.match(/^##\s+(.*)$/)
    if (m) {
      flush()
      currentSection = m[1].trim()
    } else {
      buffer.push(line)
    }
  }
  flush()

  // ★ 第一个 `##` 之前的内容（文档说明/前言）section 是空串，
  //   引用面板上会显示成一个没有标题的条目。给它一个兜底名。
  return parts.map((p, i) => (p.section === '' ? { ...p, section: i === 0 ? '前言' : '正文' } : p))
}

/**
 * 读取 knowledge 目录下的所有 markdown。
 *
 * @param {string} dir
 * @returns {Array<{source:string, section:string, text:string}>}
 */
export function loadKnowledgeDir(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'))
  const out = []
  for (const f of files) {
    const raw = readFileSync(join(dir, f), 'utf8')
    const source = basename(f, '.md')
    out.push(...splitByMarkdownSections(raw, source))
  }
  return out
}

/**
 * 装载知识库并建索引。
 *
 * @param {object} params
 * @param {string} params.knowledgeDir
 * @param {{embed:(t:string)=>Promise<number[]>, embedMany?:(t:string[])=>Promise<number[][]>}} params.embedding
 * @param {object} [params.chunkOptions]
 * @param {object} [params.retrieverOptions]
 * @returns {Promise<{retriever: HybridRetriever, chunks: Array, dimension: number, sources: string[]}>}
 */
export async function buildKnowledgeIndex(params) {
  const {
    knowledgeDir,
    embedding,
    chunkOptions = {},
    retrieverOptions = {},
  } = params

  const sections = loadKnowledgeDir(knowledgeDir)
  const chunks = chunkDocuments(sections, chunkOptions)

  // 批量 embedding
  let embeddings
  if (typeof embedding.embedMany === 'function') {
    embeddings = await embedding.embedMany(chunks.map((c) => c.text))
  } else {
    embeddings = []
    for (const c of chunks) embeddings.push(await embedding.embed(c.text))
  }

  const retriever = new HybridRetriever(retrieverOptions)
  chunks.forEach((c, i) => {
    retriever.add({
      id: c.chunkId,
      chunkId: c.chunkId,
      text: c.text,
      embedding: embeddings[i],
      source: c.source,
      section: c.section,
      index: c.index,
    })
  })

  return {
    retriever,
    chunks,
    dimension: embeddings.length > 0 ? embeddings[0].length : 0,
    sources: [...new Set(chunks.map((c) => c.source))],
  }
}
