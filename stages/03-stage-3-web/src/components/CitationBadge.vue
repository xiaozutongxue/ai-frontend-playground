<script setup lang="ts">
/**
 * ============================================================
 * CitationBadge：正文里的引用角标
 * ============================================================
 *
 * 【为什么单独抽一个组件，而不是直接在 markdown-it 插件里写 HTML】
 *   插件产出的 HTML 是静态字符串（`<sup class="cite" data-cite="1">[1]</sup>`），
 *   没有交互能力。要让角标「可点击」且「点了能通知外部」，
 *   两条路：
 *     A. 事件委托（推荐）：在消息容器上监听 click，读 target.dataset.cite
 *     B. Vue 组件渲染角标：插件产出 Vue 组件的占位 token
 *
 *   我们选 A，因为 markdown-it 的输出是 innerHTML 字符串，
 *   塞 Vue 组件进去需要额外的编译步骤（vue-markdown 那一套），
 *   复杂度和收益不成比例。
 *
 *   ★ 事件委托的面试价值：
 *     「动态内容里的事件绑定怎么做？」
 *     答：用事件委托（event delegation）—— 父容器一个监听器，
 *     根据 target.closest('[data-cite]') 找目标。
 *     优点：不需要为每个角标绑监听器；内容更新后不用重新绑定。
 */
import { computed } from 'vue'

const props = defineProps<{
  /** 引用编号 */
  id: number
  /** 是否命中（命中=有对应来源；未命中=模型编的号） */
  valid: boolean
}>()

const emit = defineEmits<{
  (e: 'cite-click', id: number): void
}>()

const label = computed(() => `[${props.id}]`)
const title = computed(() =>
  props.valid ? `查看来源 ${props.id}` : `来源 ${props.id} 不存在（模型未引用真实来源）`,
)
</script>

<template>
  <button
    type="button"
    class="cite"
    :class="{ 'cite--invalid': !valid }"
    :data-cite="id"
    :title="title"
    @click.stop="emit('cite-click', id)"
  >
    {{ label }}
  </button>
</template>

<style scoped>
.cite {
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
  transition: background 0.12s ease, border-color 0.12s ease;
}

.cite:hover {
  background: #dbeafe;
  border-color: #93c5fd;
}

.cite--invalid {
  color: #9ca3af;
  background: #f3f4f6;
  border-color: #e5e7eb;
  cursor: not-allowed;
}

.cite--invalid:hover {
  background: #f3f4f6;
  border-color: #e5e7eb;
}
</style>
