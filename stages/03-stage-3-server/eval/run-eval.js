/**
 * ============================================================
 * RAG 评估脚本（3.5）
 * ============================================================
 *
 * 【★ 为什么 RAG 必须有评估集】
 *   RAG 系统最容易出现的情况：
 *   「改了 chunk 大小，感觉好像准了一点」—— 但你不知道是准了还是随机波动。
 *
 *   没有评估集 = 调参靠感觉 = 面试时说不出「我优化了什么、效果如何」。
 *   有了评估集 = 每次改动都有数字 = 可以写进简历。
 *
 * 【三个指标】
 *   1. 命中率 Recall@K
 *      = 命中的期望来源数 / 期望来源数
 *      衡量「检索阶段有没有找对东西」
 *      ★ 注意：这是检索层指标，不需要调模型也能算 → 最便宜、最该先做
 *
 *   2. 引用准确率 Citation Accuracy
 *      = 模型标注的引用里，有多少能对应到真实存在的来源
 *      衡量「生成阶段有没有瞎标引用」
 *
 *   3. 无依据率 Hallucination Rate
 *      = 模型引用了不存在的来源编号的比例
 *      衡量「模型有没有编造依据」
 *      ★ 这是 RAG 系统最要命的指标，也是最容易被伪造攻击的
 *
 * 【为什么区分「检索层」和「生成层」】
 *   答案不对时，必须先判断是哪一层坏了：
 *     - 检索层坏（没找到正确 chunk）→ 调 chunk 大小 / topK / 权重 / 换 embedding
 *     - 生成层坏（找到了但没用/编造）→ 调 prompt / 换模型 / 加约束
 *   混在一起调 = 永远调不好。
 *
 * 【用法】
 *   node eval/run-eval.js                    # 基线
 *   node eval/run-eval.js --variant=A        # 变体 A
 *   node eval/run-eval.js --compare           # 跑全部变体并对比
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createEmbeddingProvider } from '../src/rag/embeddings.js'
import { buildKnowledgeIndex } from '../src/rag/knowledge.js'
import { parseCitations, filterCitations } from '../src/rag/answer.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * ============================================================
 * 调参变体
 * ============================================================
 *
 * ★ 面试素材：「你调了什么参数？效果如何？」
 *   答：这块、这块、这块，每一项都有数字（见 --compare 的输出表）。
 *
 * 每个变体是一组「检索配置」，用来回答：
 * 「加 rerank 有用吗？」「chunk 开大有用吗？」「BM25 权重调高有用吗？」
 */
export const VARIANTS = {
  baseline: {
    label: '基线（200/3，无 rerank，BM25 0.3）',
    chunkSize: 200,
    chunkOverlap: 50,
    topK: 20,
    finalK: 3,
    minScore: 0.0,
    vectorWeight: 0.7,
    bm25Weight: 0.3,
    useRerank: false,
  },
  'variant-a': {
    label: '变体 A（加重排）',
    chunkSize: 200,
    chunkOverlap: 50,
    topK: 20,
    finalK: 3,
    minScore: 0.0,
    vectorWeight: 0.7,
    bm25Weight: 0.3,
    useRerank: true,
  },
  'variant-b': {
    label: '变体 B（chunk 500 / finalK 5 / 带重排）',
    chunkSize: 500,
    chunkOverlap: 50,
    topK: 20,
    finalK: 5,
    minScore: 0.0,
    vectorWeight: 0.7,
    bm25Weight: 0.3,
    useRerank: true,
  },
  'variant-c': {
    label: '变体 C（BM25 权重提到 0.5）',
    chunkSize: 200,
    chunkOverlap: 50,
    topK: 20,
    finalK: 3,
    minScore: 0.0,
    vectorWeight: 0.5,
    bm25Weight: 0.5,
    useRerank: true,
  },
  'variant-d': {
    label: '变体 D（纯向量，无 BM25）',
    chunkSize: 200,
    chunkOverlap: 50,
    topK: 20,
    finalK: 3,
    minScore: 0.0,
    vectorWeight: 1.0,
    bm25Weight: 0.0,
    useRerank: false,
  },
}

