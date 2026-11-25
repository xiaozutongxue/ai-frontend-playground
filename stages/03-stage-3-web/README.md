# 阶段 3 前端 · RAG 引用溯源 UI

> 目录：`stages/03-stage-3-web`
> 端口：**5181**（阶段 1 是 5180，阶段 2 是 5180 的 5182，见各目录 README）
> 后端：`stages/03-stage-3-server`（8789）

---

## 一、这个前端在解决什么问题

阶段 2 的回答是「模型说的」。阶段 3 要回答的是「**凭什么这么说**」。

所以这个前端的所有设计都围绕一件事：**把 RAG 的中间过程对用户可见**。

| 用户困惑 | 界面上的答案 |
|---|---|
| 「怎么还没出结果？」 | `RetrievalStatus`：检索中 → 找到 8 条 → 重排保留 3 条 → 生成中 |
| 「这答案靠谱吗？」 | 来源面板显示每条的**相似度分数**（红/黄/绿三档） |
| 「它到底引用了哪句话？」 | 点角标 → 来源面板滚动到该条 → 展开原文 → 相关句子黄底高亮 |
| 「它是不是编的？」 | 模型引用了不存在的编号 → 明确提示「已忽略」，不渲染成死链接 |
| 「资料里根本没有啊？」 | 诚实降级：琥珀色提示「知识库里没有检索到相关内容」 |

---

## 二、文件结构

```
src/
├── main.ts                          入口
├── App.vue                          布局：左消息列表 + 右来源面板，角标↔面板联动
├── styles.css                       全局样式
├── types.ts                         协议模型（RagEvent）+ 展示模型（RagMessage）
├── api/
│   └── useRagChat.ts                ★ 手写 SSE 消费（阶段 1 的能力复用）
├── plugins/
│   └── markdownCitation.ts          ★ 手写 markdown-it 插件：把 [n] 变成角标
└── components/
    ├── MessageBubble.vue            消息气泡（渲染顺序 + 事件委托）
    ├── SourcePanel.vue              右侧来源面板（相似度 + 原文高亮）
    ├── RetrievalStatus.vue          检索状态机可视化
    └── CitationBadge.vue            独立角标组件（正文外的场景用）
```

---

## 三、★ 三个关键实现

### 1. `plugins/markdownCitation.ts` —— 手写 markdown-it 插件

**要解决什么**：模型输出的正文里有 `[1]` `[2]`，要变成可点击的角标。

**核心机制**（markdown-it 插件三选一）：

| 做法 | 说明 | 风险 |
|---|---|---|
| 改 inline token 的 content 塞 HTML | 最直接 | ⚠️ 要自己转义 → XSS |
| **用 `renderer.rules` 覆盖渲染** | ★ 本项目采用 | 安全 |
| 插入 `html_inline` token | 中等 | 依赖 html:true |

**本项目的做法**：
1. `md.core.ruler.push('citation_inline', ...)` —— 扫描 inline token，把 text token 按 `[n]` 拆成「文字 token + 角标 token」；
2. 角标 token 的 `type = 'cite_citation'`，`meta.citationId = n`；
3. `md.renderer.rules['cite_citation']` 负责渲染：
   - **在白名单** → `<sup class="cite" data-cite="1">[1]</sup>`
   - **不在白名单** → 原样输出文字 `[99]`（★ 模型编的号不给死链接）

**白名单从哪来**：`sources` 数组里真实存在的 `index`。后端过滤一遍，前端再守一道（双保险）——因为前端「点角标 → 高亮来源」找不到对应 source 就是死引用。

**`html: false` 不能忘**：模型输出里任何 `<script>` 都当纯文本。

**为什么每条消息一个 markdown-it 实例**：
「一个实例 = 一个确定的渲染上下文」，避免消息之间互相污染。本项目进一步按**白名单 key 缓存实例**（`Map<string, MarkdownIt>`），同白名单复用 —— 因为 render 是纯函数，复用完全安全。

### 2. 角标点击 = 事件委托

markdown-it 的输出是 `innerHTML` 字符串，里面的 `<sup>` 不是 Vue 组件，绑不了 `@click`。

```
容器 @click → event.target.closest('[data-cite]') → emit('cite-click', id)
```

**为什么不塞 Vue 组件进去**：需要 vue-markdown 那一套（编译 + 运行时），复杂度与收益不成比例。

