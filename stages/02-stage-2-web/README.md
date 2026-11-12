# 阶段 2：工具调用 + Agent 循环（useChat 版）

> 阶段 1 保留了原样（`stages/01-stage-1-*`），可以随时回去对照。
> 这一阶段的目标不是「把功能写出来」，而是**搞清楚 SDK 替你做了什么、没替你做什么**。

---

## 一、这一阶段的三件事

| # | 目标 | 落在哪个文件 |
|---|------|-------------|
| 1 | 用 `@ai-sdk/vue` 的 `useChat` 重写一遍，和手写版对比 | `src/api/useChat.ts` |
| 2 | 加工具调用，模型自主决定调 `get_weather` / `query_sql` | `../02-stage-2-server/src/tools.js` |
| 3 | 前端展示工具调用卡片（调用中 → 结果 → 失败） | `src/components/ToolCallCard.vue` |

---

## 二、和阶段 1 的对比（这是本阶段最重要的部分）

### 2.1 代码量对比

| 文件 | 阶段 1 手写版 | 阶段 2 SDK 版 | 变化 |
|------|--------------|--------------|------|
| 前端流式消费 | `api/stream.ts` ~200 行 | `api/useChat.ts` 里 **0 行** SSE 代码 | 协议适配全交给 SDK |
| App 状态管理 | 手工维护 messages / AbortController / 流式标记 | SDK 的 `messages` / `stop()` / `status` | 删掉约 50 行 |
| 工具卡片 | — | `ToolCallCard.vue` ~370 行 | **新增，SDK 不管这块** |

### 2.2 阶段 1 手写版要做的事 vs SDK 接管的事

阶段 1 的 `api/stream.ts` 里，你亲手处理了这些：

1. `TextDecoder` 解码（且必须 `{ stream: true }`，否则中文乱码）
2. buffer 半包拼接（`chunks.pop() ?? ''`）
3. SSE 按 `\n\n` 分包
4. `JSON.parse` + 事件类型分发
5. `AbortController` 中断
6. 消息状态维护（哪些消息在流式、失败了怎么办）
7. 增量渲染的响应式更新

**这 7 项 SDK 全包了。** 换成 `useChat` 之后，你一行都不用写。

### 2.3 SDK **没有**替你做的事 —— 这才是你的护城河

| 你必须自己想清楚的 | 为什么 SDK 帮不了 |
|-------------------|-----------------|
| 工具卡片长什么样 | SDK 只给你一个 `parts` 数组，不给你设计 |
| 「调用中」要给什么视觉反馈 | 服务端执行工具时前端看不到实时进度，状态只会跳变 |
| 工具失败了怎么降级 | 业务失败（`return {error}`）和程序异常（`throw`）语义完全不同 |
| 错误怎么分级提示 | 网络错误 / 模型错误 / 工具错误，用户该看到不同的文案 |
| 多步 Agent 怎么表达 | 用户看到「慢」但不知道为什么，得告诉他「执行了 N 步」 |
| token 成本怎么展示 | 业务决策 |
| 工具调用要不要让用户确认 | **安全边界**，SDK 不会替你决定 |

> **一句话总结**
> SDK 解决的是「怎么把流接进来」，不解决「接进来之后给用户看什么」。
> 后者才是 AI 产品的核心竞争力，也是前端工程师真正的价值所在。

---

## 三、v4 → v7 的 API 变化（升级时踩过的坑）

阶段 2 统一升级到 **AI SDK v7**（`ai@7.0.170` + `@ai-sdk/openai@4.0.115` + `@ai-sdk/vue@4.0.170`）。
原因是 `@ai-sdk/vue@4` 依赖的是 `ai@7`，用 `ai@4` 装不上对版本。

