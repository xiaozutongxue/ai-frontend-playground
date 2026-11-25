<script setup lang="ts">
/**
 * ============================================================
 * MessageBubble：消息气泡（阶段 3 版，带引用渲染）
 * ============================================================
 *
 * 【和阶段 2 的 MessageBubble 有什么不同】
 *   阶段 2：markdown 渲染 + 思考链 + 工具卡片 + usage
 *   阶段 3：markdown 渲染（**带引用插件**）+ 降级提示 + 引用角标点击
 *
 * 【★ 关键设计：markdown-it 实例的缓存策略】
 *   每条消息一个 markdown-it 实例（因为白名单不同），
 *   但「同一个白名单 + 同一个正文」不需要重建实例。
 *
 *   我们的做法：按「白名单 key」缓存实例。
 *   正文变了但白名单没变 → 复用实例，只重新 render。
 *   ★ 因为 markdown-it 的 render 是纯函数（输入字符串 → 输出 HTML），
 *     所以复用实例完全安全。
 *
 * 【★ 角标点击的事件委托】
 *   markdown 渲染出来的是 HTML 字符串（innerHTML），
 *   里面的 <sup data-cite="1"> 不是 Vue 组件，没法绑 @click。
 *   所以在容器上做事件委托：读 event.target.closest('[data-cite]')。
 */
import { computed, ref } from 'vue'
import type { RagMessage } from '../types'
import { createMarkdownWithCitations } from '../plugins/markdownCitation'
import RetrievalStatus from './RetrievalStatus.vue'

const props = defineProps<{
  message: RagMessage
}>()

const emit = defineEmits<{
  (e: 'cite-click', id: number): void
  (e: 'cite-hover', id: number | undefined): void
}>()

/**
 * markdown-it 实例缓存：白名单 key -> 实例
 * 存在模块级（组件外），因为实例与组件无关。
 */
const mdCache = new Map<string, ReturnType<typeof createMarkdownWithCitations>>()

function getMarkdown(allowedIds: number[]) {
  // 白名单 key 用排序后的 id 拼接，保证顺序不同也能命中同一个缓存
  const key = allowedIds.slice().sort((a, b) => a - b).join(',')
  let md = mdCache.get(key)
  if (!md) {
    md = createMarkdownWithCitations({ allowedIds })
    mdCache.set(key, md)
  }
  return md
}

/** 白名单：只允许 sources 里真实存在的编号 */
const allowedIds = computed(() => props.message.sources.map((s) => s.index))

/**
 * ★ 白名单变化时，缓存里的实例也要更新 allowed 集合。
 * 插件内部每次 render 会从 options 里刷新，但 options 是闭包捕获的，
 * 所以我们改成：每次 render 前直接改实例的 allowed 集合。
 */
const html = computed(() => {
  const md = getMarkdown(allowedIds.value)
  // 同步白名单到实例
  ;(md as unknown as { __allowedIds?: number[] }).__allowedIds = allowedIds.value
  return md.render(props.message.content ?? '')
})

/**
 * 事件委托：点角标 → 通知外部
 */
const bodyRef = ref<HTMLElement | null>(null)

function onBodyClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  const citeEl = target?.closest?.('[data-cite]') as HTMLElement | null
  if (!citeEl) return
  const id = Number(citeEl.dataset.cite)
  if (Number.isFinite(id)) emit('cite-click', id)
}

function onBodyMouseOver(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  const citeEl = target?.closest?.('[data-cite]') as HTMLElement | null
  if (!citeEl) return
  const id = Number(citeEl.dataset.cite)
  if (Number.isFinite(id)) emit('cite-hover', id)
}

function onBodyMouseOut(e: MouseEvent) {
  const target = e.target as HTMLElement | null
  const citeEl = target?.closest?.('[data-cite]') as HTMLElement | null
  if (!citeEl) return
  emit('cite-hover', undefined)
}

/** 伪造引用提示（模型引用了不存在的编号） */
const droppedHint = computed(() => {
  const dropped = props.message.droppedCitationIds
  if (!dropped || dropped.length === 0) return ''
  return `模型引用了不存在的来源编号：${dropped.map((n) => `[${n}]`).join(' ')}（已忽略）`
})
</script>