**面试价值**：「动态内容里的事件绑定怎么做？」→ 事件委托，`target.closest()`，优点是内容更新后不用重新绑定。

### 3. `api/useRagChat.ts` —— 手写 SSE（为什么又手写）

阶段 1 手写 → 阶段 2 用 SDK → 阶段 3 又手写。**不是倒退**：

阶段 3 的协议是**自定义的**（要传 sources + retrieval status），AI SDK 的 UI Message Stream 没有「自定义 data 载荷」的通用位置。

**四个坑又踩了一遍**（这次是知道为什么才踩）：

| 坑 | 现象 | 正解 |
|---|---|---|
| 半包 | `JSON.parse` 报 unexpected end | 攒够 `data: xxx\n\n` 再解 |
| 解码 | 中文乱码 `�` | `decoder.decode(value, { stream: true })` |
| 分包 | 切错边界 | 按 `\n\n` 切，**不是**按 `\n` |
| 中断 | 中断被当成错误 | `signal` 传给 fetch；`AbortError` 不算错误 |

**`applyEvent(msg, ev)` 抽成纯函数**：可以脱离网络单测 —— 面试时「你怎么测流式解析」的标准答法。

---

## 四、渲染顺序（助手消息）

```
1. RetrievalStatus    ← 检索过程（检索中/找到N条/重排M条/生成中）
2. 降级提示           ← 琥珀色「资料里没有」
3. 正文（带角标）     ← markdown-it + 引用插件
4. 伪造引用提示       ← 「模型引用了不存在的来源编号：[99]（已忽略）」
5. 错误
6. usage             ← token 用量
```

**为什么检索状态在最上面**：它是**时间上最先发生**的事，也是用户等待时唯一需要的信息。

---

## 五、跑起来

```bash
# 1. 后端
cd stages/03-stage-3-server
copy .env.example .env      # Windows；填 LLM_API_KEY
node src/index.js            # → http://localhost:8789

# 2. 前端
cd stages/03-stage-3-web
pnpm install
pnpm dev                     # → http://localhost:5181
```

**前端通过 vite proxy 把 `/api` 转发到 8789**，不需要配 CORS（后端也开了 cors，双保险）。

### 没有 key 也能跑

不填 key 时后端会：
- 用 **mock embedding**（确定性哈希伪向量，dim=64）→ 检索链路完全可跑，但**没有语义能力**；
- 调真实模型时报 401 → 前端显示错误横幅。

所以：**要看「引用角标 + 来源面板」的完整效果，需要一个真实 key + 一个真实 embedding 模型**（见后端 `.env.example` 的 `EMBEDDING_*` 四项）。

---

## 六、自测题（10 道）

1. 为什么阶段 3 不用 AI SDK 的 `useChat`？手写 SSE 的四个坑是什么？
2. markdown-it 插件的三种做法分别有什么风险？为什么选 `renderer.rules`？
3. 为什么 `html: false` 不能忘？
4. 「模型引用了 [99]，但只有 3 个来源」—— 前端怎么表现？为什么要双保险？
5. 为什么每条消息一个 markdown-it 实例？能不能全局共用一个？
6. 角标点击怎么做？为什么不用 Vue 组件？
7. `RetrievalStatus` 为什么放在正文**上面**？
8. 点击角标后来源面板要滚动到对应条目，为什么必须 `await nextTick()`？
9. 相似度分数为什么要分红/黄/绿三档显示？
10. 检索耗时 2 秒，界面只有 spinner 够吗？`RetrievalStatus` 多给了什么信息？

---

## 七、常见问题

**Q：正文里的角标点了没反应？**
A：检查 `MessageBubble` 的容器有没有绑 `@click`，以及 `data-cite` 属性在不在。

**Q：角标全是文字 `[1]` 不是蓝框？**
A：白名单是空的 —— `sources` 没到。注意 sources 是在正文**之后**才到的（SSE 顺序），所以首帧一定没有角标样式，这是正常的。

**Q：`vue-tsc` 报 TS1361「cannot be used as a value」？**
A：`markdown-it` 是 `export = MarkdownIt`（CommonJS 风格），类型和构造函数同名 —— 必须用**值导入**（`import MarkdownIt from 'markdown-it'`），不能用 `import type`。Token 同理。