| 能力 | ai@4（React 风格） | ai@7（Vue） |
|------|--------------------|------------|
| 发送 | `input` + `handleSubmit()` | `sendMessage({ text })` |
| 传输层 | 顶层直接传 `api` 字符串 | `transport: new DefaultChatTransport({ api })` |
| 工具 part | `type: 'tool-invocation'` + 嵌套 `toolInvocation` | `type: 'tool-<name>'` + 平铺字段 |
| 工具字段 | `toolInvocation.state/input/output` | `toolCallId` / `state` / `input` / `output` / `errorText` |
| 思考字段 | `part.reasoning` | `part.text`（`type: 'reasoning'`） |
| 步骤 part | `type: 'step-start'` + `stepNumber` | `type: 'step-start'`，**没有 stepNumber，要自己数** |
| 中断 | 手搓 `AbortController` | `stop()` |
| 工具 schema | `parameters` | **`inputSchema`** |
| Agent 步数 | `maxSteps: 8` | **`stopWhen: stepCountIs(8)`** |

### 3.1 最容易踩的三个坑

**坑 1：`parameters` 写成 `inputSchema` 的反面 —— 忘了改**
v7 里如果还写 `parameters`，**不会报错**，但 schema 不会发给模型 → 模型「瞎编」参数。
所以工具的参数校验看起来「不生效」。

**坑 2：`tool()` 没有 name 字段**
v7 的 `tool()` 是个 identity 函数，返回 `{ description, inputSchema, execute }`。
**工具名 = 你放进 `TOOLS` 对象时的 key**：

```js
export const TOOLS = {
  get_weather: getWeather,   // ← 这个 key 才是模型看到的工具名
  query_sql: querySql,
  calculate,
}
```

改 variable 名没用，改 key 才有。

**坑 3：Express 里写 `result.toUIMessageStreamResponse({...})(res)` 是错的**
v7 里 `toUIMessageStreamResponse()` 返回的是一个 **Web `Response` 对象**，不是函数。
正确写法是拆成两个 helper：

```js
import { toUIMessageStream, pipeUIMessageStreamToResponse } from 'ai'

await pipeUIMessageStreamToResponse({
  response: res,                                 // Express 的 res
  stream: toUIMessageStream({
    stream: result.stream,
    tools: TOOLS,
  }),
  headers: { 'X-Accel-Buffering': 'no' },
})
```

（`result.toUIMessageStream` / `result.toUIMessageStreamResponse` 在 v7 的 d.ts 里已经标了 `@deprecated`。）

---

## 四、Agent 循环到底发生了什么

代码里看不到循环，因为**循环在 SDK 内部**。但你必须知道它长什么样：

```
用户：「北京今天天气怎么样？」
   │
   ├─ step 1  → 模型输出 tool_call: get_weather(city=北京, date=2026-11-12)
   │              SDK 执行工具 → { temperature: 26, condition: '晴', ... }
   │
   ├─ step 2  → 模型拿到工具结果，输出最终文本「北京今天 26°C，晴，适合出行。」
   │              （模型不再要工具 → 循环结束）
   │
   └─ 流式协议上体现为：
        start → start-step → tool-input-available → tool-output-available
              → finish-step → start-step → text-start → text-delta → text-end
              → finish-step → finish → [DONE]
```

**关键认知：模型「决定调工具」≠ 它自己执行了。**
模型只是输出一段结构化的请求（tool_call）。真正的执行永远在你的服务端。
这就是安全边界 —— **模型永远碰不到你的数据库**。

### 4.1 防死循环

```js
stopWhen: stepCountIs(8)   // 最多跑 8 步，防止模型反复调工具烧钱
```

v7 没有 `maxSteps` 了。`stepCountIs` 就是 `isStepCount` 的别名。

### 4.2 手写版长什么样（阶段 2 的功课）

如果你想练手，把 `streamText` 的自动循环关掉（`stopWhen: stepCountIs(1)`），
然后自己写：

```js
let steps = 0
let messages = convertToModelMessages(uiMessages)
while (steps < 8) {
  const result = await streamText({ model, messages, tools: TOOLS, stopWhen: stepCountIs(1) })
  messages = [...messages, ...(await result.responseMessages)]
  if (!result.toolCalls.length) break
  for (const call of result.toolCalls) {
    const output = await TOOLS[call.toolName].execute(call.input)
    messages.push({ role: 'tool', content: JSON.stringify(output), toolCallId: call.toolCallId })
  }
  steps++
}
```

