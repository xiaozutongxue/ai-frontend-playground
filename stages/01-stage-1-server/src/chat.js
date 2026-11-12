import { Router } from 'express'
import { llm, MODEL } from './llm.js'

export const chatRouter = Router()

const SYSTEM_PROMPT = `你是一个乐于助人的中文 AI 助手。
回答要求：
- 用中文回答，结构清晰，必要时使用 Markdown（列表、代码块、表格）
- 涉及代码时使用带语言标注的代码块
- 简洁但信息完整，不说废话`

/**
 * POST /api/chat —— SSE 流式对话接口
 *
 * 协议（text/event-stream）：
 *   data: {"type":"delta","content":"增量文本"}\n\n
 *   data: {"type":"reasoning","content":"思考内容"}\n\n   (部分模型支持)
 *   data: {"type":"usage","usage":{...}}\n\n
 *   data: {"type":"error","message":"..."}\n\n
 *   data: [DONE]\n\n
 *
 * 教学重点：为什么用 SSE 而不是 WebSocket？
 *   - 数据流是单向的（服务端 -> 客户端），SSE 基于普通 HTTP，天然过代理/网关
 *   - 浏览器原生支持 EventSource，但我们要 POST body，所以用 fetch + ReadableStream 手动解析
 *   - 自动重连由我们自己控制（这里不做自动重连，见阶段 4）
 */
chatRouter.post('/chat', async (req, res) => {
  const { messages = [], temperature = 0.7 } = req.body ?? {}

  if (!Array.isArray(messages) || messages.length === 0) {
    res.status(400).json({ error: 'messages 不能为空' })
    return
  }
  req.on('close', () => {
    console.log('[chat] 客户端断开了')
  })
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // 关闭 Nginx 缓冲，否则 SSE 会被攒着一次性吐出来
    'X-Accel-Buffering': 'no',
  })

  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)

  try {
    const stream = await llm.chat.completions.create({
      model: MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      temperature,
      stream: true,
      stream_options: { include_usage: true },
    })

    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta

      // 深度思考模型（DeepSeek reasoner / Claude thinking）会走 reasoning_content
      if (delta?.reasoning_content) {
        send({ type: 'reasoning', content: delta.reasoning_content })
      }
      if (delta?.content) {
        send({ type: 'delta', content: delta.content })
      }

      if (chunk.usage) {
        send({
          type: 'usage',
          usage: {
            prompt_tokens: chunk.usage.prompt_tokens,
            completion_tokens: chunk.usage.completion_tokens,
            total_tokens: chunk.usage.total_tokens,
          },
        })
      }
    }

    res.write('data: [DONE]\n\n')
  } catch (err) {
    console.error('[chat] stream error:', err)
    // 已经发过 SSE 头，不能再改状态码，只能在流里报错
    send({ type: 'error', message: err?.message ?? '服务端错误' })
    res.write('data: [DONE]\n\n')
  } finally {
    res.end()
  }
})

/** GET /api/models —— 看看当前连的是哪个模型（阶段 0 心智模型用） */
chatRouter.get('/models', (_req, res) => {
  res.json({ model: MODEL, baseURL: process.env.LLM_BASE_URL })
})
