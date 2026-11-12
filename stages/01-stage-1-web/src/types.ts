export interface UiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** 思考链，独立于正文展示 */
  reasoning?: string
  /** assistant 消息的状态 */
  status?: 'streaming' | 'done' | 'error'
  error?: string
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

let seq = 0
export function nextId(): string {
  seq += 1
  return `m${Date.now().toString(36)}-${seq}`
}
