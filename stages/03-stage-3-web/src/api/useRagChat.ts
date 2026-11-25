import { ref, computed, type Ref } from 'vue'
import type { RagEvent, RagMessage, RetrievalInfo, SourceItem } from '../types'

/**
 * ============================================================
 * 阶段 3：手写 SSE 消费（复用阶段 1 手写流式的那套能力）
 * ============================================================
 *
 * 【为什么阶段 3 又要手写一遍流式】
 *   阶段 1 手写 → 阶段 2 用 SDK → 阶段 3 回到手写。
 *   不是倒退，而是因为阶段 3 的协议是自定义的，SDK 覆盖不到。
 *   重要的是：**你现在写第二遍，认知和阶段 1 写第一遍完全不同**。
 *
 *   阶段 1 写的时候你不知道「为什么必须 decoder 流式解码」；
 *   现在你知道了，因为中文 UTF-8 一个字符 3 字节，
 *   半个包解码出来就是乱码。
 *
 * 【阶段 1 手写版 vs 阶段 3 手写版：少了什么】
 *   阶段 1 有：decoder / 半包 / SSE 分包 / JSON.parse / AbortController
 *   阶段 3 多了：事件类型分发（8 种）、多消息列表维护、来源状态关联
 *   阶段 3 少了：自动滚动、错误分级（那些在 App.vue / MessageBubble 里）
 *
 * 【手写 SSE 的 4 个坑，这里全部再踩一遍】
 *   1. 半包：网络分片不按语义边界切，必须自己攒够 `data: xxx\n\n`
 *   2. 解码：必须 `decoder.decode(value, { stream: true })`
 *   3. 分包：按 `\n\n` 切，不是按 `\n`
 *   4. 中断：signal 必须传给 fetch
 */

export interface UseRagChat {
  messages: Ref<RagMessage[]>
  isStreaming: Ref<boolean>
  error: Ref<string | undefined>
  send: (text: string) => Promise<void>
  stop: () => void
  clear: () => void
}

const API_URL = '/api/chat'

export function useRagChat(): UseRagChat {
  const messages = ref<RagMessage[]>([])
  const isStreaming = ref(false)
  const error = ref<string | undefined>(undefined)

  let controller: AbortController | null = null
  let seq = 0

  function pushUser(text: string) {
    messages.value.push({
      id: `u-${++seq}`,
      role: 'user',
      content: text,
      sources: [],
      usedCitationIds: [],
      droppedCitationIds: [],
      retrieval: { stage: 'idle' },
      status: 'done',
    })
  }

  function pushAssistant(): RagMessage {
    const msg: RagMessage = {
      id: `a-${++seq}`,
      role: 'assistant',
      content: '',
      sources: [],
      usedCitationIds: [],
      droppedCitationIds: [],
      retrieval: { stage: 'idle' },
      status: 'streaming',
    }
    messages.value.push(msg)
    return msg
  }

  /**
   * 处理单个事件。
   *
   * 【为什么要单独抽出来】
   *   因为这样可以脱离网络单独测试 —— 面试时「你怎么测你的流式解析」
   *   答：我把事件处理抽成纯函数，直接喂事件数组测，不用起服务。
   */
  function applyEvent(msg: RagMessage, ev: RagEvent) {
    switch (ev.type) {
      case 'retrieval': {
        msg.retrieval = {
          stage: ev.stage,
          query: ev.query ?? msg.retrieval.query,
          foundCount: ev.foundCount ?? msg.retrieval.foundCount,
          keptCount: ev.keptCount ?? msg.retrieval.keptCount,
          reason: ev.reason ?? msg.retrieval.reason,
        }
        break
      }
      case 'delta': {
        // ★ 增量追加：直接改对象属性即可（Vue3 深层响应式）
        msg.content += ev.content
        break
      }
      case 'sources': {
        msg.sources = ev.sources as SourceItem[]
        break
      }
      case 'citations': {
        msg.usedCitationIds = ev.used ?? []
        msg.droppedCitationIds = ev.dropped ?? []
        break
      }
      case 'usage': {
        msg.usage = {
          inputTokens: ev.inputTokens,
          outputTokens: ev.outputTokens,
          totalTokens: ev.totalTokens,
        }
        break
      }
      case 'degraded': {
        // ★ 诚实降级：不是把答案藏起来，而是明确告诉用户「资料里没有」
        msg.degradedMessage = ev.message
        msg.retrieval = { ...msg.retrieval, stage: 'degraded', reason: ev.reason }
        break
      }
      case 'error': {
        msg.error = ev.message
        msg.status = 'error'
        break
      }
      case 'done': {
        if (msg.status !== 'error') msg.status = 'done'
        break
      }
    }
  }

  async function send(text: string) {
    const trimmed = text.trim()
    if (!trimmed || isStreaming.value) return

    error.value = undefined
    pushUser(trimmed)
    const assistant = pushAssistant()

    controller = new AbortController()
    isStreaming.value = true

    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { id: 'u', role: 'user', parts: [{ type: 'text', text: trimmed }] },
          ],
        }),
        signal: controller.signal,
      })

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }

      const reader = res.body.getReader()
      // ★★★ 坑 1：必须 stream:true，否则半个 UTF-8 字符会被解成 �
      const decoder = new TextDecoder('utf-8')
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })

        // ★★★ 坑 2/3：SSE 按 \n\n 分包，不是按 \n
        let sep = buffer.indexOf('\n\n')
        while (sep !== -1) {
          const raw = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)

          for (const line of raw.split('\n')) {
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload || payload === '[DONE]') continue
            try {
              applyEvent(assistant, JSON.parse(payload) as RagEvent)
            } catch (e) {
              console.warn('[rag] 解析事件失败:', payload, e)
            }
          }
          sep = buffer.indexOf('\n\n')
        }
      }

      // 收尾：把最后一段没带换行的残余解出来
      const tail = decoder.decode()
      if (tail) buffer += tail
      if (buffer.trim().startsWith('data:')) {
        const payload = buffer.trim().slice(5).trim()
        if (payload && payload !== '[DONE]') {
          try {
            applyEvent(assistant, JSON.parse(payload) as RagEvent)
          } catch {
            /* 忽略残留 */
          }
        }
      }

      if (assistant.status === 'streaming') assistant.status = 'done'
    } catch (err) {
      // ★★★ 坑 4：AbortError 是「用户主动中断」，不算错误
      if ((err as Error)?.name === 'AbortError') {
        assistant.status = 'done'
        assistant.content += '\n\n（已中断）'
      } else {
        const msg = (err as Error)?.message ?? '请求失败'
        error.value = msg
        assistant.error = msg
        assistant.status = 'error'
      }
    } finally {
      isStreaming.value = false
      controller = null
    }
  }

  function stop() {
    controller?.abort()
    controller = null
    isStreaming.value = false
  }

  function clear() {
    messages.value = []
    error.value = undefined
  }

  return {
    messages,
    isStreaming,
    error,
    send,
    stop,
    clear,
    // 顺便暴露一个 computed 方便外层用
    lastRetrieval: computed<RetrievalInfo | undefined>(() => {
      const m = messages.value[messages.value.length - 1]
      return m?.retrieval
    }),
  } as UseRagChat & { lastRetrieval: Ref<RetrievalInfo | undefined> }
}
