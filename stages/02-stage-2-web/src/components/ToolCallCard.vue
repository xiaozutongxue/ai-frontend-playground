<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ToolCallView } from '../types'

/**
 * ============================================================
 * 工具调用卡片 —— 阶段 2 的核心 UI
 * ============================================================
 *
 * 【一个工具卡片要表达什么】
 * 用户看到「AI 查了一下北京天气」，必须能回答四个问题：
 *   1. 它调用了什么？        -> 工具名 + 一句话描述
 *   2. 它传了什么参数？      -> input
 *   3. 结果是什么？          -> output
 *   4. 花了多久 / 成功了吗？ -> 耗时 + 状态徽标
 *
 * 【四种状态的设计】
 *   input-streaming  参数还在流式接收中 -> 转圈 + 「正在接收参数」
 *   input-available  参数齐了，工具在跑 -> 转圈 + 「执行中」
 *   output-available 成功            -> 绿色勾 + 结果
 *   output-error    失败            -> 红色叉 + 错误信息
 *
 * ★ 注意：服务端执行工具时，前端拿不到「实时进度」，
 *   只能看到状态跳变。所以「执行中」这个状态必须给足视觉反馈，
 *   否则用户会以为卡死了。
 */

const props = defineProps<{
  toolCall: ToolCallView
  /** 这是本轮的第几个工具（从 1 开始） */
  index?: number
}>()

/** 展开/折叠详情 */
const expanded = ref(false)

/** 工具名的中文描述 —— 真实的项目里这个映射应该由后端 /api/tools 提供 */
const TOOL_LABELS: Record<string, { title: string; desc: string }> = {
  get_weather: { title: '查询天气', desc: '获取指定城市、指定日期的天气状况' },
  query_sql: { title: '查询订单', desc: '以只读 SQL 查询 orders 表' },
  calculate: { title: '计算表达式', desc: '安全地计算一个算术表达式' },
}

const label = computed(() => {
  const hit = TOOL_LABELS[props.toolCall.toolName]
  return hit ?? { title: props.toolCall.toolName, desc: '自定义工具' }
})

/** 当前状态的展示信息 */
const statusView = computed(() => {
  switch (props.toolCall.status) {
    case 'input-streaming':
      return { text: '接收参数中', tone: 'running' as const, icon: '◌' }
    case 'input-available':
      return { text: '执行中', tone: 'running' as const, icon: '◌' }
    case 'output-available':
      return { text: '完成', tone: 'success' as const, icon: '✓' }
    case 'output-error':
      return { text: '失败', tone: 'error' as const, icon: '✕' }
    default:
      return { text: '未知', tone: 'running' as const, icon: '◌' }
  }
})

/** 耗时（毫秒） */
const duration = computed(() => {
  const { startedAt, finishedAt } = props.toolCall
  if (!startedAt) return null
  const end = finishedAt ?? Date.now()
  return Math.max(0, end - startedAt)
})

/** 把任意值格式化成可读文本 */
function formatValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** 参数的 key-value 列表（方便一行一个展示） */
const inputEntries = computed(() => {
  const input = props.toolCall.input
  if (!input || typeof input !== 'object') return []
  return Object.entries(input as Record<string, unknown>).map(([key, value]) => ({
    key,
    value: typeof value === 'string' ? value : formatValue(value),
  }))
})

/** 工具是否失败 */
const hasError = computed(() => props.toolCall.status === 'output-error')

/**
 * 失败时的降级提示 —— 这是产品思维，不是技术思维。
 *
 * 工具失败有两种：
 *   a) 业务失败（比如城市不存在）—— 工具正常执行了，但返回 { error: '...' }
 *   b) 程序异常（throw）        —— SDK 捕获，state 变成 output-error
 *
 * 两种都要给用户一句「人话」，而不是把堆栈甩到界面上。
 */
const errorHint = computed(() => {
  if (!hasError.value) return ''
  const raw = props.toolCall.errorText ?? ''
  // 业务失败：工具自己返回的 error 对象
  const businessError = (props.toolCall.output as { error?: string } | undefined)?.error
  if (businessError) return businessError
  if (raw.includes('fetch failed') || raw.includes('network')) {
    return '网络请求失败，请检查后端服务是否已启动。'
  }
  return raw || '工具执行失败。'
})
</script>

