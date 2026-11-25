/**
 * ============================================================
 * 阶段 3：RAG + 引用溯源 —— 展示模型类型定义
 * ============================================================
 *
 * 【为什么阶段 3 不用 AI SDK 的 useChat】
 *   阶段 2 用 useChat 是因为 SDK 的 UI Message Stream 正好覆盖了
 *   「文本 + 工具调用」这两类载荷。
 *
 *   但阶段 3 多了两类东西：
 *     1. sources（来源列表：chunkId / source / section / text / score）
 *     2. retrieval status（检索中 / 找到几条 / 重排保留几条 / 降级原因）
 *
 *   UI Message Stream 没有「自定义 data 载荷」的通用位置，
 *   硬塞会很别扭。所以阶段 3 后端改用自定义 SSE 协议，
 *   前端手写消费 —— 这正好把阶段 1 手写流式的能力用上（阶段 1 写的
 *   decoder/半包/SSE 分包那套逻辑，在阶段 3 又用了一遍）。
 *
 * 【协议模型 vs 展示模型】
 *   协议模型 = 后端发来的原始事件（见 RagEvent）
 *   展示模型 = 前端渲染要用的结构（见 RagMessage / RetrievalInfo / SourceItem）
 *
 *   为什么要分两层？
 *     因为协议会演进（后端加字段），而 UI 结构是我们自己定的。
 *     中间加一层映射 = 后端改协议时前端只需改一个函数。
 */

/** 一条来源（对应后端 sources 数组里的一项） */
export interface SourceItem {
  /** 后端分配的引用编号，从 1 开始 —— ★这个编号是后端权威，前端只认它 */
  index: number
  /** 与 index 相同的引用 id（后端 sources 里同时给了 index 和 id） */
  id: string
  /** chunk 唯一 id，形如 c_policy_退款政策_4 */
  chunkId: string
  /** 文档来源名，如 policy / orders */
  source: string
  /** 文档章节，如 退款政策 */
  section: string
  /** chunk 原文 */
  text: string
  /** 混合检索最终得分 */
  score: number
  /** 向量部分得分（归一化后） */
  vectorScore: number
  /** BM25 部分得分（归一化后） */
  bm25Score: number
}

/** 检索阶段状态 */
export type RetrievalStage = 'idle' | 'retrieving' | 'retrieved' | 'degraded' | 'error'

/** 检索过程信息 */
export interface RetrievalInfo {
  stage: RetrievalStage
  /** 用户问题（用于前端显示「正在检索：xxx」） */
  query?: string
  /** 召回条数 */
  foundCount?: number
  /** 重排后保留条数 */
  keptCount?: number
  /** 降级/错误原因 */
  reason?: string
}

/** token 用量 */
export interface UsageInfo {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

/**
 * ★ 后端发来的原始事件（协议模型）
 */
export type RagEvent =
  | { type: 'retrieval'; stage: RetrievalStage; query?: string; foundCount?: number; keptCount?: number; reason?: string }
  | { type: 'delta'; content: string }
  | { type: 'sources'; sources: SourceItem[] }
  | { type: 'citations'; used: number[]; dropped: number[]; citations: number[] }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; totalTokens?: number }
  | { type: 'degraded'; message: string; reason?: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

/**
 * 一条展示用消息
 */
export interface RagMessage {
  id: string
  role: 'user' | 'assistant'
  /** 正文（assistant 的增量内容拼起来） */
  content: string
  /** 来源列表 */
  sources: SourceItem[]
  /** 模型实际用到的引用编号 */
  usedCitationIds: number[]
  /** 模型引用了但不在白名单里的编号（伪造引用，要显式丢弃） */
  droppedCitationIds: number[]
  /** 检索信息 */
  retrieval: RetrievalInfo
  /** token 用量 */
  usage?: UsageInfo
  /** 降级提示（诚实降级时给用户的说明） */
  degradedMessage?: string
  /** 错误信息 */
  error?: string
  /** 状态 */
  status: 'streaming' | 'done' | 'error'
}

/**
 * ★ 白名单：只有出现在 sources 里的编号才允许渲染成角标
 *
 * 后端已经把伪造编号过滤掉了，但前端再守一道 —— 因为前端渲染时
 * 「点角标 → 高亮来源」必须能找到对应的 source，找不到就是死引用。
 * 双保险 = 后端过滤 + 前端白名单。
 */
export function allowedCitationIds(sources: SourceItem[]): Set<number> {
  return new Set(sources.map((s) => s.index))
}
