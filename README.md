# AI 前端学习项目

一个**刻意手写、再切换到 SDK** 的 AI 应用学习工程。

核心方法论：**先手搓一次建立工程判断力，再全程用库提产能，最后靠判断力赢。**
所以每个阶段都是「手写版」和「SDK 版」并存，可随时对照。

---

## 学习计划（先看这里）

| 文档 | 内容 |
|------|------|
| **[docs/学习总计划.md](docs/学习总计划.md)** | 阶段 1 → 阶段 6 总路线图、每个阶段的手写/SDK/自检/面试题四件套、26 周执行表 |
| **[docs/阶段1-2复习讲义.md](docs/阶段1-2复习讲义.md)** | ★ 阶段 1+2 完整复习讲义：概念详解 + 术语表 + 知识地图 + 坑位速查表 + 自检清单 |
| **[docs/阶段2-学习计划.md](docs/阶段2-学习计划.md)** | 阶段 2 详细计划：8 个认知要点 + 手写作业 + 坑清单 + 10 道面试题 + 12 天执行表 |
| **[docs/阶段2-面试题答案.md](docs/阶段2-面试题答案.md)** | 阶段 2 10 道面试题的纯答案版（每题含代码证据行号） |
| **[docs/阶段3-学习计划.md](docs/阶段3-学习计划.md)** | 阶段 3 施工图：手写 chunker/余弦/BM25 + 引用溯源 + 来源侧边栏 + 评估调参（26 天执行表） |
| **[docs/阶段3-讲解讲义.md](docs/阶段3-讲解讲义.md)** | ★ 阶段 3 完整讲解讲义（结合代码逐段讲 + 术语表 + 面试怎么讲） |
| **[docs/session-8e385f35-合并记录.md](docs/session-8e385f35-合并记录.md)** | ★ 起源会话完整记录：22 轮对话全文 + 身份定位 + 职业判断 + 代码比对结论 |
| **[docs/github-连接说明.md](docs/github-连接说明.md)** | ★ GitHub 连接配置：SSH over 443 + BOM 坑 + known_hosts 修复 + 换机器步骤 |

---

## 目录结构

