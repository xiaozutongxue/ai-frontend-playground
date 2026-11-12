import { tool } from 'ai'
import { z } from 'zod'

/**
 * ============================================================
 * 阶段 2 核心：工具（Tools）定义
 * ============================================================
 *
 * 【工具是什么】
 * 模型本身不会查数据库、不会调接口。它只能「输出文本」。
 * 工具就是把外部能力描述给模型，模型在生成过程中可以请求调用。
 *
 * 【模型怎么决定用哪个工具】
 * 1. 你把工具的 name / description / inputSchema 一起发给模型
 * 2. 模型根据用户问题 + 工具描述，判断该调哪个、参数填什么
 * 3. 模型输出一个 tool_call（不是文本），说「我要调 get_weather，参数是 city=北京」
 * 4. 你的服务端真正执行这个函数，把结果回传
 * 5. 模型拿到结果，继续生成最终回答
 *
 * 【关键认知】
 * 模型「决定调工具」= 它输出一段结构化的请求，**不是它自己执行了**。
 * 真正的执行永远在你的服务端。这是安全边界：模型永远碰不到你的数据库。
 *
 * 【description 的重要性】
 * description 是给模型看的「说明书」。写得含糊，模型就选错工具。
 * 实践标准：说清楚「这个工具什么时候该用、什么时候不该用」。
 *
 * 【api 版本提醒】
 * AI SDK v7 里工具的参数 schema 字段名是 `inputSchema`（v4 及以前叫 `parameters`）。
 * 写成 `parameters` 不会报错，但 schema 不会发给模型 —— 模型会「瞎编」参数。
 * 这是升级 v4 -> v7 最容易踩的坑。
 *
 * 【错误语义】
 * execute 里 return { error: '...' } = 「业务上的失败」，模型会读到并据此调整。
 * execute 里 throw = 「程序异常」，SDK 会把它变成 output-error 状态，
 *   前端工具卡片会显示成「失败」。两者含义不同，别混用。
 */

/* ------------------------------------------------------------------ *
 * 工具 1：get_weather —— 查天气
 * ------------------------------------------------------------------ */
export const getWeather = tool({
  description:
    '查询指定城市在指定日期的天气。当用户问「天气」「气温」「下雨吗」「冷不冷」' +
    '「要不要带伞」等问题时使用。只支持中国的城市。',

  inputSchema: z.object({
    city: z.string().describe('城市名，例如「北京」「杭州」。不要带「市」字。'),
    date: z
      .string()
      .describe('日期，格式 YYYY-MM-DD。用户说「今天」就填今天的日期，「明天」填明天。'),
  }),

  execute: async ({ city, date }) => {
    // 真实项目里这里调第三方天气 API。
    // 这里用一个确定性的假数据源，保证 demo 可复现。
    const mock = {
      北京: { temp: 26, desc: '晴', wind: '北风 3 级', humidity: 35 },
      上海: { temp: 29, desc: '多云', wind: '东南风 2 级', humidity: 72 },
      杭州: { temp: 27, desc: '小雨', wind: '东风 2 级', humidity: 85 },
      深圳: { temp: 31, desc: '雷阵雨', wind: '南风 3 级', humidity: 80 },
      成都: { temp: 23, desc: '阴', wind: '北风 1 级', humidity: 68 },
    }
    const hit = mock[city]
    if (!hit) {
      // 工具返回「失败」也是一种有效结果，模型会据此换个说法回答用户
      return { error: `暂不支持查询「${city}」的天气，支持的城市有：${Object.keys(mock).join('、')}` }
    }
    return {
      city,
      date,
      temperature: hit.temp,
      condition: hit.desc,
      wind: hit.wind,
      humidity: hit.humidity,
      suggestion:
        hit.desc.includes('雨') ? '建议带伞' : hit.temp > 30 ? '天气炎热，注意补水' : '适合出行',
    }
  },
})

/* ------------------------------------------------------------------ *
 * 工具 2：query_sql —— 查订单表
 * ------------------------------------------------------------------ */
export const querySql = tool({
  description:
    '查询订单数据库中的订单数据。当用户问「订单」「销售额」「买了多少」' +
    '「哪个城市订单最多」「最近一周的订单」等问题时使用。' +
    '这是一个只读的模拟数据库，只包含演示用的假数据。',

  inputSchema: z.object({
    sql: z
      .string()
      .describe(
        '要执行的 SQL 查询语句。只支持 SELECT，必须包含 FROM orders。' +
          '可用字段：id, user_id, city, product, amount, status, created_at。',
      ),
  }),

  execute: async ({ sql }) => {
    // 真实项目里这里接数据库，并且必须做 SQL 白名单/参数化，绝不能拼接用户输入。
    // 这里只解析一个受限的子集，保证安全。

    const lowered = sql.trim().toLowerCase()
    if (!lowered.startsWith('select')) {
      return { error: '只允许 SELECT 查询', sql }
    }
    if (!lowered.includes('from orders')) {
      return { error: '查询必须 FROM orders（当前只开放了 orders 表）', sql }
    }
    if (lowered.includes(';') || lowered.includes('union') || lowered.includes('delete')) {
      return { error: '查询包含不支持的语法', sql }
    }

    const rows = MOCK_ORDERS.filter((r) => {
      // 支持一个简单的 WHERE city = 'x' 过滤
      const cityMatch = lowered.match(/city\s*=\s*'([^']+)'/)
      if (cityMatch) return r.city === cityMatch[1]
      const statusMatch = lowered.match(/status\s*=\s*'([^']+)'/)
      if (statusMatch) return r.status === statusMatch[1]
      return true
    })

    return {
      sql,
      rowCount: rows.length,
      rows: rows.slice(0, 20),
      totalAmount: rows.reduce((s, r) => s + r.amount, 0),
      truncated: rows.length > 20,
    }
  },
})