<template>
  <div class="tool-card" :class="[`tone-${statusView.tone}`, { failed: hasError }]">
    <!-- 头部：序号 + 工具名 + 状态 -->
    <div class="tool-head" @click="expanded = !expanded">
      <span class="badge" :class="`tone-${statusView.tone}`">
        <span v-if="statusView.tone === 'running'" class="spinner" />
        <span v-else>{{ statusView.icon }}</span>
      </span>

      <div class="head-text">
        <div class="title">
          <span v-if="index" class="idx">#{{ index }}</span>
          {{ label.title }}
          <code class="tool-name">{{ toolCall.toolName }}</code>
        </div>
        <div class="desc">{{ label.desc }}</div>
      </div>

      <div class="head-meta">
        <span class="status-text">{{ statusView.text }}</span>
        <span v-if="duration !== null" class="duration">{{ duration }}ms</span>
        <span class="chevron">{{ expanded ? '▾' : '▸' }}</span>
      </div>
    </div>

    <!-- 失败提示：永远给一句人话 -->
    <div v-if="hasError" class="error-box">
      <span class="error-icon">⚠</span>
      <div>
        <div class="error-title">工具执行失败</div>
        <div class="error-text">{{ errorHint }}</div>
      </div>
    </div>

    <!-- 详情：参数 + 结果 -->
    <div v-if="expanded" class="tool-body">
      <div class="block">
        <div class="block-title">入参</div>
        <div v-if="inputEntries.length" class="kv">
          <div v-for="entry in inputEntries" :key="entry.key" class="kv-row">
            <span class="k">{{ entry.key }}</span>
            <span class="v">{{ entry.value }}</span>
          </div>
        </div>
        <pre v-else class="raw">{{ formatValue(toolCall.input) || '(空)' }}</pre>
      </div>

      <div v-if="toolCall.status === 'output-available'" class="block">
        <div class="block-title">结果</div>
        <pre class="raw">{{ formatValue(toolCall.output) }}</pre>
      </div>

      <div v-else-if="toolCall.status === 'output-error'" class="block">
        <div class="block-title">原始错误</div>
        <pre class="raw error-raw">{{ toolCall.errorText || '(无)' }}</pre>
      </div>

      <div v-else class="block">
        <div class="block-title">结果</div>
        <div class="pending">等待工具返回…</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-card {
  border: 1px solid #e3e6ea;
  border-radius: 10px;
  margin: 8px 0;
  overflow: hidden;
  background: #fff;
  font-size: 13px;
}

.tool-card.tone-success {
  border-left: 3px solid #2ea043;
}
.tool-card.tone-error {
  border-left: 3px solid #d1242f;
  background: #fffbfb;
}
.tool-card.tone-running {
  border-left: 3px solid #0969da;
}

.tool-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  cursor: pointer;
  user-select: none;
}
.tool-head:hover {
  background: #f6f8fa;
}

.badge {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  flex: none;
  color: #fff;
}
.badge.tone-success {
  background: #2ea043;
}
.badge.tone-error {
  background: #d1242f;
}
.badge.tone-running {
  background: #0969da;
}

.spinner {
  width: 10px;
  height: 10px;
  border: 2px solid rgba(255, 255, 255, 0.4);
  border-top-color: #fff;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.head-text {
  flex: 1;
  min-width: 0;
}
.title {
  font-weight: 600;
  color: #1f2328;
  display: flex;
  align-items: center;
  gap: 6px;
}
.idx {
  color: #8b949e;
  font-weight: 400;
  font-size: 12px;
}
.tool-name {
  font-size: 11px;
  background: #eef1f4;
  color: #57606a;
  padding: 1px 6px;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.desc {
  color: #8b949e;
  font-size: 12px;
  margin-top: 2px;
}

.head-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #8b949e;
  font-size: 12px;
  flex: none;
}
.status-text {
  color: #57606a;
}
.duration {
  font-variant-numeric: tabular-nums;
}

.error-box {
  display: flex;
  gap: 8px;
  margin: 0 12px 10px;
  padding: 8px 10px;
  background: #ffebe9;
  border-radius: 6px;
  color: #82071e;
  font-size: 12px;
}
.error-icon {
  flex: none;
}
.error-title {
  font-weight: 600;
  margin-bottom: 2px;
}
.error-text {
  word-break: break-word;
}

.tool-body {
  border-top: 1px solid #eaeef2;
  padding: 10px 12px;
  background: #fbfcfd;
}
.block + .block {
  margin-top: 10px;
}
.block-title {
  font-size: 11px;
  color: #8b949e;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 6px;
}
.kv-row {
  display: flex;
  gap: 8px;
  font-size: 12px;
  padding: 2px 0;
}
.k {
  color: #57606a;
  flex: none;
  min-width: 60px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.v {
  color: #1f2328;
  word-break: break-all;
}
.raw {
  margin: 0;
  padding: 8px 10px;
  background: #f6f8fa;
  border-radius: 6px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 260px;
  overflow: auto;
}
.error-raw {
  background: #ffebe9;
  color: #82071e;
}
.pending {
  color: #8b949e;
  font-size: 12px;
  font-style: italic;
}
</style>