/** 检索层评估：只看能不能找到期望的来源 */
export function evaluateRetrieval(hits, expectedSources) {
  if (!expectedSources || expectedSources.length === 0) {
    return { hit: true, hitRatio: 1, matched: [], expected: [] }
  }
  const gotSources = new Set(hits.map((h) => h.meta?.source).filter(Boolean))
  const matched = expectedSources.filter((s) => gotSources.has(s))
  return {
    hit: matched.length === expectedSources.length,
    hitRatio: matched.length / expectedSources.length,
    matched,
    expected: expectedSources,
  }
}

/**
 * 生成层评估：给定「模型的正文」和「真实来源」，算引用准确率与无依据率。
 *
 * ★ 这一层需要真实模型，所以没有 key 时会自动跳过（而不是给假数据）。
 */
export function evaluateCitations(answerText, citations) {
  const parsed = parseCitations(answerText)
  const { valid, invalid } = filterCitations(parsed, citations)
  const totalCited = parsed.length
  return {
    parsed,
    validIds: valid,
    invalidIds: invalid,
    citationAccuracy: totalCited === 0 ? null : valid.length / totalCited,
    hallucinationRate: totalCited === 0 ? null : invalid.length / totalCited,
    citedCount: totalCited,
  }
}

/** 关键词命中率：命中的 chunk 里是否包含期望关键词 */
export function evaluateKeywords(hits, expectedKeywords) {
  if (!expectedKeywords || expectedKeywords.length === 0) {
    return { hit: true, hitRatio: 1, missing: [] }
  }
  const allText = hits.map((h) => h.text ?? '').join('\n')
  const missing = expectedKeywords.filter((k) => !allText.includes(k))
  return {
    hit: missing.length === 0,
    hitRatio: (expectedKeywords.length - missing.length) / expectedKeywords.length,
    missing,
  }
}

/** 跑一个变体，返回指标 */
export async function runVariant(name, config, qaSet, embeddingProvider) {
  const index = await buildKnowledgeIndex({
    knowledgeDir: join(__dirname, '../knowledge/'),
    embedding: embeddingProvider,
    chunkOptions: { size: config.chunkSize, overlap: config.chunkOverlap },
    retrieverOptions: {
      vectorWeight: config.vectorWeight,
      bm25Weight: config.bm25Weight,
    },
  })

  const { rerank } = await import('../src/rag/rerank.js')

  const details = []
  let recallSum = 0
  let keywordSum = 0
  let fullHit = 0
  let top1Hit = 0

  for (const item of qaSet) {
    const queryEmbedding = await embeddingProvider.embed(item.q)
    const hits = index.retriever.search(queryEmbedding, item.q, {
      topK: config.topK,
      minScore: config.minScore,
      useBm25: config.bm25Weight > 0,
    })

    let finalHits = hits
    if (config.useRerank && hits.length > 0) {
      finalHits = rerank(hits, queryEmbedding, item.q, { topK: config.finalK })
    } else {
      finalHits = hits.slice(0, config.finalK)
    }

    const retrieval = evaluateRetrieval(finalHits, item.expectedSources)
    const keywords = evaluateKeywords(finalHits, item.expectedKeywords)

    recallSum += retrieval.hitRatio
    keywordSum += keywords.hitRatio
    if (retrieval.hit && keywords.hit) fullHit += 1

    // Top-1 命中：第一个结果就来自期望来源
    if (finalHits.length > 0 && (item.expectedSources ?? []).includes(finalHits[0].meta?.source)) {
      top1Hit += 1
    }

    details.push({
      id: item.id,
      q: item.q,
      hit: retrieval.hit && keywords.hit,
      recall: retrieval.hitRatio,
      keyword: keywords.hitRatio,
      missing: keywords.missing,
      sources: finalHits.map((h) => h.meta?.source),
      topScore: finalHits[0]?.score ?? 0,
    })
  }

  const n = qaSet.length
  return {
    name,
    config,
    label: config.label,
    chunkCount: index.chunks.length,
    metrics: {
      recallAtK: recallSum / n,
      keywordHitRate: keywordSum / n,
      fullHitRate: fullHit / n,
      top1Accuracy: top1Hit / n,
    },
    details,
  }
}

