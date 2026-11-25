<script setup lang="ts">
/**
 * ============================================================
 * App：阶段 3 主界面
 * ============================================================
 *
 * 【布局】
 *   左侧：消息列表（用户 + 助手气泡）
 *   右侧：来源面板（SourcePanel）
 *
 * 【★ 角标 ↔ 来源面板的联动】
 *   App 是唯一知道「两条消息流」的地方：
 *   - 正文角标 hover → 高亮来源面板对应条目
 *   - 正文角标 click → 来源面板滚动到该条目并展开
 *   - 来源面板 hover → 反向高亮（这里只做视觉，不回滚正文）
 *
 *   ★ 为什么联动逻辑放 App 而不是各组件内部：
 *     跨组件的「双向联动」必须有单一数据源（activeId），
 *     放 App 里最简单，也最符合 Vue 的「自顶向下」数据流。
 */
import { ref, computed, nextTick, watch } from 'vue'
import { useRagChat } from './api/useRagChat'
import MessageBubble from './components/MessageBubble.vue'
import SourcePanel from './components/SourcePanel.vue'
import type { SourceItem } from './types'

const { messages, isStreaming, error, send, stop, clear } = useRagChat()

const input = ref('')
const activeId = ref<number | undefined>(undefined)
const messageListRef = ref<HTMLElement | null>(null)
const sourcePanelRef = ref<InstanceType<typeof SourcePanel> | null>(null)

/**
 * 当前显示的来源列表 = 最后一条助手消息的 sources。
 * ★ 为什么只取最后一条：多轮对话里每轮检索的来源不同，
 *   面板展示「当前这一轮」的来源才有意义。
 */
const currentSources = computed<SourceItem[]>(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]
    if (m.role === 'assistant') return m.sources ?? []
  }
  return []
})

/** 当前问题（用于来源面板里定位高亮句） */
const currentQuery = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]
    if (m.role === 'user') return m.content
  }
  return ''
})

async function onSend() {
  const text = input.value.trim()
  if (!text || isStreaming.value) return
  input.value = ''
  await send(text)
}

/** 正文角标点击 → 通知来源面板滚动 */
function onCiteClick(id: number) {
  activeId.value = id
  sourcePanelRef.value?.onCiteClick(id)
}

function onCiteHover(id: number | undefined) {
  activeId.value = id
}

/** 自动滚动：接近底部才跟随 */
const nearBottom = ref(true)
function onScroll() {
  const el = messageListRef.value
  if (!el) return
  nearBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 120
}

watch(
  () => messages.value.map((m) => m.content.length).join(','),
  async () => {
    if (!nearBottom.value) return
    await nextTick()
    const el = messageListRef.value
    if (el) el.scrollTop = el.scrollHeight
  },
)

const EXAMPLES = [
  '订单 20241112 的物流信息是什么？',
  '退款政策是怎么规定的？',
  'E_RATE_429 错误码是什么意思？',
]
</script>

<template>
  <div class="app">
    <!-- 顶部 -->
    <header class="app__header">
      <h1 class="app__title">阶段 3 · RAG + 引用溯源</h1>
      <div class="app__actions">
        <button class="app__btn" :disabled="isStreaming" @click="stop">停止</button>
        <button class="app__btn" @click="clear">清空</button>
      </div>
    </header>

    <div class="app__body">
      <!-- 左侧消息区 -->
      <main class="app__main">
        <div ref="messageListRef" class="app__messages" @scroll="onScroll">
          <!-- 空状态 -->
          <div v-if="messages.length === 0" class="app__empty">
            <p class="app__empty-title">问我一个知识库里的问题</p>
            <p class="app__empty-sub">答案会附带可点击的引用角标，点开能看到依据</p>
            <ul class="app__examples">
              <li v-for="ex in EXAMPLES" :key="ex">
                <button class="app__example" @click="input = ex">{{ ex }}</button>
              </li>
            </ul>
          </div>

          <!-- 消息列表 -->
          <MessageBubble
            v-for="m in messages"
            :key="m.id"
            :message="m"
            @cite-click="onCiteClick"
            @cite-hover="onCiteHover"
          />
        </div>

        <!-- 错误横幅 -->
        <div v-if="error" class="app__error">{{ error }}</div>

        <!-- 输入区 -->
        <div class="app__input-bar">
          <textarea
            v-model="input"
            class="app__input"
            rows="2"
            placeholder="输入问题（Enter 发送，Shift+Enter 换行）"
            @keydown.enter.exact.prevent="onSend"
          />
          <button class="app__send" :disabled="isStreaming || !input.trim()" @click="onSend">
            {{ isStreaming ? '生成中…' : '发送' }}
          </button>
        </div>
      </main>

      <!-- 右侧来源面板 -->
      <SourcePanel
        ref="sourcePanelRef"
        :sources="currentSources"
        :active-id="activeId"
        :query="currentQuery"
        @update:active-id="activeId = $event"
      />
    </div>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #fff;
}

.app__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid #e5e7eb;
  flex-shrink: 0;
}

.app__title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #111827;
}

.app__actions {
  display: flex;
  gap: 8px;
}

.app__btn {
  padding: 5px 12px;
  font-size: 12px;
  color: #4b5563;
  background: #fff;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  cursor: pointer;
}

.app__btn:hover:not(:disabled) {
  background: #f9fafb;
}

.app__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.app__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.app__main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.app__messages {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px;
}

.app__empty {
  padding: 60px 0;
  text-align: center;
}

.app__empty-title {
  margin: 0 0 6px;
  font-size: 15px;
  color: #374151;
  font-weight: 500;
}

.app__empty-sub {
  margin: 0 0 20px;
  font-size: 13px;
  color: #9ca3af;
}

.app__examples {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.app__example {
  padding: 6px 14px;
  font-size: 13px;
  color: #374151;
  background: #f9fafb;
  border: 1px solid #e5e7eb;
  border-radius: 16px;
  cursor: pointer;
}

.app__example:hover {
  border-color: #93c5fd;
  color: #2563eb;
}

.app__error {
  padding: 8px 24px;
  font-size: 13px;
  color: #b91c1c;
  background: #fef2f2;
  border-top: 1px solid #fecaca;
}

.app__input-bar {
  display: flex;
  gap: 10px;
  padding: 12px 20px;
  border-top: 1px solid #e5e7eb;
  flex-shrink: 0;
}

.app__input {
  flex: 1;
  padding: 9px 12px;
  font-size: 14px;
  font-family: inherit;
  line-height: 1.5;
  color: #1f2937;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  resize: none;
  outline: none;
}

.app__input:focus {
  border-color: #93c5fd;
}

.app__send {
  padding: 0 20px;
  font-size: 14px;
  color: #fff;
  background: #2563eb;
  border: none;
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
}

.app__send:disabled {
  background: #93c5fd;
  cursor: not-allowed;
}
</style>