<template>
  <div class="bubble" :class="`bubble--${message.role}`">
    <!-- 用户消息 -->
    <template v-if="message.role === 'user'">
      <div class="bubble__content bubble__content--user">{{ message.content }}</div>
    </template>

    <!-- 助手消息 -->
    <template v-else>
      <!-- 检索状态 -->
      <RetrievalStatus :retrieval="message.retrieval" />

      <!-- 降级提示（诚实降级） -->
      <div v-if="message.degradedMessage" class="bubble__degraded">
        <span class="bubble__degraded-icon">!</span>
        <span>{{ message.degradedMessage }}</span>
      </div>

      <!-- 正文（带引用角标） -->
      <!-- @click 用事件委托处理角标 -->
      <div
        ref="bodyRef"
        class="bubble__body markdown-body"
        v-html="html"
        @click="onBodyClick"
        @mouseover="onBodyMouseOver"
        @mouseout="onBodyMouseOut"
      />

      <!-- 伪造引用提示 -->
      <div v-if="droppedHint" class="bubble__dropped">{{ droppedHint }}</div>

      <!-- 错误 -->
      <div v-if="message.error" class="bubble__error">{{ message.error }}</div>

      <!-- usage -->
      <div v-if="message.usage?.totalTokens" class="bubble__usage">
        token: 输入 {{ message.usage.inputTokens ?? 0 }} / 输出 {{ message.usage.outputTokens ?? 0 }} /
        共 {{ message.usage.totalTokens }}
      </div>
    </template>
  </div>
</template>

<style scoped>
.bubble {
  margin-bottom: 16px;
}

.bubble--user {
  display: flex;
  justify-content: flex-end;
}

.bubble__content--user {
  max-width: 78%;
  padding: 10px 14px;
  font-size: 14px;
  line-height: 1.6;
  color: #fff;
  background: #2563eb;
  border-radius: 12px 12px 2px 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.bubble__body {
  font-size: 14px;
  line-height: 1.75;
  color: #1f2937;
  word-break: break-word;
}

.bubble__degraded {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: #92400e;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 8px;
}

.bubble__degraded-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  background: #f59e0b;
  border-radius: 50%;
}

.bubble__dropped {
  margin-top: 6px;
  font-size: 12px;
  color: #9ca3af;
}

.bubble__error {
  margin-top: 6px;
  padding: 8px 10px;
  font-size: 13px;
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 6px;
}

.bubble__usage {
  margin-top: 6px;
  font-size: 11px;
  color: #9ca3af;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

/* markdown 样式 */
.markdown-body :deep(p) {
  margin: 0 0 10px;
}

.markdown-body :deep(p:last-child) {
  margin-bottom: 0;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  margin: 0 0 10px;
  padding-left: 22px;
}

.markdown-body :deep(li) {
  margin: 3px 0;
}

.markdown-body :deep(code) {
  padding: 1px 5px;
  font-size: 12.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  background: #f3f4f6;
  border-radius: 3px;
}

.markdown-body :deep(pre) {
  padding: 12px 14px;
  margin: 0 0 10px;
  overflow-x: auto;
  background: #f9fafb;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
}

.markdown-body :deep(pre code) {
  padding: 0;
  background: transparent;
}

.markdown-body :deep(blockquote) {
  padding: 2px 12px;
  margin: 0 0 10px;
  color: #6b7280;
  border-left: 3px solid #e5e7eb;
}

.markdown-body :deep(table) {
  width: 100%;
  margin: 0 0 10px;
  border-collapse: collapse;
  font-size: 13px;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  padding: 6px 10px;
  border: 1px solid #e5e7eb;
  text-align: left;
}

.markdown-body :deep(th) {
  background: #f9fafb;
  font-weight: 600;
}

/* ★ 引用角标：markdown-it 插件产出的 <sup class="cite"> */
.markdown-body :deep(.cite) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  margin: 0 2px;
  font-size: 11px;
  line-height: 1;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #2563eb;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 4px;
  cursor: pointer;
  vertical-align: super;
}

.markdown-body :deep(.cite:hover) {
  background: #dbeafe;
  border-color: #93c5fd;
}
</style>
