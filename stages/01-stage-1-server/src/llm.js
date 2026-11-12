import 'dotenv/config'
import OpenAI from 'openai'

/**
 * 模型客户端封装。
 *
 * 阶段 0 的核心结论：所有主流模型都兼容 OpenAI 的 chat.completions 协议，
 * 所以换模型 = 换 baseURL + model，不改任何业务代码。
 */
export const llm = new OpenAI({
  apiKey: process.env.LLM_API_KEY ?? 'missing-key',
  baseURL: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
})

export const MODEL = process.env.LLM_MODEL ?? 'deepseek-chat'

/**
 * 生成一条助手消息（非流式）。
 * 阶段 2+ 会用它做「标题生成」「会话摘要」这类旁路任务。
 */
export async function completeOnce(messages) {
  const res = await llm.chat.completions.create({
    model: MODEL,
    messages,
    temperature: 0.7,
  })
  return res.choices?.[0]?.message?.content ?? ''
}
