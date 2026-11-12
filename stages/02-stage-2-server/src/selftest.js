/**
 * ============================================================
 * 阶段 2 自检脚本（不需要 API key 就能跑）
 * ============================================================
 *
 * 运行：node stages/02-stage-2-server/src/selftest.js
 *
 * 测什么：
 *   1. 工具参数校验（zod schema 真的会拦吗）
 *   2. query_sql 的安全防护（非 SELECT / 多语句 / UNION / 跨表）
 *   3. calculate 的安全求值（禁 eval、除零、非法字符）
 *   4. ★ 用 MockLanguageModelV4 跑完整的 Agent 循环
 *      （模型要工具 -> 执行工具 -> 回传结果 -> 模型继续生成）
 *   5. 打印真实的标准 UI Message Stream 事件序列
 *
 * 【为什么要写自检】
 * 阶段 1 的教训：selftest 第一次跑就崩，因为 mock SSE server 用 setInterval
 * 导致字节交错。测试脚本本身也会骗人。
 * 而这次 —— 工具调用的逻辑如果只能靠「手点一次看对不对」来验证，
 * 你永远不会发现「模型传了 city='北京市'」这种问题。
 *
 * 【和阶段 1 selftest 的对比】
 * - 阶段 1：自己写 mock SSE server + 自己写解析器（测的是「我的解析器对不对」）
 * - 阶段 2：用 SDK 官方的 MockLanguageModelV4（测的是「我的业务逻辑对不对」）
 *   SDK 自己的协议实现我不用测 —— 那是别人的责任。
 *
 * ★★ 【写 mock model 的最大坑：provider v4 的 chunk 格式】
 * v4 的流式 chunk 里：
 *   - `finishReason` 是**对象** `{ unified: 'tool-calls', raw: 'tool_calls' }`，
 *     不是字符串！写成字符串的话，SDK 拿到的是 undefined，
 *     `isToolExecutionAllowedFinishReason(undefined)` 为 false，
 *     **工具根本不会执行，Agent 循环只跑一轮就结束**。
 *     而且它不报错 —— 只是「工具卡片永远转圈」。
 *   - `usage` 是**嵌套对象** `{ inputTokens: { total }, outputTokens: { total } }`，
 *     不是 v3 的 `{ inputTokens: 10, outputTokens: 5 }`。
 *
 * 这两个坑是我调试了半个多小时才定位到的 —— 记下来。
 */
import { MockLanguageModelV4 } from 'ai/test'
import { stepCountIs, streamText } from 'ai'
import { TOOLS, TOOL_LIST } from './tools.js'

let passed = 0
let failed = 0