/** 汇总成对比表 */
export function formatCompare(results) {
  const rows = results.map((r) => {
    const m = r.metrics
    return {
      变体: r.label,
      chunk数: r.chunkCount,
      'Recall@K': `${(m.recallAtK * 100).toFixed(1)}%`,
      关键词命中: `${(m.keywordHitRate * 100).toFixed(1)}%`,
      完全命中: `${(m.fullHitRate * 100).toFixed(1)}%`,
      Top1准确率: `${(m.top1Accuracy * 100).toFixed(1)}%`,
    }
  })

  const headers = Object.keys(rows[0])
  const widths = headers.map((h) => Math.max(h.length, ...rows.map((r) => String(r[h]).length)))
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join(' | ')

  return [
    line(headers),
    line(widths.map((w) => '-'.repeat(w))),
    ...rows.map((r) => line(headers.map((h) => r[h]))),
  ].join('\n')
}

/** 打印单个变体的详细结果 */
function printDetails(result, verbose) {
  console.log(`\n【${result.label}】 chunk 数 = ${result.chunkCount}`)
  console.log(
    `  Recall@K=${(result.metrics.recallAtK * 100).toFixed(1)}%  ` +
      `关键词命中=${(result.metrics.keywordHitRate * 100).toFixed(1)}%  ` +
      `完全命中=${(result.metrics.fullHitRate * 100).toFixed(1)}%  ` +
      `Top1=${(result.metrics.top1Accuracy * 100).toFixed(1)}%`,
  )
  if (!verbose) return
  for (const d of result.details) {
    const mark = d.hit ? '✓' : '✗'
    console.log(
      `    ${mark} ${d.id} ${d.q}  recall=${(d.recall * 100).toFixed(0)}% ` +
        `kw=${(d.keyword * 100).toFixed(0)}% sources=[${d.sources.join(',')}]` +
        (d.missing.length ? ` missing=[${d.missing.join(',')}]` : ''),
    )
  }
}

async function main() {
  const args = process.argv.slice(2)
  const compare = args.includes('--compare')
  const verbose = args.includes('--verbose')
  const variantArg = args.find((a) => a.startsWith('--variant='))?.split('=')[1]

  const qaRaw = await readFile(join(__dirname, 'qa.json'), 'utf-8')
  const qaSet = JSON.parse(qaRaw)

  const { provider, model, dimension, mocked } = await createEmbeddingProvider()
  console.log(`[eval] 问答集 ${qaSet.length} 条`)
  console.log(`[eval] embedding = ${model}${mocked ? ' (mock —— 无语义能力，数字仅供联调)' : ''} dim=${dimension}`)
  if (mocked) {
    console.log('[eval] ★ 提醒：当前是 mock embedding，没有语义能力，Recall 数值不代表真实效果。')
    console.log('[eval] ★ 要看有意义的对比，请配置 EMBEDDING_* 环境变量后重跑。')
  }

  const names = compare ? Object.keys(VARIANTS) : [variantArg ?? 'baseline']
  const results = []
  for (const name of names) {
    const cfg = VARIANTS[name]
    if (!cfg) {
      console.error(`未知变体：${name}（可用：${Object.keys(VARIANTS).join(', ')}）`)
      process.exit(1)
    }
    const result = await runVariant(name, cfg, qaSet, provider)
    results.push(result)
    printDetails(result, verbose)
  }

  if (compare) {
    console.log('\n========== 调参对比表 ==========')
    console.log(formatCompare(results))
    console.log('\n★ 怎么读这张表（面试怎么讲）：')
    console.log('  1. 先看「完全命中」—— 这是最接近用户体验的指标')
    console.log('  2. 对比 baseline 与 variant-d（纯向量）：如果 BM25 有没有带来提升，')
    console.log('     说明你的知识库里存在「精确匹配类」内容（订单号/错误码）')
    console.log('  3. 对比 baseline 与 variant-a：重排值不值得那份延迟')
    console.log('  4. 对比 baseline 与 variant-b：chunk 开大的代价（上下文变长 vs 命中变高）')
    console.log('  5. ★ 别只看「哪个最高」，要看「提升是否稳定」（看详细结果里有没有忽高忽低）')
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  main().catch((err) => {
    console.error('[eval] 失败:', err)
    process.exit(1)
  })
}
