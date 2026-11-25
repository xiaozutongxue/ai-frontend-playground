/**
 * ============================================================
 * 阶段 3 自检脚本 —— 3.1 手写切分 + 手写相似度（不需要 API key）
 * ============================================================
 *
 * 运行：node stages/03-stage-3-server/src/selftest.js
 *
 * 【这一部分测什么】
 *   1. 手写 chunker：边界 / 重叠 / 空文档 / 超长文档 / 中文边界 / 元信息
 *   2. 手写 similarity：已知向量对 / 零向量 / 维度校验 / 归一化
 *
 * 【自检脚本本身也会骗人 —— 阶段 1 的教训】
 *   阶段 1 的 selftest 第一次跑就崩，因为 mock SSE server 用 setInterval
 *   导致字节交错。**测试脚本的 bug 会被误认为是业务代码的 bug。**
 *   所以这里的断言都写成「先算出来，再断言具体的值」，
 *   而不是只断言 true/false —— 出错时能一眼看出哪里不对。
 */
import {
  chunkText,
  chunkDocuments,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_CHUNK_OVERLAP,
} from './rag/chunker.js'
import {
  cosineSimilarity,
  cosineSimilarityBatch,
  euclideanDistance,
  normalizeVector,
  dotProduct,
  normalizeScores,
  assertVector,
} from './rag/similarity.js'
import {
  BM25Index,
  tokenize,
  bigramTokenize,
  bm25Search,
  DEFAULT_BM25_K1,
  DEFAULT_BM25_B,
} from './rag/bm25.js'
import { HybridRetriever, DEFAULT_VECTOR_WEIGHT, DEFAULT_BM25_WEIGHT } from './rag/retriever.js'
import {
  buildContext,
  parseCitations,
  filterCitations,
  checkRetrievalQuality,
  assembleAnswer,
  degradedAnswer,
  retrieveAndPrepare,
  RAG_SYSTEM_PROMPT,
} from './rag/answer.js'
import { rerank } from './rag/rerank.js'
import { MockEmbedding, CachedEmbedding, assertSameDimension } from './rag/embeddings.js'
import { buildKnowledgeIndex, splitByMarkdownSections } from './rag/knowledge.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

let passed = 0
let failed = 0
const failures = []