```
ai-frontend-playground/
├── pnpm-workspace.yaml
├── package.json                      # 根 scripts，统一启动各阶段
├── docs/
│   ├── 学习总计划.md                  # ★ 阶段 1 → 阶段 6 总路线图 + 26 周执行表
│   ├── 阶段1-2复习讲义.md            # ★ 阶段 1+2 完整复习讲义（概念详解 + 坑位速查）
│   ├── 阶段2-学习计划.md              # 阶段 2 详细计划
│   ├── 阶段2-面试题答案.md            # 阶段 2 10 道面试题答案（带代码行号）
│   ├── 阶段3-学习计划.md              # ★ 阶段 3 施工图（RAG + 引用溯源）
│   ├── 阶段3-讲解讲义.md              # ★ 阶段 3 完整讲解讲义（结合代码逐段讲）
│   ├── github-连接说明.md             # ★ GitHub 连接配置（SSH over 443 + 踩坑解法）
│   └── session-8e385f35-合并记录.md   # ★ 起源会话完整记录（22 轮对话 + 身份定位 + 比对结论）
├── stages/
│   ├── 01-stage-1-server/            # 阶段 1 后端：手写 SSE（PORT 8787）
│   │   ├── .env.example
│   │   └── src/
│   │       ├── index.js              # Express 入口
│   │       ├── chat.js               # ★ 手写 SSE 流式接口
│   │       ├── llm.js                # OpenAI 兼容协议封装
│   │       └── selftest.js           # ★ 流式解析自检（不需要 key）
│   │
│   ├── 01-stage-1-web/               # 阶段 1 前端：手写流式消费（PORT 5180）
│   │   └── src/
│   │       ├── api/stream.ts         # ★ 手写流式消费（教学核心）
│   │       ├── components/MessageBubble.vue
│   │       ├── App.vue
│   │       └── types.ts
│   │
│   ├── 02-stage-2-server/            # 阶段 2 后端：AI SDK v7 + 工具调用（PORT 8788）
│   │   ├── .env.example
│   │   └── src/
│   │       ├── index.js
│   │       ├── chat.js               # ★ streamText + 标准 UI Message Stream
│   │       ├── tools.js              # ★ 三个工具 + 安全防护
│   │       ├── llm.js
│   │       └── selftest.js           # ★ 工具调用 / Agent 循环自检
│   │
│   ├── 02-stage-2-web/               # 阶段 2 前端：useChat + 工具卡片（PORT 5174）
│   │   └── src/
│   │       ├── api/useChat.ts        # ★ useChat 封装 + 协议模型→展示模型映射
│   │       ├── components/
│   │       │   ├── ToolCallCard.vue  # ★ 工具调用卡片（4 种状态）
│   │       │   └── MessageBubble.vue
│   │       ├── App.vue
│   │       └── types.ts
│   │
│   ├── 03-stage-3-server/            # ★ 阶段 3 后端：RAG + 引用溯源（PORT 8789）
│   │   ├── .env.example
│   │   ├── docs/
│   │   │   ├── RAG-决策笔记.md        # ★ 选型决策 + 换 pgvector 的三个触发条件
│   │   │   └── RAG-调参对比.md        # ★ 调参对比表 + 三条结论
│   │   ├── knowledge/                # 知识库（orders.md 结构化 / policy.md 自然语言）
│   │   ├── eval/                     # ★ 评估：qa.json 20 条 + run-eval.js 三指标
│   │   └── src/
│   │       ├── index.js
│   │       ├── chat.js               # ★ 自定义 SSE：检索 → 生成 → 引用映射
│   │       ├── rag/
│   │       │   ├── chunker.js        # ★ 手写递归切分
│   │       │   ├── similarity.js     # ★ 手写余弦 + 归一化
│   │       │   ├── bm25.js           # ★ 手写 BM25
│   │       │   ├── retriever.js      # ★ 混合检索（向量 0.7 + BM25 0.3）
│   │       │   ├── rerank.js         # 轻量重排
│   │       │   ├── embeddings.js     # Mock / OpenAI 兼容 / 缓存
│   │       │   ├── answer.js         # ★ 引用注入 + 白名单 + 诚实降级
│   │       │   └── knowledge.js
│   │       └── selftest.js           # ★ 130 条断言（不需要 key）
│   │
│   └── 03-stage-3-web/               # ★ 阶段 3 前端：引用角标 + 来源侧边栏（PORT 5181）
│       └── src/
│           ├── api/useRagChat.ts     # ★ 手写 SSE 消费（自定义协议）
│           ├── plugins/
│           │   └── markdownCitation.ts  # ★ 手写 markdown-it 插件：[n] → 可点角标
│           ├── components/
│           │   ├── MessageBubble.vue # 事件委托处理角标点击
│           │   ├── SourcePanel.vue   # ★ 来源侧边栏 + 相似度 + 原文高亮
│           │   ├── RetrievalStatus.vue # ★ 检索状态机可视化
│           │   └── CitationBadge.vue
│           ├── App.vue
│           └── types.ts
```

---

## 各阶段一览

| | 阶段 1 | 阶段 2 | 阶段 3 |
|---|--------|--------|--------|
| 主题 | 手写 SSE 流式 | 工具调用 + Agent 循环 | RAG + 引用溯源 |
| 前端 | 手写流式消费 | `@ai-sdk/vue` 的 `useChat` | 手写 SSE + 手写 markdown-it 插件 |
| 后端 | 自定义 SSE 协议 | AI SDK v7 标准 UI Message Stream | 自定义 SSE 协议（带 sources） |
| 核心产物 | 半包处理 / 中断 / 增量渲染 | 工具卡片 / Agent 进度 / 失败降级 | 引用角标 / 来源侧边栏 / 诚实降级 / 评估集 |
| 后端端口 | 8787 | 8788 | 8789 |
| 前端端口 | 5180 | 5174 | 5181 |
| AI SDK | `openai` SDK 手搓 | `ai@7` + `@ai-sdk/vue@4` + `@ai-sdk/openai@4` | 同阶段 2（生成侧） |
| 文档 | `stages/01-stage-1-web/README.md` | `stages/02-stage-2-web/README.md` | `stages/03-stage-3-server/README.md` + `stages/03-stage-3-web/README.md` |

