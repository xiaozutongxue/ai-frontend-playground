import { Router } from 'express'
import {
  convertToModelMessages,
  pipeUIMessageStreamToResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
} from 'ai'
import { getModel, MODEL } from './llm.js'
import { TOOLS, TOOL_LIST } from './tools.js'

export const chatRouter = Router()

const SYSTEM_PROMPT = `你是一个数据分析助手，具备调用工具的能力。

工作方式：
1. 需要外部数据时，主动调用工具，不要凭空编造数字。
2. 调用工具前先想清楚需要什么参数（可以先说明你的思路）。
3. 工具返回后，基于真实数据回答用户。
4. 如果工具报错，换个思路（换参数、换工具或直接告诉用户限制）。
5. 最终回答用中文，简洁清晰，必要时用 Markdown 列表或表格。`

/**
 * ============================================================
 * POST /api/chat —— 阶段 2：带工具调用的流式接口
 * ============================================================
 *
 * 【和阶段 1 的协议差异】
 * - 阶段 1：自定义 SSE，一行 data 一个 JSON，前端手写解析
 *   data: {"type":"delta","content":"你好"}
 * - 阶段 2：**AI SDK 标准 UI Message Stream 协议**
 *   data: {"type":"text-delta","id":"0","delta":"你好"}
 *
 * 为什么要换成标准协议？
 * 因为前端要用 `@ai-sdk/vue` 的 `useChat`，
 * 而 useChat 只认标准协议。换成标准协议后：
 *   - 半包解码、分包、JSON.parse、状态机 —— SDK 全包了
 *   - 工具调用变成了 message.parts 里的一个「片段」，而不是一段需要你自己解析的 JSON
 *
 * ★ 这就是「先手写一遍，再用 SDK」的真正价值：
 *   你知道 SDK 在替你做什么，出问题才知道该查哪一层。
 *
 * 【Agent 循环在哪儿？】
 * 不在你写的代码里，在 SDK 里：
 *   模型要工具 -> SDK 执行工具 -> SDK 把结果回传 -> 模型继续 -> 直到不再要工具
 * 手写这个循环是阶段 2 的功课（见 README「手写版」章节）。
 * 这里用 `stopWhen: stepCountIs(8)` 控制最多跑 8 步，防止死循环烧钱。
 *
 * 【convertToModelMessages 是干什么的】
 * 前端传来的是 UI Message（带 parts 的富结构），模型要的是 Model Message（纯 role/content）。
 * 这个转换由 SDK 提供。阶段 1 传的是手写的 {role, content}，所以看起来一样；
 * 阶段 2 传的是富结构，必须转换 —— 这是「富结构前端」的必然代价。
 */
chatRouter.post('/chat', async (req, res) => {
  const { messages = [] } = req.body ?? {}

  if (!Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({ error: 'messages 不能为空' })
    return
  }

  try {
    // UI Message -> Model Message（SDK 提供）
    const modelMessages = await convertToModelMessages(messages)
    const result = streamText({
      model: getModel(),
      system: SYSTEM_PROMPT,
      messages: modelMessages,
      tools: TOOLS,
      // ★ 防死循环：最多 8 步 Agent 循环
      stopWhen: stepCountIs(8),
      abortSignal: req.signal,
      onStepFinish: async ({ stepNumber, usage }) => {
        console.log(
          `[chat] step ${stepNumber} 完成`,
          usage ? `tokens=${usage.totalTokens}` : '',
        )
      },
      onFinish: async ({ usage }) => {
        console.log(
          `[chat] 全流程结束`,
          usage ? `totalTokens=${usage.totalTokens}` : '',
        )
      },
      onError: async ({ error }) => {
        console.error('[chat] stream error:', error)
      },
    })
const spy = result.stream.pipeThrough(new TransformStream({
  transform(chunk, ctrl) {
    console.log('[内部chunk]', JSON.stringify(chunk))
    ctrl.enqueue(chunk)
  }
}))
    // ★ 关键两行：把内部流转成「标准 UI Message Stream」并写回 HTTP 响应
    //
    //   toUIMessageStream({ stream })  → ReadableStream<UIMessageChunk>
    //   pipeUIMessageStreamToResponse({ response: res, stream })
    //     → 自动完成 JSON → SSE 转换并写入 Express 的 res
    //
    // 产出的内容长这样：
    //   - Content-Type: text/event-stream
    //   - data: {"type":"text-delta", ...}
    //   - data: {"type":"tool-input-available", ...}
    //   - data: {"type":"tool-output-available", ...}
    //   - data: [DONE]
    //
    // 前端的 useChat 直接就能解析，前端一行 SSE 解析代码都不用写。
    //
    // 【★ 这里踩过一个很隐蔽的坑，记下来】
    // 很多教程写的是：
    //     result.toUIMessageStreamResponse({ headers })(res)   // ❌ 错误
    // 在 v7 里 `toUIMessageStreamResponse()` 返回的是一个 **Web Response 对象**
    // （`new Response(stream)`），不是函数。拿它当函数调用会报：
    //     TypeError: result.toUIMessageStreamResponse(...) is not a function
    // 而且 `result.toUIMessageStream` / `result.toUIMessageStreamResponse`
    // 这两个方法在 v7 的 d.ts 里已经标了 @deprecated。
    // 现在推荐用的是两个独立的 helper：
    //     toUIMessageStream(...) + pipeUIMessageStreamToResponse(...)
    // 这也是为什么「读 d.ts 比抄教程靠谱」。
    await pipeUIMessageStreamToResponse({
      response: res,
      stream: toUIMessageStream({
        stream: result.stream,
        tools: TOOLS,
      }),
      headers: {
        'X-Accel-Buffering': 'no',
      },
    })
  } catch (err) {
    console.error('[chat] fatal:', err)
    if (!res.headersSent) {
      res.status(500).json({ error: err?.message ?? '服务端错误' })
    } else {
      res.end()
    }
  }
})

/** GET /api/tools —— 列出可用工具，前端可以据此渲染「工具面板」 */
chatRouter.get('/tools', (_req, res) => {
  res.json({
    tools: TOOL_LIST.map((t) => ({
      name: t.name,
      description: t.description,
    })),
  })
})

chatRouter.get('/models', (_req, res) => {
  res.json({ model: MODEL, baseURL: process.env.LLM_BASE_URL })
})
