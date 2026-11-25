<script setup lang="ts">
/**
 * ============================================================
 * RetrievalStatus：检索状态可视化
 * ============================================================
 *
 * 【为什么要做这个】
 *   RAG 最怕「用户等了很久，不知道系统在干嘛」。
 *   检索 + 重排 + 生成可能要 1~3 秒，
 *   如果这段时间界面是空白的，用户会以为卡死。
 *
 * 【状态机的四个阶段】
 *   检索中 → 找到 N 条 → 重排后保留 M 条 → 生成中 → 完成
 *
 *   ★ 每一步都告诉用户「系统在做什么 + 做了多少」，
 *     这比一个孤零零的 loading spinner 有用得多。
 *
 * 【★ 为什么「重排后保留 M 条」这一步最值得展示】
 *   因为它暴露了系统的「筛选」行为：
 *   召回了 20 条，最终只用了 3 条。
 *   用户能据此判断「资料很多但只用了最相关的 3 条」。
 *   这是 RAG 系统可信度的一部分。
 */
import { computed } from 'vue'
import type { RetrievalInfo } from '../types'

const props = defineProps<{
  retrieval: RetrievalInfo
}>()

const steps = computed(() => {
  const r = props.retrieval
  const list: Array<{ key: string; label: string; state: 'done' | 'active' | 'idle' | 'error'; detail?: string }> = []

  // 1. 检索
  if (r.stage === 'idle') {
    list.push({ key: 'search', label: '检索', state: 'idle' })
  } else {
    list.push({
      key: 'search',
      label: '检索',
      state: r.stage === 'error' ? 'error' : 'done',
      detail: r.foundCount !== undefined ? `找到 ${r.foundCount} 条` : undefined,
    })
  }

  // 2. 重排
  if (r.foundCount !== undefined && r.keptCount !== undefined) {
    list.push({
      key: 'rerank',
      label: '重排',
      state: 'done',
      detail: `保留 ${r.keptCount} 条`,
    })
  } else if (r.foundCount !== undefined) {
    list.push({ key: 'rerank', label: '重排', state: 'active' })
  } else {
    list.push({ key: 'rerank', label: '重排', state: 'idle' })
  }

  // 3. 生成
  const generating = r.stage === 'retrieved'
  list.push({
    key: 'generate',
    label: '生成',
    state: generating ? 'active' : r.stage === 'idle' ? 'idle' : 'done',
  })

  return list
})

const isDegraded = computed(() => props.retrieval.stage === 'degraded')

const REASON_TEXT: Record<string, string> = {
  empty: '知识库里没有检索到任何相关内容',
  below_threshold: '检索到的内容相似度太低，不足以支撑可靠回答',
}
</script>

<template>
  <div v-if="retrieval.stage !== 'idle'" class="retrieval" :class="{ 'retrieval--degraded': isDegraded }">
    <ol class="retrieval__steps">
      <li
        v-for="s in steps"
        :key="s.key"
        class="retrieval__step"
        :class="`retrieval__step--${s.state}`"
      >
        <span class="retrieval__dot" />
        <span class="retrieval__label">{{ s.label }}</span>
        <span v-if="s.detail" class="retrieval__detail">{{ s.detail }}</span>
        <span v-if="s.state === 'active'" class="retrieval__spinner" />
      </li>
    </ol>

    <div v-if="isDegraded" class="retrieval__degraded">
      <span class="retrieval__degraded-icon">!</span>
      <span>{{ REASON_TEXT[retrieval.reason ?? ''] ?? retrieval.reason }}</span>
    </div>
  </div>
</template>

<style scoped>
.retrieval {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
  font-size: 12px;
  background: #f9fafb;
  border: 1px solid #f3f4f6;
  border-radius: 6px;
}

.retrieval--degraded {
  background: #fffbeb;
  border-color: #fde68a;
}

.retrieval__steps {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.retrieval__step {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #9ca3af;
}

.retrieval__step--done {
  color: #059669;
}

.retrieval__step--active {
  color: #2563eb;
}

.retrieval__step--error {
  color: #dc2626;
}

.retrieval__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.retrieval__label {
  font-weight: 500;
}

.retrieval__detail {
  color: #6b7280;
  font-weight: 400;
}

.retrieval__spinner {
  width: 10px;
  height: 10px;
  border: 2px solid #bfdbfe;
  border-top-color: #2563eb;
  border-radius: 50%;
  animation: retrieval-spin 0.7s linear infinite;
}

.retrieval__degraded {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #b45309;
  font-weight: 500;
}

.retrieval__degraded-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  font-size: 10px;
  font-weight: 700;
  color: #fff;
  background: #f59e0b;
  border-radius: 50%;
}

@keyframes retrieval-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
