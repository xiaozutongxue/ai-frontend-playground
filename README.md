# AI 前端学习项目

一个**刻意手写、再切换到 SDK** 的 AI 应用学习工程。

核心方法论：**先手搓一次建立工程判断力，再全程用库提产能，最后靠判断力赢。**
所以每个阶段都是「手写版」和「SDK 版」并存，可随时对照。

---

## 学习计划（先看这里）

| 文档 | 内容 |
|------|------|
| **[docs/学习总计划.md](docs/学习总计划.md)** | 阶段 1 → 阶段 6 总路线图、每个阶段的手写/SDK/自检/面试题四件套、26 周执行表 |
| **[docs/阶段2-学习计划.md](docs/阶段2-学习计划.md)** | 你当前所在阶段：8 个认知要点 + 手写作业 + 坑清单 + 10 道面试题 + 12 天执行表 |
| **[docs/阶段3-学习计划.md](docs/阶段3-学习计划.md)** | 阶段 3 施工图：手写 chunker/余弦/BM25 + 引用溯源 + 来源侧边栏 + 评估调参（26 天执行表） |

---

## 目录结构

```
ai-frontend-playground/
├── pnpm-workspace.yaml
├── package.json                      # 根 scripts，统一启动各阶段
├── docs/
│   ├── 学习总计划.md                  # ★ 阶段 1 → 阶段 6 总路线图 + 26 周执行表
│   ├── 阶段2-学习计划.md              # ★ 当前阶段详细计划（你在这里）
│   └── 阶段3-学习计划.md              # ★ 阶段 3 施工图（RAG + 引用溯源）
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
│   └── 02-stage-2-web/               # 阶段 2 前端：useChat + 工具卡片（PORT 5174）
│       └── src/
│           ├── api/useChat.ts        # ★ useChat 封装 + 协议模型→展示模型映射
│           ├── components/
│           │   ├── ToolCallCard.vue  # ★ 工具调用卡片（4 种状态）
│           │   └── MessageBubble.vue
│           ├── App.vue
│           └── types.ts
```

---

## 各阶段一览

| | 阶段 1 | 阶段 2 |
|---|--------|--------|
| 主题 | 手写 SSE 流式 | 工具调用 + Agent 循环 |
| 前端 | `useChat` 之前：手写流式消费 | `@ai-sdk/vue` 的 `useChat` |
| 后端 | 自定义 SSE 协议 | AI SDK v7 标准 UI Message Stream |
| 核心产物 | 半包处理 / 中断 / 增量渲染 | 工具卡片 / Agent 进度 / 失败降级 |
| 后端端口 | 8787 | 8788 |
| 前端端口 | 5180 | 5174 |
| AI SDK | `openai` SDK 手搓 | `ai@7` + `@ai-sdk/vue@4` + `@ai-sdk/openai@4` |
| 文档 | 见「阶段 1 要掌握的点」 | `stages/02-stage-2-web/README.md` |

---

## 启动

```bash
# 1. 安装依赖（根目录一次性装完所有 stage）
pnpm install

# 2. 配置 key（以阶段 2 为例）
copy stages\02-stage-2-server\.env.example stages\02-stage-2-server\.env
# 然后编辑 .env 填入 LLM_API_KEY
```

### 启动阶段 2（当前阶段）

```bash
pnpm dev:stage2      # 同时起前后端
```

- 后端：http://localhost:8788
- 前端：http://localhost:5174
- 查看当前模型：`curl http://localhost:8788/api/models`
- 查看可用工具：`curl http://localhost:8788/api/tools`

### 启动阶段 1（对照用）

```bash
pnpm dev:stage1
```

- 后端：http://localhost:8787
- 前端：http://localhost:5180

### 根目录 scripts

| 命令 | 作用 |
|------|------|
| `pnpm dev` | = `dev:stage2`（默认跑当前阶段） |
| `pnpm dev:stage1` | 启动阶段 1 前后端 |
| `pnpm dev:stage2` | 启动阶段 2 前后端 |
| `pnpm test:stage1` | 阶段 1 自检（不需要 key） |
| `pnpm test:stage2` | 阶段 2 自检（不需要 key） |
| `pnpm typecheck` | 两个阶段的前端类型检查 |

---

## 不用 key 也能验证

两个阶段的自检脚本都用 mock 模型 / mock server，**不需要联网、不需要花钱**：

```bash
pnpm test:stage1
# 🎉 阶段 1 流式解析自检全部通过（5/5）

pnpm test:stage2
# 结果：通过 38 / 失败 0
```

---

## 不用花钱的本地模型

装 [Ollama](https://ollama.com) 后用本地模型，完全免费、无隐私风险：

```bash
ollama pull qwen2.5:7b
```

然后把对应 stage 的 `.env` 改成：

```ini
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen2.5:7b
```

---

## 技术栈说明

阶段 2 统一使用 **AI SDK v7**：

- `ai@7.0.170` — 服务端 `streamText` / `tool` / `stepCountIs` / `toUIMessageStream`
- `@ai-sdk/openai@4.0.115` — provider（国内模型走 `openai.chat()`）
- `@ai-sdk/vue@4.0.170` — 前端 `useChat`
- `zod@3.25.76` — 工具参数 schema

> v4 → v7 的迁移坑详见 `stages/02-stage-2-web/README.md` 第三节。

---

## 后续阶段规划

详见 [`docs/学习总计划.md`](docs/学习总计划.md)：

- **阶段 3**：RAG 与引用溯源（角标 `[1]`、来源侧边栏、检索状态可见、诚实降级）
- **阶段 4**：Agent 进阶 + MCP（任务状态机、多步编排、MCP Server）
- **阶段 5**：工程可靠性（超时、重试指数退避、幂等、中断恢复、限流配额、成本控制面板、可观测）
- **阶段 6**：差异化（AI × WebGL）+ 求职