/* ------------------------------------------------------------------ *
 * 工具 3：calculate —— 安全计算
 * ------------------------------------------------------------------ */
export const calculate = tool({
  description:
    '计算数学表达式。当用户问「等于多少」「算一下」「百分比是多少」' +
    '等纯数值计算时使用。支持 + - * / % ( ) 和数字。',

  inputSchema: z.object({
    expression: z.string().describe('要计算的数学表达式，例如 "(128*3+56)/4"'),
  }),

  execute: async ({ expression }) => {
    try {
      const value = safeEval(expression)
      return { expression, result: value }
    } catch (err) {
      return { error: `无法计算：${err.message}`, expression }
    }
  },
})

/**
 * 安全表达式求值：不用 eval，用递归下降解析器。
 * 这本身就是「工程判断」的体现——用户/模型给的字符串绝不能直接 eval。
 */
function safeEval(input) {
  const expr = String(input).trim()
  if (!/^[0-9+\-*/%.()\s]+$/.test(expr)) {
    throw new Error('表达式包含非法字符')
  }
  let pos = 0

  const parseExpr = () => {
    let value = parseTerm()
    while (expr[pos] === '+' || expr[pos] === '-') {
      const op = expr[pos++]
      const right = parseTerm()
      value = op === '+' ? value + right : value - right
    }
    return value
  }
  const parseTerm = () => {
    let value = parseFactor()
    while (expr[pos] === '*' || expr[pos] === '/' || expr[pos] === '%') {
      const op = expr[pos++]
      const right = parseFactor()
      if ((op === '/' || op === '%') && right === 0) throw new Error('除数为 0')
      value = op === '*' ? value * right : op === '/' ? value / right : value % right
    }
    return value
  }
  const parseFactor = () => {
    if (expr[pos] === '(') {
      pos++
      const v = parseExpr()
      if (expr[pos] !== ')') throw new Error('括号不匹配')
      pos++
      return v
    }
    if (expr[pos] === '-') {
      pos++
      return -parseFactor()
    }
    const start = pos
    while (pos < expr.length && /[0-9.]/.test(expr[pos])) pos++
    if (start === pos) throw new Error('格式错误')
    return parseFloat(expr.slice(start, pos))
  }

  const result = parseExpr()
  if (pos !== expr.length) throw new Error('表达式不完整')
  return Math.round(result * 1e10) / 1e10
}

/* ------------------------------------------------------------------ *
 * 演示数据
 * ------------------------------------------------------------------ */
const MOCK_ORDERS = [
  { id: 1, user_id: 101, city: '北京', product: '机械键盘', amount: 599, status: 'paid', created_at: '2026-11-05' },
  { id: 2, user_id: 102, city: '上海', product: '显示器', amount: 2199, status: 'paid', created_at: '2026-11-05' },
  { id: 3, user_id: 103, city: '北京', product: '人体工学椅', amount: 1899, status: 'paid', created_at: '2026-11-06' },
  { id: 4, user_id: 104, city: '杭州', product: '笔记本电脑', amount: 6499, status: 'paid', created_at: '2026-11-07' },
  { id: 5, user_id: 105, city: '深圳', product: '显示器', amount: 1599, status: 'refunded', created_at: '2026-11-07' },
  { id: 6, user_id: 106, city: '北京', product: '扩展坞', amount: 399, status: 'paid', created_at: '2026-11-08' },
  { id: 7, user_id: 107, city: '成都', product: '机械键盘', amount: 749, status: 'shipped', created_at: '2026-11-09' },
  { id: 8, user_id: 108, city: '上海', product: '人体工学椅', amount: 2299, status: 'paid', created_at: '2026-11-10' },
  { id: 9, user_id: 109, city: '杭州', product: '扩展坞', amount: 289, status: 'pending', created_at: '2026-11-10' },
  { id: 10, user_id: 110, city: '北京', product: '笔记本电脑', amount: 7999, status: 'paid', created_at: '2026-11-11' },
]

/**
 * 导出给 agent 循环用的工具表。
 *
 * ★ 关键点：**工具名 = 在这个对象里的 key**。
 * AI SDK v7 的 `tool()` 只是一个 identity 函数，返回的对象里没有 name 字段；
 * 名字是 streamText({ tools }) 把这个对象传给 provider 时，从 key 上取的。
 * 所以：
 *   - key 必须和模型返回的 toolName 完全一致（这里就是 snake_case 的 get_weather）
 *   - 想改名，改 key 就行，改 variable 名没用
 */
export const TOOLS = {
  get_weather: getWeather,
  query_sql: querySql,
  calculate,
}

/**
 * 工具清单（带名字），用于 /api/tools 接口和自检脚本打印。
 * 手动带上 name，因为 tool() 对象本身没有。
 */
export const TOOL_LIST = [
  { name: 'get_weather', tool: getWeather },
  { name: 'query_sql', tool: querySql },
  { name: 'calculate', tool: calculate },
]
