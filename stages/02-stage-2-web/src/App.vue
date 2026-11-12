<script setup lang="ts">
import { ref, nextTick, onMounted, watch } from 'vue'
import { useStage2Chat } from './api/useChat'
import MessageBubble from './components/MessageBubble.vue'

/**
 * ============================================================
 * 阶段 2 的 App —— 用 SDK 重写之后瘦了多少
 * ============================================================
 *
 * 对比阶段 1（stages/01-stage-1-web/src/App.vue）的变化：
 *
 * 【删掉的】
 *   - controller: AbortController | null        -> SDK 的 stop()
 *   - appendTo(id, field, text)                 -> SDK 自动维护 messages
 *   - history / onKeydown 里拼装 messages 数组   -> SDK 自动带历史
 *   - 自己判断「哪条消息在流式」                 -> SDK 的 status
 *   - messages.value.push(...) 手工造消息        -> SDK 的 sendMessage
 *
 * 【保留的】（这些 SDK 不管，是产品能力）
 *   - 自动滚动（且只在接近底部时跟随）
 *   - Enter 发送 / Shift+Enter 换行
 *   - 上下键切换历史输入
 *   - 停止按钮
 *   - 错误横幅
 *
 * ★ 这就是「从 0 到 1 手搓 -> 用 SDK 提速」的体感：
 *   App.vue 从 ~180 行降到 ~130 行，
 *   而真正难的部分（工具卡片）一行都没少。
 */

const { messages, isStreaming, error, send, stop, regenerate, status } = useStage2Chat()

const input = ref('')
const scrollBox = ref<HTMLElement | null>(null)
const inputBox = ref<HTMLTextAreaElement | null>(null)

/**
 * 【坑点：自动滚动】
 * 只在用户「本来就在底部」时才跟随。
 * 如果用户正在往上翻历史，硬把他拽回底部是很讨厌的体验。
 */
function maybeScroll() {
  const el = scrollBox.value
  if (!el) return
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
  if (nearBottom) {
    el.scrollTop = el.scrollHeight
  }
}

/** 消息变化时滚动（流式过程中 SDK 会持续更新 messages） */
watch(
  () => messages.value,
  () => {
    nextTick(() => maybeScroll())
  },
  { deep: true },
)

async function handleSend() {
  const text = input.value.trim()
  if (!text || isStreaming.value) return
  input.value = ''
  await send(text)
}

/** 停止生成 */
function handleStop() {
  stop()
}

/** 重新生成最后一条回复 */
async function handleRegenerate() {
  if (isStreaming.value) return
  await regenerate()
}

/** 键盘：上下键切换历史输入 */
const history = ref<string[]>([])
let histIdx = -1
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    if (input.value.trim()) history.value.unshift(input.value.trim())
    histIdx = -1
    handleSend()
    return
  }
  if (e.key === 'ArrowUp') {
    if (histIdx < history.value.length - 1) {
      histIdx++
      input.value = history.value[histIdx]
      e.preventDefault()
    }
  } else if (e.key === 'ArrowDown') {
    if (histIdx > 0) {
      histIdx--
      input.value = history.value[histIdx]
    } else if (histIdx === 0) {
      histIdx = -1
      input.value = ''
    }
    e.preventDefault()
  }
}

function autoGrow(e: Event) {
  const ta = e.target as HTMLTextAreaElement
  ta.style.height = 'auto'
  ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'
}

onMounted(() => inputBox.value?.focus())
</script>

<template>
  <h1>AI 对话 · 阶段 2：工具调用（useChat + Agent 循环）</h1>
  <div class="sub">
    后端 Node + AI SDK v7（标准 UI Message Stream）· 前端 Vue 3 + @ai-sdk/vue 的 useChat
    · 已注册工具：get_weather / query_sql / calculate
  </div>

  <div v-if="error" class="banner">⚠ {{ error.message }}</div>

  <div ref="scrollBox" class="list">
    <MessageBubble v-for="m in messages" :key="m.id" :msg="m" />

    <div v-if="!messages.length" class="empty">
      试试这些（会触发工具调用）：<br />
      · 北京今天天气怎么样？<br />
      · 查一下北京已完成的订单总金额<br />
      · (128*3+56)/4 等于多少？
    </div>
  </div>

  <div class="composer">
    <textarea
      ref="inputBox"
      v-model="input"
      :placeholder="isStreaming ? '生成中…' : '输入消息，Enter 发送，Shift+Enter 换行'"
      :disabled="isStreaming"
      rows="1"
      @input="autoGrow"
      @keydown="onKeydown"
    />
    <div class="actions">
      <button v-if="isStreaming" class="btn stop" @click="handleStop">停止</button>
      <button v-else class="btn" :disabled="!input.trim()" @click="handleSend">发送</button>
      <button
        v-if="!isStreaming && messages.length"
        class="btn ghost"
        title="用同样的问题重新生成一次"
        @click="handleRegenerate"
      >
        重答
      </button>
    </div>
  </div>

  <div class="status-bar">
    状态：{{ status }}
    <span v-if="isStreaming" class="streaming-dot" />
  </div>
</template>

<style scoped>
.list {
  min-height: 300px;
}
.empty {
  color: #9aa0a6;
  font-size: 13px;
  line-height: 1.8;
  padding: 20px 4px;
}
.banner {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 13px;
  margin-bottom: 10px;
}
.composer {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  max-width: 860px;
  margin: 0 auto;
  padding: 10px 16px 12px;
  background: #fafbfc;
  border-top: 1px solid #e8eaed;
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
.composer textarea {
  flex: 1;
  resize: none;
  border: 1px solid #d0d7de;
  border-radius: 8px;
  padding: 8px 10px;
  font: inherit;
  font-size: 13px;
  outline: none;
}
.composer textarea:focus {
  border-color: #0969da;
}
.actions {
  display: flex;
  gap: 6px;
  flex: none;
}
.btn {
  border: 1px solid #1f883d;
  background: #1f883d;
  color: #fff;
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn.stop {
  background: #d1242f;
  border-color: #d1242f;
}
.btn.ghost {
  background: transparent;
  color: #57606a;
  border-color: #d0d7de;
}
.status-bar {
  position: fixed;
  right: 12px;
  bottom: 6px;
  font-size: 11px;
  color: #9aa0a6;
  display: flex;
  align-items: center;
  gap: 4px;
}
.streaming-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #0969da;
  animation: pulse 1s infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.2;
  }
}
</style>