写一遍之后，你就知道 SDK 替你省掉的是什么了。

---

## 五、工具怎么写（三个要点）

### 5.1 description 是给模型看的说明书

写得含糊，模型就选错工具。标准是：**说清楚「什么时候该用」和「什么时候不该用」**。

```js
export const getWeather = tool({
  description:
    '查询指定城市在指定日期的天气。当用户问「天气」「气温」「下雨吗」「冷不冷」' +
    '「要不要带伞」等问题时使用。只支持中国的城市。',
  //                                        ↑ 触发词      ↑ 边界
  inputSchema: z.object({
    city: z.string().describe('城市名，例如「北京」「杭州」。不要带「市」字。'),
    date: z.string().describe('日期，格式 YYYY-MM-DD。用户说「今天」就填今天的日期。'),
  }),
  execute: async ({ city, date }) => { /* ... */ },
})
```

注意 `inputSchema` 里每个字段的 `.describe()` —— 那是直接进模型 prompt 的，
**它是模型填参数的说明书**，不是给人看的注释。

### 5.2 错误语义：return vs throw

| 写法 | SDK 行为 | 前端表现 | 什么时候用 |
|------|---------|---------|-----------|
| `return { error: '不支持的城市' }` | 正常完成 | 卡片显示「完成」，但结果里有 error | **业务上的失败**（城市不存在、查不到数据） |
| `throw new Error('...')` | 捕获成异常 | 卡片显示「失败」红色 | **程序异常**（数据库连不上、代码 bug） |

业务失败用 `return`，因为模型需要读到它并据此换个说法回答用户；
程序异常用 `throw`，让前端能明确知道「这次调用炸了」。

### 5.3 安全边界：模型给的输入永远不能直接用

本项目里三个工具都做了防护，这是**面试会被问**的部分：

| 工具 | 危险点 | 防护 |
|------|--------|------|
| `query_sql` | 模型可能生成 `DROP TABLE` 或拼接注入 | 只允许 `SELECT` + 必须 `FROM orders` + 拒绝 `;` / `union` / `delete` |
| `calculate` | `eval(userInput)` = 任意代码执行 | **手写递归下降解析器**，字符白名单 `[0-9+\-*/%.()\s]`，除零报错 |
| `get_weather` | 城市名越界 | 白名单查表，未知城市返回 error |

真实项目里 `query_sql` 应该用参数化查询 + 表/字段白名单，而不是字符串解析。
这里用受限解析器是为了**让 demo 可复现且安全**。

---

## 六、工具调用卡片的设计（SDK 不管，全靠你）

### 6.1 四种状态

| SDK 的 `state` | 卡片显示 | 含义 |
|----------------|---------|------|
| `input-streaming` | ◌ 接收参数中 | 参数还在流式接收 |
| `input-available` | ◌ 执行中 | 参数齐了，工具在跑 |
| `output-available` | ✓ 完成（绿） | 成功拿到结果 |
| `output-error` | ✕ 失败（红） | 抛异常了 |

### 6.2 「执行中」为什么必须有视觉反馈

服务端执行工具时，前端**看不到实时进度**，只能看到状态跳变。
如果不转圈，用户会以为卡死了。这是「诚实降级」的一部分。

### 6.3 工具 part 是「同一个 part 反复更新」，不是不断追加

这是本阶段最容易写错的地方：

```
第 1 次收到：{ type:'tool-get_weather', toolCallId:'call_1', state:'input-streaming', input:{} }
第 2 次收到：{ type:'tool-get_weather', toolCallId:'call_1', state:'input-available', input:{city:'北京'} }
第 3 次收到：{ type:'tool-get_weather', toolCallId:'call_1', state:'output-available', input:{...}, output:{...} }
```

