import 'dotenv/config'
import { createOpenAI } from '@ai-sdk/openai'

/**
 * Vercel AI SDK 的模型实例（阶段 3，与阶段 2 相同）。
 *
 * 阶段 3 的对话模型就是普通聊天模型 —— RAG 只是在它前面加了一段检索，
 * 模型本身不需要换。**这一点很重要**：RAG 不是「换了个更强的模型」，
 * 是「给同一个模型喂了更相关的上下文」。
 *
 * ★ 国内模型（DeepSeek / 通义 / Kimi / Ollama）必须用 `openai.chat(modelId)`，
 *   用成 `openai.responses(...)` 会 404。
 */
export const openai = createOpenAI({
  apiKey: process.env.LLM_API_KEY ?? 'missing-key',
  baseURL: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
  name: 'llm',
})

export const MODEL = process.env.LLM_MODEL ?? 'deepseek-chat'

export function getModel(modelId = MODEL) {
  return openai.chat(modelId)
}
