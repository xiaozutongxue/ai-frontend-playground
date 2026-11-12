import 'dotenv/config'
import { createOpenAI } from '@ai-sdk/openai'

/**
 * Vercel AI SDK 的模型实例（阶段 2，AI SDK v7）。
 *
 * 【和阶段 1 的对比】
 * - 阶段 1：`new OpenAI({ apiKey, baseURL })` + 手写 fetch + 手写 SSE 解析
 * - 阶段 2：SDK 把协议差异、工具调用、多步 Agent 循环都封装了
 *
 * 底层的 OpenAI 兼容协议没变 —— baseURL 还是那个 baseURL。
 *
 * 【v7 升级要点：provider 拆成了两条线】
 * v4 的 `createOpenAI(...)` 直接当函数用：`openai('gpt-4o')`。
 * v4（@ai-sdk/openai@4）拆成了：
 *   - `openai.chat(modelId)`   -> POST {baseURL}/chat/completions  （OpenAI 兼容协议）
 *   - `openai.responses(modelId)` -> POST {baseURL}/responses       （OpenAI Responses API）
 *
 * ★ 国内模型（DeepSeek / 通义 / Kimi / Ollama）都是「OpenAI 兼容的 chat/completions」，
 *   所以必须用 `openai.chat(...)`。用错成 responses 就会 404。
 *
 * ★ v4 还移除了 `compatibility: 'compatible'` 选项。
 *   以前这个选项用来关掉 streamOptions 等新特性，现在 chat 模型本身就按兼容模式实现。
 */
export const openai = createOpenAI({
  apiKey: process.env.LLM_API_KEY ?? 'missing-key',
  baseURL: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
  name: 'llm',
})

export const MODEL = process.env.LLM_MODEL ?? 'deepseek-chat'

/**
 * 统一的模型入口。将来要换 provider（比如 Anthropic / 智谱），
 * 只要在这里换，其它代码一行不用改 —— 这就是「模型是可替换依赖」的意义。
 */
export function getModel(modelId = MODEL) {
  return openai.chat(modelId)
}