**三个都是同一个 part 的不同状态。** 所以要按 `toolCallId` 合并，不能 `push`。

对应代码在 `src/api/useChat.ts` 的 `toUiMessage()`：

```ts
const existing = ui.toolCalls!.find((t) => t.toolCallId === toolPart.toolCallId)
if (existing) {
  existing.status = toolPart.state ?? existing.status
  if (toolPart.output !== undefined) existing.output = toolPart.output
} else {
  ui.toolCalls!.push(view)   // 第一次见到才 push
}
```

### 6.4 渲染顺序

```
思考过程（折叠）
   ↓
Agent 进度条（stepCount > 1 时显示「执行了 N 步」）
   ↓
工具卡片列表
   ↓
正文
```

这个顺序对应**真实发生顺序**：模型先想 → 再调工具 → 拿到结果 → 才说话。
反过来的话用户会困惑：「答案都出来了，工具怎么还在跑？」

---

## 七、怎么跑起来

### 后端（PORT 8788）

```bash
cd stages/02-stage-2-server
copy .env.example .env      # Windows；macOS/Linux 用 cp
# 编辑 .env 填入 API Key
pnpm dev
```

`.env` 支持国内模型（都是 OpenAI 兼容的 chat/completions 协议）：

| 厂商 | `LLM_BASE_URL` | `LLM_MODEL` |
|------|----------------|-------------|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 本地 Ollama | `http://localhost:11434/v1` | `qwen2.5:7b` |

> ⚠️ `@ai-sdk/openai@4` 里**必须用 `openai.chat(modelId)`**，不能用 `openai.responses(...)`。
> 后者走的是 `/responses` 路径，国内模型会 404。

### 前端（PORT 5174）

```bash
cd stages/02-stage-2-web
pnpm dev
```

### 不需要 key 也能验证

```bash
node stages/02-stage-2-server/src/selftest.js
```

自检覆盖：工具参数校验 / SQL 安全防护 5 例 / calculate 安全求值 6 例 /
mock 模型跑完整 Agent 循环 / 打印真实 SSE 事件序列。**38 条断言全绿**。

---

## 八、自测题（面试会问的）

1. `useChat` 帮你省掉了哪些代码？哪些它没省？
2. 为什么工具卡片的「执行中」状态必须有视觉反馈？
3. `tool()` 里的 `inputSchema` 写错成 `parameters` 会发生什么？
4. 工具名是怎么决定的？为什么改 variable 名没用？
5. `return { error }` 和 `throw` 有什么区别？前端怎么区分？
6. 同一个工具调用在 `parts` 数组里出现三次，你怎么合并成一张卡片？
7. `stopWhen: stepCountIs(8)` 是防什么？为什么必须有上限？
8. 模型生成的 SQL 直接拼进数据库有什么风险？你这里怎么防的？
9. 为什么 `calculate` 不用 `eval`？手写解析器多难？
10. 阶段 1 的自定义 SSE 和阶段 2 的标准 UI Message Stream，前端代码差多少？为什么值得先手写一遍？

---

## 九、目录说明

```
stages/02-stage-2-web/
├── src/
│   ├── api/useChat.ts            ★ useChat 封装 + 协议模型→展示模型映射
│   ├── components/
│   │   ├── ToolCallCard.vue      ★ 工具调用卡片（4 种状态）
│   │   └── MessageBubble.vue       思考 + 进度 + 工具卡片 + 正文
│   ├── App.vue                     聊天界面（比阶段 1 瘦了 ~50 行）
│   ├── types.ts                    展示模型定义
│   ├── styles.css
│   └── main.ts
├── vite.config.ts                  port 5174，proxy /api → 8788
└── README.md

stages/02-stage-2-server/
└── src/
    ├── tools.js                   ★ 三个工具 + 安全防护
    ├── chat.js                    ★ streamText + 标准 UI Message Stream 输出
    ├── llm.js                      provider 配置（openai.chat）
    ├── index.js                    Express 入口（PORT 8788）
    └── selftest.js                 自检脚本
```
