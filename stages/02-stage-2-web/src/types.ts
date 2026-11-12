/**
 * ============================================================
 * 阶段 2 的展示模型
 * ============================================================
 *
 * 【为什么要自己定义一套 UiMessage，而不是直接用 SDK 的 UIMessage？】
 *
 * SDK 的 UIMessage 是「协议模型」：
 *   { id, role, parts: [...] }
 * 它把一切塞在 parts 数组里 —— 文本、思考、工具调用混在一起，
 * 渲染的时候要一边遍历一边判断类型。
 *
 * 我们定义的 UiMessage 是「展示模型」：
 *   { content, reasoning, toolCalls[], stepCount }
 * 一个字段对应一块 UI，渲染逻辑直接读字段，不用 switch case。
 *
 * 这就是阶段 1 手写流式时你已经在做的事（自己拼 content / reasoning），
 * 阶段 2 只是把「工具调用」也纳入进来。
 *
 * 【对比阶段 1 的 types.ts】
 * - 阶段 1：UiMessage = { id, role, content, reasoning, status, error, usage }
 * - 阶段 2：多了 toolCalls（工具调用列表）和 stepCount（Agent 步数）
 */

/** 工具调用的执行状态 —— 与 SDK 的 ToolUIPart.state 对齐 */
export type ToolCallStatus =
  /** 参数还在流式接收中 */
  | 'input-streaming'
  /** 参数已完整，工具即将执行 / 正在执行 */
  | 'input-available'
  /** 执行成功，output 有值 */
  | 'output-available'
  /** 执行失败，errorText 有值 */
  | 'output-error'

export interface ToolCallView {
  /** 唯一标识（同一个工具调用在多次渲染中是同一个） */
  toolCallId: string
  /** 工具名，如 get_weather */
  toolName: string
  /** 当前状态 */
  status: ToolCallStatus
  /** 工具入参（模型传的参数） */
  input?: unknown
  /** 工具返回结果 */
  output?: unknown
  /** 失败原因 */
  errorText?: string
  /** 本次调用开始时间（用于算耗时） */
  startedAt?: number
  /** 本次调用结束时间 */
  finishedAt?: number
}

export interface UiMessage {
  id: string
  role: 'user' | 'assistant'
  /** 正文（markdown） */
  content: string
  /** 思考链，独立于正文展示 */
  reasoning?: string
  /** 工具调用列表 */
  toolCalls?: ToolCallView[]
  /** Agent 步数（>1 说明触发了多轮循环） */
  stepCount?: number
  status?: 'streaming' | 'done' | 'error'
  error?: string
  usage?: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
  }
}
