<script setup lang="ts">
import { computed } from 'vue'
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js'
import 'highlight.js/styles/github-dark.css'
import ToolCallCard from './ToolCallCard.vue'
import type { UiMessage } from '../types'

/**
 * ============================================================
 * 消息气泡 —— 阶段 2 版
 * ============================================================
 *
 * 对比阶段 1（stages/01-stage-1-web/src/components/MessageBubble.vue）：
 *   阶段 1：思考链 + 正文
 *   阶段 2：思考链 + **Agent 进度条** + **工具卡片** + 正文
 *
 * 渲染顺序是有讲究的：
 *   思考 -> 进度 -> 工具卡片 -> 正文
 * 因为这是真实发生的顺序：模型先想、再调工具、拿到结果后才说话。
 * 用户的直觉是「先看到工具跑完，再看到答案」，反过来会让人困惑。
 */

const props = defineProps<{ msg: UiMessage }>()

const md: MarkdownIt = new MarkdownIt({
  highlight(code: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(code, { language: lang, ignoreIllegals: true }).value}</code></pre>`
      } catch {
        /* fallthrough */
      }
    }
    return `<pre class="hljs"><code>${md.utils.escapeHtml(code)}</code></pre>`
  },
  breaks: true,
  linkify: true,
})

const html = computed(() => md.render(props.msg.content || ''))

const hasReasoning = computed(() => !!props.msg.reasoning)
const toolCalls = computed(() => props.msg.toolCalls ?? [])
const hasToolCalls = computed(() => toolCalls.value.length > 0)

/**
 * Agent 进度文案。
 *
 * 多步 = 模型不止调用了一次模型。典型场景：
 *   step 1: 模型决定查天气 -> 调 get_weather
 *   step 2: 模型拿到天气 -> 发现还要查订单 -> 调 query_sql
 *   step 3: 模型汇总 -> 输出最终答案
 *
 * 如果不告诉用户「这是一次多步推理」，他会觉得「为什么这么慢」。
 */
const stepHint = computed(() => {
  const n = props.msg.stepCount ?? 0
  if (n <= 1) return ''
  return `Agent 执行了 ${n} 步（模型被调用了 ${n} 次）`
})
</script>

<template>
  <div class="row" :class="props.msg.role">
    <div class="bubble">
      <!-- 思考链：独立区域，默认折叠 -->
      <details v-if="hasReasoning" class="reasoning">
        <summary>思考过程</summary>
        <div class="reasoning-body">{{ props.msg.reasoning }}</div>
      </details>

      <!-- Agent 多步进度 -->
      <div v-if="stepHint" class="step-hint">
        <span class="step-dot" />
        {{ stepHint }}
      </div>

      <!-- 工具调用卡片：调用中 -> 结果 / 失败 -->
      <div v-if="hasToolCalls" class="tool-list">
        <ToolCallCard
          v-for="(tc, i) in toolCalls"
          :key="tc.toolCallId"
          :tool-call="tc"
          :index="i + 1"
        />
      </div>

      <!-- 正文 -->
      <div v-if="props.msg.content" class="content" v-html="html" />
      <div v-else-if="props.msg.status === 'streaming'" class="cursor">▍</div>

      <div v-if="props.msg.status === 'error'" class="error">⚠ {{ props.msg.error }}</div>

      <div v-if="props.msg.usage?.totalTokens" class="usage">
        tokens: {{ props.msg.usage.totalTokens }}
        <span v-if="props.msg.usage.promptTokens">
          (in {{ props.msg.usage.promptTokens }} / out {{ props.msg.usage.completionTokens }})
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  margin: 10px 0;
}
.row.user {
  justify-content: flex-end;
}
.row.assistant {
  justify-content: flex-start;
}
.bubble {
  max-width: 76%;
  padding: 10px 14px;
  border-radius: 12px;
  background: #f5f6f8;
}
.row.user .bubble {
  background: #dbeafe;
}
.row.assistant .bubble {
  background: #fff;
  border: 1px solid #e8eaed;
}

.content :deep(pre) {
  overflow-x: auto;
  padding: 10px;
  border-radius: 8px;
  font-size: 13px;
}
.content :deep(code) {
  font-family: 'JetBrains Mono', Consolas, monospace;
}
.cursor {
  color: #888;
  animation: blink 1s steps(2) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}
.error {
  margin-top: 6px;
  color: #b91c1c;
  font-size: 13px;
}
.usage {
  margin-top: 6px;
  color: #9aa0a6;
  font-size: 11px;
  text-align: right;
}

.reasoning {
  margin-bottom: 8px;
  font-size: 13px;
  color: #6b7280;
}
.reasoning summary {
  cursor: pointer;
  user-select: none;
}
.reasoning-body {
  margin-top: 6px;
  padding: 8px;
  background: #f8f9fb;
  border-left: 3px solid #d1d5db;
  white-space: pre-wrap;
}

/* 多步进度提示 */
.step-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
  font-size: 12px;
  color: #57606a;
  background: #f6f8fa;
  border-radius: 6px;
  padding: 5px 9px;
}
.step-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #0969da;
  flex: none;
}

/* 工具卡片容器 */
.tool-list {
  margin-bottom: 8px;
}
</style>
