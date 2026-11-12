<script setup lang="ts">
import { ref, nextTick, onMounted } from "vue";
import { streamChat } from "./api/stream";
import type { UiMessage } from "./types";
import { nextId } from "./types";
import MessageBubble from "./components/MessageBubble.vue";

const messages = ref<UiMessage[]>([]);
const input = ref("");
const streaming = ref(false);
const scrollBox = ref<HTMLElement | null>(null);
const inputBox = ref<HTMLTextAreaElement | null>(null);
const errorBanner = ref("");

/** 当前流的 AbortController，用于「停止生成」 */
let controller: AbortController | null = null;

/**
 * 【坑点：自动滚动】
 * 只在用户本来就在底部时才跟随滚动。
 * 如果用户往上翻看历史消息，绝不能把他强行拽回底部。
 */
function maybeScroll() {
  const el = scrollBox.value;
  if (!el) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  if (nearBottom) {
    el.scrollTop = el.scrollHeight;
  }
}

/**
 * 【坑点：渲染性能】
 * 每来一个 token 都整体重建数组 → Vue 需要 diff 整个列表，很慢。
 * 正确做法：保持数组引用不变，只修改对象内部属性（Vue3 深层响应式）。
 */
function appendTo(id: string, field: "content" | "reasoning", text: string) {
  const m = messages.value.find((x) => x.id === id);
  if (!m) return;
  m[field] = (m[field] ?? "") + text;
}


async function send() {
  const text = input.value.trim();
  if (!text || streaming.value) return;

  errorBanner.value = "";
  input.value = "";

  // 历史消息（发给后端的只保留 role + content）
  const history = messages.value
    .filter((m) => m.status !== "error" && m.content)
    .map((m) => ({ role: m.role, content: m.content }));

  messages.value.push({ id: nextId(), role: "user", content: text });
  const assistantId = nextId();
  messages.value.push({
    id: assistantId,
    role: "assistant",
    content: "",
    reasoning: "",
    status: "streaming",
  });

  streaming.value = true;
  controller = new AbortController();

  await nextTick();
  maybeScroll();

  await streamChat(
    {
      messages: [...history, { role: "user", content: text }],
      signal: controller.signal,
    },
    {
      onDelta: (t) => {
        appendTo(assistantId, "content", t);
        maybeScroll();
      },
      onReasoning: (t) => {
        appendTo(assistantId, "reasoning", t);
      },
      onUsage: (usage) => {
        const m = messages.value.find((x) => x.id === assistantId);
        if (m) m.usage = usage;
      },
      onError: (msg) => {
        errorBanner.value = msg;
        const m = messages.value.find((x) => x.id === assistantId);
        if (m) {
          m.status = "error";
          m.error = msg;
        }
      },
      onDone: () => {
        const m = messages.value.find((x) => x.id === assistantId);
        if (m && m.status === "streaming") m.status = "done";
        streaming.value = false;
        controller = null;
        maybeScroll();
      },
    }
  );
}

function stop() {
  controller?.abort();
  controller = null;
  streaming.value = false;
  const last = messages.value[messages.value.length - 1];
  if (last?.status === "streaming") last.status = "done";
}

/** 键盘上下键切换历史输入（ChatGPT 那种体验） */
const history = ref<string[]>([]);
let histIdx = -1;
function onKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    if (input.value.trim()) history.value.unshift(input.value.trim());
    histIdx = -1;
    send();
    return;
  }
  if (e.key === "ArrowUp") {
    if (histIdx < history.value.length - 1) {
      histIdx++;
      input.value = history.value[histIdx];
      e.preventDefault();
    }
  } else if (e.key === "ArrowDown") {
    if (histIdx > 0) {
      histIdx--;
      input.value = history.value[histIdx];
    } else if (histIdx === 0) {
      histIdx = -1;
      input.value = "";
    }
    e.preventDefault();
  }
}

function autoGrow(e: Event) {
  const ta = e.target as HTMLTextAreaElement;
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
}

onMounted(() => inputBox.value?.focus());
</script>

<template>
  <h1>AI 对话 · 阶段 1：手写 SSE 流式</h1>
  <div class="sub">
    后端 Node + SSE ／ 前端 Vue 3 + ReadableStream ／ 模型走 OpenAI 兼容协议（DeepSeek /
    通义 / Kimi / Ollama 都行）
  </div>

  <div v-if="errorBanner" class="banner">⚠ {{ errorBanner }}</div>

  <div ref="scrollBox" class="list">
    <MessageBubble v-for="m in messages" :key="m.id" :msg="m" />
    <div v-if="!messages.length" class="empty">
      试试问：<br />
      「用 Vue 写一个防抖 hook，并解释原理」<br />
      「写一段 Python 快排，带注释」
    </div>
  </div>

  <div class="composer">
    <textarea
      ref="inputBox"
      v-model="input"
      :placeholder="streaming ? '生成中…' : '输入消息，Enter 发送，Shift+Enter 换行'"
      :disabled="streaming"
      rows="1"
      @input="autoGrow"
      @keydown="onKeydown"
    />
    <button v-if="streaming" class="btn stop" @click="stop">停止</button>
    <button v-else class="btn" :disabled="!input.trim()" @click="send">发送</button>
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
  padding: 12px 16px;
  background: rgba(250, 251, 252, 0.94);
  backdrop-filter: blur(6px);
  border-top: 1px solid #eceef1;
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
textarea {
  flex: 1;
  resize: none;
  padding: 10px 12px;
  border: 1px solid #d7dae0;
  border-radius: 10px;
  font: inherit;
  font-size: 14px;
  line-height: 1.6;
  max-height: 200px;
}
textarea:focus {
  outline: none;
  border-color: #4f7cff;
}
.btn {
  padding: 9px 18px;
  border: none;
  border-radius: 10px;
  background: #2563eb;
  color: #fff;
  cursor: pointer;
  font-size: 14px;
}
.btn:disabled {
  background: #c7cbd1;
  cursor: not-allowed;
}
.btn.stop {
  background: #dc2626;
}
</style>
