<script setup lang="ts">
/**
 * ============================================================
 * SourcePanel：右侧来源面板
 * ============================================================
 *
 * 【RAG 前端的核心组件】
 *   这个组件回答用户最关心的问题：「凭什么这么答？」
 *
 * 【交互设计（4 个必须有的）】
 *   1. 列出每条来源：文档名 / 章节 / 相似度 / 原文片段
 *   2. hover 角标 ↔ 侧边栏条目 双向高亮联动
 *   3. 点击角标 → 滚动到对应条目 + 展开完整原文
 *   4. 点击侧边栏条目 → 展示完整原文（默认折叠，因为 chunk 可能很长）
 *
 * 【为什么要「相似度」可视化】
 *   让用户能自己判断「这个来源靠不靠谱」。
 *   如果检索到的最高分只有 0.31，用户应该怀疑答案；
 *   如果是 0.89，用户就知道模型有依据。
 *   ★ 这是「把 AI 的不确定性可视化」——AI 产品用户体验的核心之一。
 */
import { ref, computed, watch, nextTick } from 'vue'
import type { SourceItem } from '../types'
import { findHighlightSentence } from '../plugins/markdownCitation'

const props = defineProps<{
  /** 来源列表 */
  sources: SourceItem[]
  /** 当前高亮的引用编号（由角标 hover / click 驱动） */
  activeId?: number
  /** 当前用户问题（用于在原文里定位高亮句） */
  query?: string
}>()

const emit = defineEmits<{
  (e: 'update:activeId', id: number | undefined): void
}>()

/** 展开完整原文的编号集合 */
const expanded = ref<Set<number>>(new Set())

/** 每个来源要滚动到的 DOM 引用 */
const itemRefs = ref<Record<number, HTMLElement | null>>({})

/** 高亮句：只有 activeId 对应的来源才需要算 */
const highlightMap = computed<Record<number, string | null>>(() => {
  const map: Record<number, string | null> = {}
  for (const s of props.sources) {
    map[s.index] = props.query ? findHighlightSentence(s.text, props.query) : null
  }
  return map
})

function setActive(id: number | undefined) {
  emit('update:activeId', id)
}

function toggleExpand(id: number) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

/**
 * 点击角标 → 滚动到对应来源条目。
 *
 * 【★ 为什么用 nextTick】
 *   展开状态是响应式的，但 DOM 更新要等 Vue 的下一个 tick。
 *   如果不等，scrollIntoView 找不到那个元素（还没渲染出来）。
 */
async function scrollTo(id: number) {
  expanded.value = new Set(expanded.value).add(id)
  await nextTick()
  const el = itemRefs.value[id]
  el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

/** 角标点击 → 高亮 + 滚动 */
function onCiteClick(id: number) {
  setActive(id)
  void scrollTo(id)
}

/** 外部（角标）驱动的高亮变化 → 同步滚动 */
watch(
  () => props.activeId,
  (id) => {
    if (id !== undefined) void scrollTo(id)
  },
)

defineExpose({ onCiteClick })
</script>

<template>
  <aside class="source-panel">
    <header class="source-panel__header">
      <span class="source-panel__title">来源</span>
      <span class="source-panel__count">{{ sources.length }} 条</span>
    </header>

    <div v-if="sources.length === 0" class="source-panel__empty">
      还没有检索到来源
    </div>

    <ul v-else class="source-panel__list">
      <li
        v-for="s in sources"
        :key="s.id"
        :ref="(el) => { itemRefs[s.index] = el as HTMLElement | null }"
        class="source-item"
        :class="{ 'source-item--active': activeId === s.index }"
        @mouseenter="setActive(s.index)"
        @mouseleave="setActive(undefined)"
      >
        <div class="source-item__head" @click="toggleExpand(s.index)">
          <span class="source-item__index">[{{ s.index }}]</span>
          <span class="source-item__doc">{{ s.source }}</span>
          <span v-if="s.section" class="source-item__section">{{ s.section }}</span>
          <span
            class="source-item__score"
            :class="{
              'source-item__score--low': s.score < 0.35,
              'source-item__score--mid': s.score >= 0.35 && s.score < 0.6,
              'source-item__score--high': s.score >= 0.6,
            }"
            :title="`混合得分 ${s.score.toFixed(3)}（向量 ${s.vectorScore.toFixed(3)} / BM25 ${s.bm25Score.toFixed(3)}）`"
          >
            {{ s.score.toFixed(2) }}
          </span>
        </div>

        <!-- 摘要（折叠时显示） -->
        <p v-if="!expanded.has(s.index)" class="source-item__snippet">
          {{ s.text.slice(0, 60) }}{{ s.text.length > 60 ? '…' : '' }}
        </p>

        <!-- 完整原文（展开时显示） -->
        <div v-else class="source-item__full">
          <template v-for="line in s.text.split('\n')" :key="line">
            <p
              class="source-item__line"
              :class="{
                'source-item__line--hl': !!highlightMap[s.index] && line.includes((highlightMap[s.index] as string).trim()),
              }"
            >
              {{ line }}
            </p>
          </template>
        </div>
      </li>
    </ul>
  </aside>
</template>

<style scoped>
.source-panel {
  display: flex;
  flex-direction: column;
  width: 320px;
  flex-shrink: 0;
  border-left: 1px solid #e5e7eb;
  background: #fafafa;
  overflow: hidden;
}

.source-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #e5e7eb;
}

.source-panel__title {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}

.source-panel__count {
  font-size: 12px;
  color: #9ca3af;
}

.source-panel__empty {
  padding: 24px 16px;
  font-size: 13px;
  color: #9ca3af;
  text-align: center;
}

.source-panel__list {
  flex: 1;
  margin: 0;
  padding: 8px;
  list-style: none;
  overflow-y: auto;
}

.source-item {
  margin-bottom: 6px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
}

.source-item:hover {
  border-color: #d1d5db;
}

.source-item--active {
  border-color: #93c5fd;
  background: #f0f7ff;
}

.source-item__head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.source-item__index {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 600;
  color: #2563eb;
}

.source-item__doc {
  color: #111827;
  font-weight: 500;
}

.source-item__section {
  color: #6b7280;
  font-size: 11px;
  padding: 1px 5px;
  background: #f3f4f6;
  border-radius: 3px;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-item__score {
  margin-left: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 3px;
}

.source-item__score--high {
  color: #047857;
  background: #d1fae5;
}

.source-item__score--mid {
  color: #b45309;
  background: #fef3c7;
}

.source-item__score--low {
  color: #b91c1c;
  background: #fee2e2;
}

.source-item__snippet {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #6b7280;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.source-item__full {
  margin-top: 6px;
  max-height: 320px;
  overflow-y: auto;
}

.source-item__line {
  margin: 0 0 2px;
  padding: 1px 4px;
  font-size: 12px;
  line-height: 1.6;
  color: #374151;
  border-radius: 3px;
  white-space: pre-wrap;
  word-break: break-word;
}

.source-item__line--hl {
  background: #fef08a;
  color: #1f2937;
  font-weight: 500;
}
</style>