function ok(label, cond, extra = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${label}`)
  } else {
    failed++
    failures.push(label)
    console.log(`  ✗ ${label}${extra ? ' -> ' + extra : ''}`)
  }
}

function section(title) {
  console.log(`\n${'='.repeat(62)}\n${title}\n${'='.repeat(62)}`)
}

/* ------------------------------------------------------------------ *
 * 1. 手写 chunker（≥ 12 条断言）
 * ------------------------------------------------------------------ */
function testChunker() {
  section('1. 手写切分器 chunker')

  // --- 基础 ---
  const simple = chunkText('这是一段测试文本。', { size: 100, overlap: 10 })
  ok('短文本产出 1 块', simple.length === 1, `len=${simple.length}`)
  ok('块的 text 等于原文', simple[0]?.text === '这是一段测试文本。', JSON.stringify(simple[0]))
  ok('块的 index 从 0 开始', simple[0]?.index === 0)
  ok('chunkId 形如 c1', simple[0]?.chunkId === 'c1', simple[0]?.chunkId)
  ok('元信息含 source', simple[0] && 'source' in simple[0])
  ok('元信息含 section', simple[0] && 'section' in simple[0])
  ok('元信息含 start/end 偏移', simple[0] && 'start' in simple[0] && 'end' in simple[0])

  // --- 空文档 ---
  ok('空字符串返回空数组', chunkText('').length === 0)
  ok('纯空白返回空数组', chunkText('   \n\n  ').length === 0)
  ok('空文档不会产出空块', chunkText('').every((c) => c.text.trim() !== ''))

  // --- 超长无空格 ---
  const long = 'A'.repeat(1000)
  const longChunks = chunkText(long, { size: 200, overlap: 50 })
  ok('超长文本被切成多块', longChunks.length > 1, `len=${longChunks.length}`)
  ok(
    '每块长度不超过 size（重叠计入后可能超，需看实际）',
    longChunks.every((c) => c.text.length <= 200 + 50),
    `max=${Math.max(...longChunks.map((c) => c.text.length))}`,
  )
  ok(
    '所有块拼起来覆盖全文长度',
    longChunks.reduce((sum, c) => sum + c.text.length, 0) >= 1000,
  )

  // --- 重叠正确性 ★核心---
  const overlapText = 'ABCDEFGHIJ'.repeat(50) // 500 字符
  const oc = chunkText(overlapText, { size: 200, overlap: 50 })
  ok('多块产生', oc.length >= 3, `len=${oc.length}`)
  // 相邻两块应有 50 字符的重叠：第 2 块的开头 50 字符 == 第 1 块的结尾 50 字符
  if (oc.length >= 2) {
    const prevTail = oc[0].text.slice(-50)
    const curHead = oc[1].text.slice(0, 50)
    ok(
      '相邻块有 50 字符重叠（内容一致）',
      prevTail === curHead,
      `prevTail=${JSON.stringify(prevTail.slice(0, 12))} curHead=${JSON.stringify(curHead.slice(0, 12))}`,
    )
  }
  ok(
    '重叠区域的原文连续（无跳字）',
    oc.length >= 2
      ? oc[0].text.slice(-50) === overlapText.slice(oc[0].end - 50, oc[0].end)
      : false,
  )

  // --- 参数校验（防死循环）---
  let threw = false
  try {
    chunkText('abc', { size: 100, overlap: 100 })
  } catch {
    threw = true
  }
  ok('overlap >= size 会抛错（防死循环）', threw)

  threw = false
  try {
    chunkText('abc', { size: 0 })
  } catch {
    threw = true
  }
  ok('size <= 0 会抛错', threw)

  threw = false
  try {
    chunkText(123)
  } catch {
    threw = true
  }
  ok('text 不是字符串会抛错', threw)

  // --- 中文边界 ---
  const cn = '春眠不觉晓，处处闻啼鸟。夜来风雨声，花落知多少。'.repeat(4)
  const cnChunks = chunkText(cn, { size: 60, overlap: 15 })
  ok('中文文本能正常切分', cnChunks.length >= 1, `len=${cnChunks.length}`)
  ok(
    '中文块不含半个 UTF-16 代理对（无乱码 ���）',
    cnChunks.every((c) => !c.text.includes('�')),
  )
  ok(
    '中文切分优先在句末标点处断开',
    cnChunks.slice(0, -1).every((c) => /[。！？]$/.test(c.text.trimEnd())),
    JSON.stringify(cnChunks.map((c) => c.text.slice(-4))),
  )

  // --- 段落边界优先 ---
  const para = '第一段内容。'.repeat(30) + '\n\n' + '第二段内容。'.repeat(30)
  const paraChunks = chunkText(para, { size: 200, overlap: 20 })
  ok('段落边界被优先使用', paraChunks.length >= 2, `len=${paraChunks.length}`)

  // --- 顺序不乱 ---
  ok(
    '块的 index 严格递增',
    cnChunks.every((c, i) => c.index === i),
  )
  ok(
    '块的 start 偏移单调不减',
    cnChunks.every((c, i) => i === 0 || c.start >= cnChunks[i - 1].start),
  )

  // --- 多文档 ---
  const multi = chunkDocuments([
    { source: 'orders.md', section: '订单列表', text: '订单 A 已发货。'.repeat(40) },
    { source: 'policy.md', section: '退款政策', text: '退款规则说明。'.repeat(40) },
  ], { size: 150, overlap: 30 })
  ok('多文档切分产出多块', multi.length >= 2, `len=${multi.length}`)
  ok(
    '多文档 chunkId 全局唯一',
    new Set(multi.map((c) => c.chunkId)).size === multi.length,
  )
  ok(
    '多文档保留各自 source',
    multi.some((c) => c.source === 'orders.md') && multi.some((c) => c.source === 'policy.md'),
  )
  ok(
    '多文档 index 是全局连续的',
    multi.every((c, i) => c.index === i),
  )

  // --- 默认参数 ---
  ok('默认 size = 200', DEFAULT_CHUNK_SIZE === 200)
  ok('默认 overlap = 50', DEFAULT_CHUNK_OVERLAP === 50)
}

/* ------------------------------------------------------------------ *
 * 2. 手写相似度（≥ 6 条断言）
 * ------------------------------------------------------------------ */
function testSimilarity() {
  section('2. 手写相似度 similarity')

  // --- 已知向量对 ---
  ok('相同向量余弦 = 1', Math.abs(cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-9)
  ok('正交向量余弦 = 0', Math.abs(cosineSimilarity([1, 0], [0, 1])) < 1e-9)
  ok('反向向量余弦 = -1', Math.abs(cosineSimilarity([1, 0], [-1, 0]) + 1) < 1e-9)

  // --- 长度无关（这是用余弦而不是欧氏的关键）---
  const v1 = [1, 0]
  const v2 = [100, 0]
  ok(
    '向量长度不同但方向相同 → 余弦仍 = 1',
    Math.abs(cosineSimilarity(v1, v2) - 1) < 1e-9,
    String(cosineSimilarity(v1, v2)),
  )
  ok(
    '同样两向量欧氏距离 = 99（说明余弦确实忽略了长度）',
    Math.abs(euclideanDistance(v1, v2) - 99) < 1e-9,
    String(euclideanDistance(v1, v2)),
  )

  // --- 斜向量 ---
  const cos45 = cosineSimilarity([1, 0], [1, 1])
  ok('45° 向量余弦 ≈ 0.7071', Math.abs(cos45 - Math.SQRT1_2) < 1e-9, String(cos45))

  // --- 零向量 ---
  ok('零向量与任意向量 = 0（不是 NaN）', cosineSimilarity([0, 0], [1, 1]) === 0)
  ok(
    '零向量不会产生 NaN',
    Number.isFinite(cosineSimilarity([0, 0], [1, 1])),
  )

  // --- 维度校验 ---
  let threw = false
  try {
    cosineSimilarity([1, 2, 3], [1, 2])
  } catch (e) {
    threw = e instanceof TypeError
  }
  ok('维度不一致会抛 TypeError', threw)

  threw = false
  try {
    cosineSimilarity([1, NaN], [1, 2])
  } catch {
    threw = true
  }
  ok('含 NaN 的向量会抛错', threw)

  threw = false
  try {
    cosineSimilarity([], [])
  } catch {
    threw = true
  }
  ok('空数组会抛错', threw)

  // --- 归一化后点积 = 余弦 ---
  const a = [3, 4]
  const b = [1, 2]
  const na = normalizeVector(a)
  const nb = normalizeVector(b)
  ok('归一化向量模长 = 1', Math.abs(Math.sqrt(na[0] ** 2 + na[1] ** 2) - 1) < 1e-9)
  ok(
    '归一化后 dotProduct === cosineSimilarity',
    Math.abs(dotProduct(na, nb) - cosineSimilarity(a, b)) < 1e-9,
  )

  // --- 批量 ---
  const batch = cosineSimilarityBatch([1, 0], [[1, 0], [0, 1], [-1, 0]])
  ok('批量计算返回等长数组', batch.length === 3)
  ok(
    '批量计算结果正确（1, 0, -1）',
    Math.abs(batch[0] - 1) < 1e-9 && Math.abs(batch[1]) < 1e-9 && Math.abs(batch[2] + 1) < 1e-9,
    JSON.stringify(batch),
  )

  // --- 归一化分数（混合检索要用）---
  const norm = normalizeScores([10, 20, 30])
  ok('min-max 归一化 → [0, 0.5, 1]', JSON.stringify(norm) === JSON.stringify([0, 0.5, 1]), JSON.stringify(norm))
  ok('全部相同分数不会除以 0', normalizeScores([5, 5, 5]).every((x) => x === 0))
  ok('空数组归一化返回空数组', normalizeScores([]).length === 0)

  // --- 断言函数 ---
  threw = false
  try {
    assertVector([1, 'x'])
  } catch {
    threw = true
  }
  ok('assertVector 拦下非数字', threw)
}

/* ------------------------------------------------------------------ *
 * 3. 手写 BM25（≥ 6 条断言）
 * ------------------------------------------------------------------ */
function testBm25() {
  section('3. 手写 BM25 关键词检索')

  const docs = [
    { id: 'd1', text: '订单 20241112 已发货，收货城市北京，商品是机械键盘' },
    { id: 'd2', text: '订单 20241113 待付款，收货城市上海，商品是人体工学椅' },
    { id: 'd3', text: '退款政策：签收后 7 天内可以无理由退货' },
    { id: 'd4', text: '物流规则：单笔订单满 99 元包邮' },
  ]

  // --- 分词 ---
  const tokens = tokenize('订单 20241112 已发货')
  ok('tokenize 返回数组', Array.isArray(tokens))
  ok('tokenize 保留数字订单号整体', tokens.includes('20241112'), JSON.stringify(tokens))
  ok('tokenize 能切出中文词', tokens.some((t) => t.includes('订单') || t.includes('发货')), JSON.stringify(tokens))

  const bi = bigramTokenize('退款')
  ok('bigramTokenize 产出二元组', bi.includes('退款'), JSON.stringify(bi))

  // --- 建索引 ---
  const index = new BM25Index()
  index.addMany(docs)
  ok('索引 size = 文档数', index.size === 4, String(index.size))
  ok('avgdl > 0', index.avgdl > 0)

  // --- 精确匹配：订单号必须排第一 ---
  const r1 = index.search('20241112', 3)
  ok('BM25 能精确命中订单号', r1.length > 0 && r1[0].id === 'd1', JSON.stringify(r1.map((x) => x.id)))
  ok('BM25 精确命中分数 > 0', r1.length > 0 && r1[0].score > 0)

  // --- 语义词 ---
  const r2 = index.search('退货 政策', 3)
  ok('BM25 能命中相关文档', r2.length > 0 && r2[0].id === 'd3', JSON.stringify(r2.map((x) => x.id)))

  // --- IDF：罕见词权重高 ---
  const idfRare = index.idf('20241112')
  const idfCommon = index.idf('订单')
  ok('罕见词 IDF > 常见词 IDF', idfRare > idfCommon, `rare=${idfRare} common=${idfCommon}`)
  ok('IDF 非负', idfRare >= 0 && idfCommon >= 0)

  // --- 不相关查询不该返回结果 ---
  const r3 = index.search('完全无关的量子纠缠话题', 3)
  ok('不相关查询返回空（或 0 分）', r3.length === 0 || r3.every((x) => x.score <= 0), JSON.stringify(r3.map((x) => x.score)))

  // --- topK 生效 ---
  const r4 = index.search('订单', 2)
  ok('topK 限制返回条数', r4.length <= 2, String(r4.length))

  // --- 分数降序 ---
  const r5 = index.search('订单 城市', 4)
  const sorted = r5.every((x, i) => i === 0 || r5[i - 1].score >= x.score)
  ok('结果按分数降序', sorted)

  // --- 便捷函数 ---
  const r6 = bm25Search(docs, '包邮', 3)
  ok('bm25Search 便捷函数可用', r6.length > 0 && r6[0].id === 'd4', JSON.stringify(r6.map((x) => x.id)))
}

/* ------------------------------------------------------------------ *
 * 4. 手写混合检索（≥ 8 条断言，必须含订单号精确匹配场景）
 * ------------------------------------------------------------------ */
function testHybridRetriever() {
  section('4. 手写混合检索（向量 + BM25）')

  // 构造 3 个「文档」，故意让向量把语义文档排在前面，而订单号只出现在第 3 个。
  const chunks = [
    {
      id: 'c_sem',
      chunkId: 'c_sem',
      text: '退款政策：签收商品之日起 7 天内，可以申请无理由退货，商品必须保持完好。',
      embedding: [1, 0, 0],
      source: 'policy',
      section: '退款政策',
    },
    {
      id: 'c_other',
      chunkId: 'c_other',
      text: '物流规则：单笔订单满 99 元包邮，不满 99 元收取 12 元运费。',
      embedding: [0.9, 0.1, 0],
      source: 'policy',
      section: '物流与配送',
    },
    {
      id: 'c_exact',
      chunkId: 'c_exact',
      text: '订单 20241112 的状态是已发货，承运商顺丰，单号 SF1234567890。',
      embedding: [0.2, 0.3, 0.9], // 向量上离查询很远
      source: 'orders',
      section: '订单 20241112',
    },
  ]

  const retriever = new HybridRetriever()
  retriever.addMany(chunks)
  ok('索引 size = 3', retriever.size === 3, String(retriever.size))

  // --- 场景 A：语义查询（向量占优）---
  const queryVec = [1, 0, 0]
  const hitsA = retriever.search(queryVec, '我要退钱怎么办', { topK: 3, minScore: 0 })
  ok('语义查询能召回结果', hitsA.length > 0)
  ok('语义查询把语义文档排前面', hitsA[0]?.id === 'c_sem', JSON.stringify(hitsA.map((h) => h.id)))
  ok('结果包含 vectorScore / bm25Score 分项', hitsA[0]?.vectorScore !== undefined && hitsA[0]?.bm25Score !== undefined)

  // --- 场景 B：订单号精确匹配（★ 纯向量会漏，混合检索必须能捞回来）---
  const hitsB = retriever.search(queryVec, '订单 20241112 发货了吗', { topK: 3, minScore: 0 })
  const exactHit = hitsB.find((h) => h.id === 'c_exact')
  ok('★ 混合检索能召回纯向量漏掉的订单号文档', !!exactHit, JSON.stringify(hitsB.map((h) => h.id)))
  ok('★ 订单号文档的 BM25 分 > 0', (exactHit?.bm25Score ?? 0) > 0, String(exactHit?.bm25Score))
  ok('★ 订单号文档的向量分明显低于语义文档', (exactHit?.vectorScore ?? 1) < (hitsB[0]?.vectorScore ?? 0))

  // --- 纯向量对照：证明纯向量确实会漏 ---
  const vecOnly = retriever.searchVectorOnly(queryVec, { topK: 3, minScore: -1 })
  ok('纯向量召回里订单号文档分数垫底（这就是必须混合的原因）',
    (vecOnly[vecOnly.length - 1]?.id === 'c_exact'),
    JSON.stringify(vecOnly.map((h) => `${h.id}:${h.vectorScore.toFixed(3)}`)),
  )

  // --- 纯 BM25 对照 ---
  const bmOnly = retriever.searchBm25Only('订单 20241112', { topK: 3, minScore: 0 })
  ok('纯 BM25 能精确命中订单号', bmOnly[0]?.id === 'c_exact', JSON.stringify(bmOnly.map((h) => h.id)))

  // --- 阈值过滤 ---
  const hitsC = retriever.search(queryVec, '完全无关的量子纠缠', { topK: 3, minScore: 0.99 })
  ok('阈值过高会过滤掉结果', hitsC.length === 0, JSON.stringify(hitsC.map((h) => h.score)))

  // --- topK 生效 ---
  const hitsD = retriever.search(queryVec, '订单', { topK: 2, minScore: 0 })
  ok('topK 限制返回条数', hitsD.length <= 2, String(hitsD.length))

  // --- 降序 ---
  const sorted = hitsD.every((x, i) => i === 0 || hitsD[i - 1].score >= x.score)
  ok('混合分按降序排列', sorted)

  // --- 参数校验 ---
  let threw = false
  try {
    retriever.add({ id: 'x', text: 'abc' }) // 缺 embedding
  } catch {
    threw = true
  }
  ok('add 缺 embedding 抛错', threw)
}

/* ------------------------------------------------------------------ *
 * 5. 引用注入 + 白名单 + 诚实降级（≥ 8 条断言）
 * ------------------------------------------------------------------ */
function testAnswer() {
  section('5. 引用注入 / 白名单 / 诚实降级')

  const chunks = [
    { chunkId: 'c1', source: 'policy', section: '退款政策', text: '7 天内可无理由退货' },
    { chunkId: 'c2', source: 'orders', section: '订单 20241112', text: '订单 20241112 已发货' },
  ]

  // --- buildContext ---
  const { context, citations } = buildContext(chunks)
  ok('buildContext 生成 2 条引用', citations.length === 2)
  ok('引用编号从 1 开始', citations[0].citationId === 1 && citations[1].citationId === 2)
  ok('context 含 [1] 和 [2] 标记', context.includes('[1]') && context.includes('[2]'))
  ok('context 含来源信息', context.includes('policy') && context.includes('orders'))

  // --- parseCitations ---
  const ids = parseCitations('结论 [1]，补充 [2][1]，还有 [99]。')
  ok('parseCitations 去重升序', JSON.stringify(ids) === JSON.stringify([1, 2, 99]), JSON.stringify(ids))
  ok('parseCitations 空串返回空数组', parseCitations('').length === 0)

  // --- 白名单过滤 ---
  const { valid, invalid } = filterCitations([1, 2, 99, 3], citations)
  ok('白名单保留真实编号', JSON.stringify(valid) === JSON.stringify([1, 2]), JSON.stringify(valid))
  ok('★ 模型伪造的 [99] 被丢掉', JSON.stringify(invalid) === JSON.stringify([99, 3]), JSON.stringify(invalid))

  // --- 组装最终答案 ---
  const assembled = assembleAnswer({
    text: '你的订单 [2] 已发货，退货规则见 [1]。',
    citations,
    hits: chunks.map((c, i) => ({
      id: c.chunkId,
      text: c.text,
      score: 0.9 - i * 0.1,
      vectorScore: 0.9 - i * 0.1,
      bm25Score: 0.5,
      meta: { chunkId: c.chunkId, source: c.source, section: c.section },
    })),
    finalK: 3,
  })
  ok('assembleAnswer 映射引用元数据', assembled.citations.length === 2)
  ok('assembleAnswer 记录用到的编号', JSON.stringify(assembled.usedCitationIds) === JSON.stringify([1, 2]))
  ok('assembleAnswer 记录被丢掉的编号', assembled.droppedCitationIds.length === 0)
  ok('assembleAnswer 产出 sources 给侧边栏', assembled.sources.length === 2 && assembled.sources[0].source === 'policy')

  // --- 诚实降级 ---
  const q1 = checkRetrievalQuality([], 0.25)
  ok('空检索结果判定为不可回答', q1.ok === false && q1.reason === 'empty')
  const q2 = checkRetrievalQuality([{ score: 0.1 }], 0.25)
  ok('低于阈值判定为不可回答', q2.ok === false && q2.reason === 'below_threshold')
  const q3 = checkRetrievalQuality([{ score: 0.9 }], 0.25)
  ok('高于阈值判定为可回答', q3.ok === true)
  ok('降级话术区分 empty / below_threshold',
    degradedAnswer('empty') !== degradedAnswer('below_threshold'))

  // --- 端到端：检索 → 建上下文 ---
  const retriever = new HybridRetriever()
  retriever.addMany([
    { id: 'c1', chunkId: 'c1', text: '7 天内可无理由退货', embedding: [1, 0], source: 'policy', section: '退款政策' },
    { id: 'c2', chunkId: 'c2', text: '订单 20241112 已发货', embedding: [0, 1], source: 'orders', section: '订单 20241112' },
  ])
  const prep = retrieveAndPrepare({
    retriever,
    queryEmbedding: [1, 0],
    queryText: '退款政策',
    options: { topK: 5, finalK: 2, minScore: 0, useRerank: false },
  })
  ok('端到端准备成功', prep.ok === true, prep.reason)
  ok('端到端产出 context', prep.context.length > 0)
  ok('端到端产出 citations', prep.citations.length > 0)
  ok('端到端 citations 编号从 1 开始', prep.citations[0].citationId === 1)

  // --- 端到端：检索不到 → 降级 ---
  const prep2 = retrieveAndPrepare({
    retriever,
    queryEmbedding: [0, 1],
    queryText: '完全无关的量子纠缠话题',
    options: { topK: 5, finalK: 2, minScore: 0.99 },
  })
  ok('★ 检索不到时走降级', prep2.ok === false && !!prep2.degradedAnswer, prep2.reason)
  ok('★ 降级时 context 为空', prep2.context === '')
}

/* ------------------------------------------------------------------ *
 * 6. 知识库装载（切块 → embedding → 索引）
 * ------------------------------------------------------------------ */
async function testKnowledge() {
  section('6. 知识库装载（mock embedding，不需要 API key）')

  const dir = join(process.cwd(), 'stages', '03-stage-3-server', 'knowledge')
  if (!existsSync(dir)) {
    console.log('  ! 跳过：找不到 knowledge 目录')
    return
  }

  const embedding = new MockEmbedding({ dim: 32 })
  const { retriever, chunks, dimension, sources } = await buildKnowledgeIndex({
    knowledgeDir: dir,
    embedding,
    chunkOptions: { size: 200, overlap: 50 },
  })

  ok('知识库切出了 chunk', chunks.length > 0, String(chunks.length))
  ok('知识库包含 orders 和 policy 两个来源', sources.includes('orders') && sources.includes('policy'), JSON.stringify(sources))
  ok('embedding 维度一致', dimension === 32, String(dimension))
  ok('索引 size = chunk 数', retriever.size === chunks.length)
  ok('chunk 带 section', chunks.every((c) => typeof c.section === 'string' && c.section.length > 0))
  ok('chunkId 全局唯一', new Set(chunks.map((c) => c.chunkId)).size === chunks.length)

  // 用 mock embedding 做一次检索，验证链路通
  const q = await embedding.embed('退款政策')
  const hits = retriever.search(q, '退款政策', { topK: 5, minScore: 0 })
  ok('mock embedding 检索链路通（能返回结果）', hits.length > 0)

  // 缓存统计
  const cached = new CachedEmbedding(new MockEmbedding({ dim: 8 }))
  await cached.embed('hello')
  await cached.embed('hello')
  const st = cached.stats()
  ok('embedding 缓存命中', st.hits === 1 && st.misses === 1, JSON.stringify(st))

  // 维度不一致要报错
  let threw = false
  try {
    assertSameDimension(64, 32)
  } catch {
    threw = true
  }
  ok('维度不一致抛错（换模型必须重建索引）', threw)
}

/* ------------------------------------------------------------------ *
 * 7. 评估指标函数（3.5）
 * ------------------------------------------------------------------ */
async function testEvalMetrics() {
  section('7. 评估指标（不需要 API key）')

  const { evaluateRetrieval, evaluateKeywords, evaluateCitations } = await import(
    '../eval/run-eval.js'
  )

  // --- 检索层：来源命中 ---
  const hits = [
    { meta: { source: 'orders' }, text: '订单 20241112 已发货，承运单号 SF1234567890' },
    { meta: { source: 'policy' }, text: '退款政策：签收后 7 天内可无理由退货' },
  ]

  const r1 = evaluateRetrieval(hits, ['orders'])
  ok('来源命中：命中 orders', r1.hit === true, JSON.stringify(r1))
  ok('来源命中：命中比例 = 1', r1.hitRatio === 1)

  const r2 = evaluateRetrieval(hits, ['orders', 'nonexistent'])
  ok('来源命中：部分命中 → hitRatio = 0.5', Math.abs(r2.hitRatio - 0.5) < 1e-9, String(r2.hitRatio))
  ok('来源命中：部分命中 → hit = false', r2.hit === false)

  const r3 = evaluateRetrieval(hits, [])
  ok('来源命中：无期望来源 → 视为命中', r3.hit === true)

  // --- 检索层：关键词命中 ---
  const k1 = evaluateKeywords(hits, ['20241112'])
  ok('关键词命中：命中订单号', k1.hit === true, JSON.stringify(k1))

  const k2 = evaluateKeywords(hits, ['E_STOCK_409'])
  ok('关键词命中：未命中 → hit=false', k2.hit === false)
  ok('关键词命中：未命中 → missing 列出缺失词', k2.missing.includes('E_STOCK_409'), JSON.stringify(k2.missing))
  ok('关键词命中：未命中 → hitRatio = 0', k2.hitRatio === 0)

  // ★ 注意：关键词命中是把所有命中 chunk 的正文拼起来再查，
  //   所以只要「任一命中 chunk 里出现过」就算命中。
  const k3 = evaluateKeywords(hits, ['退款', '20241112'])
  ok('关键词命中：两个都在命中 chunk 里 → hitRatio = 1', k3.hitRatio === 1, String(k3.hitRatio))

  const k4 = evaluateKeywords(hits, ['退款', 'E_STOCK_409'])
  ok('关键词命中：只命中一半 → hitRatio = 0.5', Math.abs(k4.hitRatio - 0.5) < 1e-9, String(k4.hitRatio))
  ok('关键词命中：只命中一半 → missing 列出缺失词', k4.missing.includes('E_STOCK_409'), JSON.stringify(k4.missing))

  // --- 生成层：引用准确率 / 无依据率 ---
  // ★ 注意：citations 用的是后端内部的 citationId 字段（不是前端的 index）
  const citations = [
    { citationId: 1, source: 'orders' },
    { citationId: 2, source: 'policy' },
  ]

  const c1 = evaluateCitations('订单已发货 [1]，可无理由退货 [2]。', citations)
  ok('引用准确率：全合法 = 1', c1.citationAccuracy === 1, JSON.stringify(c1))
  ok('无依据率：全合法 = 0', c1.hallucinationRate === 0)
  ok('引用解析：识别出 2 个编号', c1.citedCount === 2, String(c1.citedCount))

  const c2 = evaluateCitations('这个说法来自 [99]，另一个来自 [1]。', citations)
  ok('引用准确率：1 合法 1 伪造 = 0.5', c2.citationAccuracy === 0.5, String(c2.citationAccuracy))
  ok('无依据率：1 合法 1 伪造 = 0.5', c2.hallucinationRate === 0.5, String(c2.hallucinationRate))
  ok('伪造编号被识别', c2.invalidIds.includes(99), JSON.stringify(c2.invalidIds))

  const c3 = evaluateCitations('答案里根本没有引用标记。', citations)
  ok('无引用时准确率为 null（不是 0，避免误导）', c3.citationAccuracy === null)
  ok('无引用时无依据率为 null', c3.hallucinationRate === null)

  // ★ 关键性质：伪造引用不能导致准确率 > 1
  const c4 = evaluateCitations('[1] [1] [1]', citations)
  ok('重复引用只算一次（去重）', c4.citedCount === 1, String(c4.citedCount))
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */
async function main() {
  console.log('阶段 3 自检开始（3.1 切分/相似度 + 3.2 BM25/混合 + 3.3 引用溯源 + 3.5 评估指标，不需要 API key）\n')

  testChunker()
  testSimilarity()
  testBm25()
  testHybridRetriever()
  testAnswer()
  await testKnowledge()
  await testEvalMetrics()

  console.log(`\n${'='.repeat(62)}`)
  console.log(`结果：通过 ${passed} / 失败 ${failed}（总计 ${passed + failed} 条）`)
  if (failed > 0) {
    console.log('失败项：')
    for (const f of failures) console.log(`  - ${f}`)
  }
  console.log('='.repeat(62))
  process.exit(failed === 0 ? 0 : 1)
}

main()