---

## 启动

```bash
# 1. 安装依赖（根目录一次性装完所有 stage）
pnpm install

# 2. 配置 key（以阶段 3 为例）
copy stages\03-stage-3-server\.env.example stages\03-stage-3-server\.env
# 然后编辑 .env 填入 LLM_API_KEY（可选 EMBEDDING_*）
```

### 启动阶段 3（当前阶段）

```bash
pnpm dev:stage3      # 同时起前后端
```

- 后端：http://localhost:8789
- 前端：http://localhost:5181
- 查看 RAG 配置：`curl http://localhost:8789/api/rag/config`

### 启动阶段 1 / 2（对照用）

```bash
pnpm dev:stage1   # 8787 / 5180
pnpm dev:stage2   # 8788 / 5174
```

### 根目录 scripts

| 命令 | 作用 |
|------|------|
| `pnpm dev` | = `dev:stage3`（默认跑当前阶段） |
| `pnpm dev:stage1` / `dev:stage2` / `dev:stage3` | 启动对应阶段前后端 |
| `pnpm test:stage1` / `test:stage2` / `test:stage3` | 各阶段自检（不需要 key） |
| `pnpm test` | 跑全部三个阶段的自检 |
| `pnpm eval:stage3` | ★ RAG 评估：5 个调参变体对比表 |
| `pnpm typecheck` | 三个阶段的前端类型检查 |

---

## 不用 key 也能验证

三个阶段的自检脚本都用 mock 模型 / mock server，**不需要联网、不需要花钱**：

```bash
pnpm test:stage1
# 🎉 阶段 1 流式解析自检全部通过（5/5）

pnpm test:stage2
# 结果：通过 38 / 失败 0

pnpm test:stage3
# 结果：通过 130 / 失败 0
```

阶段 3 的评估脚本也能跑（用 mock embedding）：

```bash
pnpm eval:stage3
# ★ 变体 D（纯向量）完全命中只有 25% —— 混合检索是结构性必需
```

---

## 不用花钱的本地模型

装 [Ollama](https://ollama.com) 后用本地模型，完全免费、无隐私风险：

```bash
ollama pull qwen2.5:7b          # 对话模型
ollama pull bge-m3              # ★ embedding 模型（阶段 3 用这个）
```

然后把对应 stage 的 `.env` 改成：

```ini
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen2.5:7b

EMBEDDING_BASE_URL=http://localhost:11434/v1
EMBEDDING_API_KEY=ollama
EMBEDDING_MODEL=bge-m3
```

---

## 技术栈说明

阶段 2 / 3 统一使用 **AI SDK v7**：

- `ai@7.0.170` — 服务端 `streamText` / `tool` / `stepCountIs` / `toUIMessageStream`
- `@ai-sdk/openai@4.0.115` — provider（国内模型走 `openai.chat()`）
- `@ai-sdk/vue@4.0.170` — 前端 `useChat`
- `zod@3.25.76` — 工具参数 schema

> v4 → v7 的迁移坑详见 `stages/02-stage-2-web/README.md` 第三节。

阶段 3 额外用到：`markdown-it@14`（手写插件）、`Intl.Segmenter`（中文分词，Node 18+ 内置）。

---

## 后续阶段规划

详见 [`docs/学习总计划.md`](docs/学习总计划.md)：

- ~~**阶段 3**：RAG 与引用溯源~~ ✅ 已完成（后端 130 断言 + 前端 5181 + 评估调参表）
- **阶段 4**：Agent 进阶 + MCP（任务状态机、多步编排、MCP Server）
- **阶段 5**：工程可靠性（超时、重试指数退避、幂等、中断恢复、限流配额、成本控制面板、可观测）
- **阶段 6**：差异化（AI × WebGL）+ 求职
