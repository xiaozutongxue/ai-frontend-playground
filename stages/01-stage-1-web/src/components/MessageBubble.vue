<script setup lang="ts">
import { computed } from 'vue'
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js'
import 'highlight.js/styles/github-dark.css'
import type { UiMessage } from '../types'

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
</script>

<template>
  <div class="row" :class="props.msg.role">
    <div class="bubble">
    <!-- 思考链：独立区域，默认折叠 -->
      <details v-if="hasReasoning" class="reasoning">
        <summary>思考过程</summary>
        <div class="reasoning-body">{{ props.msg.reasoning }}</div>
      </details>

      <!-- 正文 -->
      <div v-if="props.msg.content" class="content" v-html="html" />
      <div v-else-if="props.msg.status === 'streaming'" class="cursor">▍</div>

      <div v-if="props.msg.status === 'error'" class="error">⚠ {{ props.msg.error }}</div>

      <div v-if="props.msg.usage?.total_tokens" class="usage">
        tokens: {{ props.msg.usage.total_tokens }}
        <span v-if="props.msg.usage.prompt_tokens">(in {{ props.msg.usage.prompt_tokens }} / out {{ props.msg.usage.completion_tokens }})</span>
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
</style>
