import { computed } from 'vue'
import { useChat } from '@ai-sdk/vue'
import { DefaultChatTransport } from 'ai'
import type { UIMessage } from 'ai'
import type { ToolCallStatus, ToolCallView, UiMessage } from '../types'

/**
 * ============================================================
 * 阶段 2 核心：用 @ai-sdk/vue 的 useChat 重写一遍
 * ============================================================
 *
 * 【对比阶段 1 手写版，useChat 帮你做了什么】
 *
 * 阶段 1 手写版（stages/01-stage-1-web/src/api/stream.ts）需要你亲自处理：
 *   1. TextDecoder 解码          -> SDK 内部处理
 *   2. buffer 半包拼接           -> SDK 内部处理
 *   3. SSE 分包解析（\n\n）      -> SDK 内部处理
 *   4. JSON.parse + 类型分发     -> SDK 内部处理
 *   5. AbortController 中断      -> SDK 内部处理（stop()）
 *   6. 消息状态维护              -> SDK 内部处理（messages ref）
 *   7. 增量渲染的响应式更新      -> SDK 内部处理
 *
 * 也就是说：阶段 1 那 200 行里，约 180 行是「协议适配」，20 行是「业务」。
 * SDK 把协议适配全包了，让你只关心业务。
 *
 * 【但 SDK 没帮你做什么（这才是你要学的）】
 *   1. 工具调用卡片长什么样      -> 你自己设计（本文档重点）
 *   2. 思考过程怎么展示          -> 你自己设计
 *   3. 多步进度怎么表达          -> 你自己设计
 *   4. 工具失败怎么降级          -> 你自己设计
 *   5. 错误怎么分级提示          -> 你自己设计
 *   6. token 成本怎么展示        -> 你自己设计
 *
 * 【一句话总结】
 * SDK 解决的是「怎么把流接进来」，不解决「接进来之后给用户看什么」。
 * 后者才是 AI 产品的核心竞争力，也是前端工程师真正的价值所在。
 *
 * ============================================================
 * 【v4 -> v7 的 API 变化（这是升级时最坑的部分）】
 *
 * | 能力        | ai@4 (React 风格)          | ai@7 (Vue)                    |
 * |-------------|----------------------------|-------------------------------|
 * | 发送        | input + handleSubmit()     | sendMessage({ text })         |
 * | 工具 part   | type:'tool-invocation'     | type:'tool-<name>'            |
 * | 工具字段    | toolInvocation 嵌套对象     | 平铺：toolCallId/state/input   |
 * | 思考字段    | part.reasoning             | part.text (type:'reasoning')  |
 * | 步骤 part   | type:'step-start'          | type:'step-start'（无 stepNumber）|
 * | 中断        | AbortController 手搓        | stop()                        |
 * | 传输层      | api 字符串直接传            | transport: new DefaultChatTransport({ api }) |
 *
 * 注意 `step-start` 这个 part 在 v7 里**没有 stepNumber 字段**（只有 type），
 * 所以步数要靠 parts 里 'step-start' 出现的次数自己数。
 */

/** 我们对外暴露的发送接口 */
export interface Stage2Chat {
  /** 展示模型消息列表 */
  messages: ReturnType<typeof computed<UiMessage[]>>
  /** 是否正在流式 */
  isStreaming: ReturnType<typeof computed<boolean>>
  /** 全局错误（网络/服务端） */
  error: ReturnType<typeof computed<Error | undefined>>
  /** 发送一条消息 */
  send: (text: string) => Promise<void>
  /** 中断当前生成 */
  stop: () => void
  /** 重新生成最后一条回复 */
  regenerate: () => Promise<void>
  /** SDK 原始消息（调试用） */
  rawMessages: ReturnType<typeof computed<UIMessage[]>>
  /** 当前状态 */
  status: ReturnType<typeof computed<string>>
}

/**
 * 把 SDK 的 UIMessage（协议模型）映射成我们的 UiMessage（展示模型）。
 *
 * 【这里是阶段 2 最核心的一段代码】
 *
 * SDK 的 parts 是一个「多态数组」，不同类型混在一起：
 *   { type: 'text',        text }
 *   { type: 'reasoning',   text }
 *   { type: 'step-start' }
 *   { type: 'tool-get_weather', toolCallId, state, input, output, errorText }
 *
 * 我们要把它拆成三个独立的展示字段：content / reasoning / toolCalls。
 *
 * ★ 关键点：工具调用是「同一个 part 反复更新」而不是「不断追加新 part」。
 *   第一次收到是 state:'input-streaming'（参数还在流）
 *   然后变成 'input-available'（参数齐了）
 *   再变成 'output-available'（拿到结果）
 *   失败则是 'output-error'
 * 所以要用 toolCallId 做 key 去重合并，而不是 push。
 */