function ok(label, cond, extra = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${label}`)
  } else {
    failed++
    console.log(`  ✗ ${label}${extra ? ' -> ' + extra : ''}`)
  }
}

function section(title) {
  console.log(`\n${'='.repeat(60)}\n${title}\n${'='.repeat(60)}`)
}

/* ------------------------------------------------------------------ *
 * provider v4 正确的 chunk 工厂
 * ------------------------------------------------------------------ */

/** v4 的 usage 是嵌套结构 */
function usage(inputTotal, outputTotal) {
  return {
    inputTokens: { total: inputTotal, noCache: inputTotal, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 },
  }
}

/** v4 的 finishReason 是对象 { unified, raw } —— 写成字符串是最常见的坑 */
function finish(unified, raw = unified, u = usage(0, 0)) {
  return { type: 'finish', finishReason: { unified, raw }, usage: u }
}

/** 把若干 chunk 拼成一个 provider stream */
function chunkStream(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    },
  })
}

/* ------------------------------------------------------------------ *
 * 1. 工具参数校验
 * ------------------------------------------------------------------ */
async function testSchemaValidation() {
  section('1. 工具参数校验（zod inputSchema）')

  const weather = TOOLS.get_weather
  ok('get_weather 存在', !!weather)
  ok('get_weather 有 inputSchema（v7 字段名）', !!weather.inputSchema)
  ok('get_weather 没有旧的 parameters 字段', !weather.parameters)
  ok('工具清单有 3 个工具', TOOL_LIST.length === 3, `len=${TOOL_LIST.length}`)

  // 直接跑 execute，验证输入被正确处理
  const hit = await weather.execute({ city: '北京', date: '2026-11-12' })
  ok('北京天气返回温度 26', hit.temperature === 26, JSON.stringify(hit))
  ok('返回了 suggestion 字段', typeof hit.suggestion === 'string')

  const miss = await weather.execute({ city: '火星', date: '2026-11-12' })
  ok('未知城市返回 { error } 而不是抛异常', !!miss.error, JSON.stringify(miss))
}

/* ------------------------------------------------------------------ *
 * 2. SQL 安全防护
 * ------------------------------------------------------------------ */
async function testSqlSafety() {
  section('2. query_sql 安全防护')

  const sql = TOOLS.query_sql

  const notSelect = await sql.execute({ sql: 'DELETE FROM orders' })
  ok('拒绝非 SELECT', !!notSelect.error)

  const multi = await sql.execute({ sql: 'SELECT * FROM orders; DROP TABLE orders' })
  ok('拒绝多语句（含分号）', !!multi.error)

  const union = await sql.execute({
    sql: 'SELECT * FROM orders UNION SELECT * FROM users',
  })
  ok('拒绝 UNION', !!union.error)

  const wrongTable = await sql.execute({ sql: 'SELECT * FROM users' })
  ok('拒绝非 orders 表', !!wrongTable.error)

  const okResult = await sql.execute({
    sql: "SELECT id, city, amount FROM orders WHERE city = '北京'",
  })
  ok(
    '放行合法查询',
    !okResult.error && okResult.rowCount === 4,
    JSON.stringify(okResult.rowCount),
  )
  ok('统计了 totalAmount', typeof okResult.totalAmount === 'number')
}

/* ------------------------------------------------------------------ *
 * 3. calculate 安全求值
 * ------------------------------------------------------------------ */
async function testCalculator() {
  section('3. calculate 安全求值（不用 eval）')

  const calc = TOOLS.calculate

  const r1 = await calc.execute({ expression: '(128*3+56)/4' })
  ok('(128*3+56)/4 = 110', r1.result === 110, JSON.stringify(r1))

  const r2 = await calc.execute({ expression: '2+3*4' })
  ok('2+3*4 = 14（优先级正确）', r2.result === 14, JSON.stringify(r2))

  const r3 = await calc.execute({ expression: '10/4' })
  ok('10/4 = 2.5', r3.result === 2.5, JSON.stringify(r3))

  const r4 = await calc.execute({ expression: '-5+3' })
  ok('-5+3 = -2', r4.result === -2, JSON.stringify(r4))

  const bad = await calc.execute({ expression: 'process.exit(1)' })
  ok('拒绝非法字符（不执行代码）', !!bad.error, JSON.stringify(bad))

  const div0 = await calc.execute({ expression: '1/0' })
  ok('除零被拦', !!div0.error, JSON.stringify(div0))
}

/* ------------------------------------------------------------------ *
 * 4. ★ Agent 循环（用官方 Mock 模型）
 * ------------------------------------------------------------------ */
async function testAgentLoop() {
  section('4. Agent 循环（MockLanguageModelV4）')

  // 构造一个「两次 doStream 调用」的模型：
  // 第一次 -> 声称要调 get_weather
  // 第二次 -> 拿到结果后给出最终回答
  let callIndex = 0

  const mockModel = new MockLanguageModelV4({
    provider: 'mock',
    modelId: 'mock-agent',
    doStream: async () => {
      callIndex++
      if (callIndex === 1) {
        return {
          stream: chunkStream([
            { type: 'stream-start', warnings: [] },
            {
              type: 'tool-call',
              toolCallId: 'call_1',
              toolName: 'get_weather',
              input: JSON.stringify({ city: '北京', date: '2026-11-12' }),
            },
            finish('tool-calls', 'tool_calls', usage(10, 5)),
          ]),
        }
      }
      return {
        stream: chunkStream([
          { type: 'stream-start', warnings: [] },
          // ★ 必须有 text-start / text-end —— 只发 text-delta 的话，
          //   SDK 的 text 收集器拿不到最终结果（result.text 为空字符串）
          { type: 'text-start', id: '0' },
          { type: 'text-delta', id: '0', delta: '北京今天 26°C，晴，适合出行。' },
          { type: 'text-end', id: '0' },
          finish('stop', 'stop', usage(20, 12)),
        ]),
      }
    },
  })

  const steps = []

  const result = streamText({
    model: mockModel,
    system: '你是一个助手',
    messages: [{ role: 'user', content: '北京今天天气怎么样？' }],
    tools: TOOLS,
    stopWhen: stepCountIs(8),
    onStepFinish: async (step) => {
      steps.push({
        stepNumber: step.stepNumber,
        finishReason: step.finishReason,
        toolCalls: step.toolCalls.map((t) => ({ name: t.toolName, input: t.input })),
        text: step.text,
      })
    },
  })

  // 消费完整流（fullStream 会驱动整个 Agent 循环）
  const parts = []
  for await (const part of result.fullStream) {
    parts.push(part)
  }

  const finalText = await result.text
  // ★ 注意：`result.toolCalls` 只有 tool-call（没有 output），
  //   工具的真实输出要看 fullStream 里的 `tool-result` 片段，
  //   或者 `result.content` 里的 tool-result。
  const toolCalls = await result.toolCalls
  const toolResults = parts.filter((p) => p.type === 'tool-result')

  ok('模型调用了 2 次（第一轮要工具，第二轮出答案）', callIndex === 2, `callIndex=${callIndex}`)
  ok('SDK 记录了 1 次工具调用', toolCalls.length === 1, `len=${toolCalls.length}`)
  ok('工具名是 get_weather', toolCalls[0]?.toolName === 'get_weather')
  ok('工具参数 city=北京', toolCalls[0]?.input?.city === '北京', JSON.stringify(toolCalls[0]?.input))
  ok(
    '工具拿到了真实执行结果（26）',
    toolResults[0]?.output?.temperature === 26,
    JSON.stringify(toolResults[0]?.output),
  )
  ok('最终文本包含 26°C', finalText.includes('26°C'), finalText)
  ok('onStepFinish 收到 2 个 step', steps.length === 2, `steps=${steps.length}`)
  ok('第 1 步有工具调用', (steps[0]?.toolCalls.length ?? 0) === 1)
  ok('第 1 步 finishReason = tool-calls', steps[0]?.finishReason === 'tool-calls', String(steps[0]?.finishReason))
  ok('第 2 步 finishReason = stop', steps[1]?.finishReason === 'stop', String(steps[1]?.finishReason))
  ok(
    '流里有 tool-result 片段',
    parts.some((p) => p.type === 'tool-result'),
    parts.map((p) => p.type).join(','),
  )

  console.log('\n  --- 步骤明细 ---')
  for (const s of steps) {
    console.log(
      `  step ${s.stepNumber} (${s.finishReason}): toolCalls=${JSON.stringify(s.toolCalls)} text="${s.text ?? ''}"`,
    )
  }
  console.log('  --- 最终回答 ---')
  console.log(`  ${finalText}`)
}

/* ------------------------------------------------------------------ *
 * 5. 打印标准 UI Message Stream 事件序列
 * ------------------------------------------------------------------ */
async function printUiMessageStream() {
  section('5. 标准 UI Message Stream 事件序列（前端 useChat 认的就是这个）')

  const mockModel = new MockLanguageModelV4({
    provider: 'mock',
    modelId: 'mock-stream',
    doStream: async () => ({
      stream: chunkStream([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: '0' },
        { type: 'text-delta', id: '0', delta: '好的，' },
        { type: 'text-delta', id: '0', delta: '我查一下。' },
        { type: 'text-end', id: '0' },
        {
          type: 'tool-call',
          toolCallId: 'call_1',
          toolName: 'get_weather',
          input: JSON.stringify({ city: '杭州', date: '2026-11-12' }),
        },
        finish('tool-calls', 'tool_calls', usage(10, 5)),
      ]),
    }),
  })

  const result = streamText({
    model: mockModel,
    messages: [{ role: 'user', content: '杭州天气' }],
    tools: TOOLS,
    stopWhen: stepCountIs(3),
  })

  // ★ 用 toUIMessageStreamResponse() 而不是 toUIMessageStream()：
  //   后者返回的是「对象流」（chunk 已经是解析好的 UI Stream part），
  //   直接喂给 TextDecoder.decode 会报
  //   TypeError [ERR_INVALID_ARG_TYPE]: The "input" argument must be an
  //   instance of ArrayBuffer or ArrayBufferView. Received an instance of Object
  //   —— 正确的读法是拿 Response 的 body 文本（就是标准 SSE 文本）。
  const response = result.toUIMessageStreamResponse()
  const raw = await response.text()

  console.log('\n  --- 原始 SSE 文本 ---')
  for (const line of raw.split('\n')) {
    if (line.trim()) console.log(`  ${line}`)
  }

  const events = raw
    .split('\n\n')
    .map((b) => b.trim())
    .filter((b) => b.startsWith('data:'))
    .map((b) => b.slice('data:'.length).trim())
    .filter((d) => d && d !== '[DONE]')
    .map((d) => JSON.parse(d))

  const types = events.map((e) => e.type)
  ok('包含 text-delta 事件', types.includes('text-delta'), types.join(','))
  ok('包含 tool-input-available 事件', types.includes('tool-input-available'), types.join(','))
  ok('包含 tool-output-available 事件', types.includes('tool-output-available'), types.join(','))
  // ★ v7 的标准协议里步骤事件叫 `start-step` / `finish-step`（不是 `step-start`）
  ok('包含 start-step 事件', types.includes('start-step'), types.join(','))
  ok('包含 finish-step 事件', types.includes('finish-step'), types.join(','))
  ok('包含 finish 事件', types.includes('finish'), types.join(','))
  ok(
    '没有 error 事件',
    !types.includes('error'),
    JSON.stringify(events.filter((e) => e.type === 'error')),
  )
  ok(
    'tool-output-available 带真实结果',
    events.some((e) => e.type === 'tool-output-available' && e.output?.temperature === 27),
    JSON.stringify(events.filter((e) => e.type === 'tool-output-available')),
  )
}

/* ------------------------------------------------------------------ *
 * main
 * ------------------------------------------------------------------ */
async function main() {
  console.log('阶段 2 自检开始（不需要 API key）\n')
  console.log(`已注册工具：${TOOL_LIST.map((t) => t.name).join(', ')}`)

  await testSchemaValidation()
  await testSqlSafety()
  await testCalculator()
  await testAgentLoop()
  await printUiMessageStream()

  console.log(`\n${'='.repeat(60)}`)
  console.log(`结果：通过 ${passed} / 失败 ${failed}`)
  console.log('='.repeat(60))
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error('selftest 崩溃：', err)
  process.exit(1)
})