function toUiMessage(message: UIMessage): UiMessage {
  const ui: UiMessage = {
    id: message.id,
    role: message.role === 'user' ? 'user' : 'assistant',
    content: '',
    reasoning: '',
    toolCalls: [],
    stepCount: 0,
    status: 'done',
  }

  console.log('[useChat] toUiMessage', message) 
  for (const part of message.parts ?? []) {
    switch (part.type) {
      case 'text':
        ui.content += part.text
        break

      case 'reasoning':
        // v7 里 reasoning part 的正文字段叫 text（v4 叫 reasoning）
        ui.reasoning = (ui.reasoning ?? '') + (part.text ?? '')
        break

      case 'step-start':
        // v7 的 step-start part 只有 type，没有 stepNumber，自己数
        ui.stepCount = (ui.stepCount ?? 0) + 1
        break

      default: {
        // 工具 part：type 形如 'tool-get_weather'
        if (!part.type.startsWith('tool-')) break

        const toolPart = part as unknown as {
          toolCallId?: string
          toolName?: string
          state?: ToolCallStatus
          input?: unknown
          output?: unknown
          errorText?: string
        }

        // 工具名优先取 toolName，取不到就从 type 剥前缀
        const toolName = toolPart.toolName ?? part.type.replace(/^tool-/, '')

        // 用 toolCallId 合并同一工具调用的多次更新
        const existing = ui.toolCalls!.find((t) => t.toolCallId === toolPart.toolCallId)

        if (existing) {
          existing.status = (toolPart.state ?? existing.status) as ToolCallStatus
          if (toolPart.input !== undefined) existing.input = toolPart.input
          if (toolPart.output !== undefined) existing.output = toolPart.output
          if (toolPart.errorText !== undefined) existing.errorText = toolPart.errorText
          // 拿到结果就认为结束，记个时间戳
          if (
            (toolPart.state === 'output-available' || toolPart.state === 'output-error') &&
            !existing.finishedAt
          ) {
            existing.finishedAt = Date.now()
          }
        } else {
          const view: ToolCallView = {
            toolCallId: toolPart.toolCallId ?? `${toolName}-${ui.toolCalls!.length}`,
            toolName,
            status: (toolPart.state ?? 'input-streaming') as ToolCallStatus,
            input: toolPart.input,
            output: toolPart.output,
            errorText: toolPart.errorText,
            startedAt: Date.now(),
          }
          if (view.status === 'output-available' || view.status === 'output-error') {
            view.finishedAt = Date.now()
          }
          ui.toolCalls!.push(view)
        }
        break
      }
    }
  }

  return ui
}

export function useStage2Chat() {
  /**
   * useChat 的核心参数。
   *
   * 对比阶段 1：阶段 1 是自己 fetch + 自己解析，这里 SDK 帮我们解析成
   * 标准化的 message 对象（包含 parts 数组，parts 里有 text / reasoning / tool-*）。
   */
  const {
    messages: sdkMessages,
    sendMessage,
    regenerate: sdkRegenerate,
    stop,
    status,
    error,
  } = useChat({
    // v7 用 transport 传地址，不再是顶层 api 字段
    transport: new DefaultChatTransport({
      api: '/api/chat',
    }),
    /**
     * onError：请求级错误（网络挂了、服务端 500）。
     * 注意：工具执行失败不走这里 —— 那是工具 part 的 state:'output-error'。
     */
    onError(err) {
      console.error('[useChat] onError', err)
    },
    /**
     * onFinish：整轮对话结束。
     * 本项目的工具在服务端执行，所以前端不需要 addToolOutput。
     */
    onFinish({ message, isAbort, isError, finishReason }) {
      console.log('[useChat] onFinish', {
        id: message.id,
        isAbort,
        isError,
        finishReason,
      })
    },
  })

  /**
   * SDK 的 messages -> 我们的 UiMessage。
   *
   * 【为什么用 computed 而不是 watch + ref】
   * computed 更简单也更安全：它总是基于最新的 sdkMessages 重算，
   * 不会出现「watch 漏掉一次变更导致 UI 和真实状态不一致」的问题。
   * （阶段 1 手写版用 watch 是因为当时是自己维护 messages 数组。）
   */
  const uiMessages = computed<UiMessage[]>(() => (sdkMessages.value ?? []).map(toUiMessage))

  /** 当前是否正在流式 */
  const isStreaming = computed(() => status.value === 'submitted' || status.value === 'streaming')

  /**
   * 发送一条消息。
   *
   * ★ v7 的用法：sendMessage({ text }) —— 不再有 input ref 和 handleSubmit。
   */
  async function send(text: string) {
    const trimmed = text.trim()
    if (!trimmed || isStreaming.value) return
    await sendMessage({ text: trimmed })
  }

  /** 重新生成最后一条回复 */
  async function regenerate() {
    if (isStreaming.value) return
    await sdkRegenerate()
  }

  return {
    messages: uiMessages,
    isStreaming,
    error: computed(() => error.value),
    status: computed(() => status.value),
    rawMessages: computed(() => sdkMessages.value ?? []),
    send,
    stop,
    regenerate,
  }
}
