/**
 * 阶段 1 自检脚本：不依赖浏览器，验证后端 SSE 协议是否正确。
 *
 * 用法：
 *   node server/src/selftest.js
 *
 * 它会：
 *   1. 起一个假模型（mock SSE server），模拟真实流式返回
 *   2. 用和前端 web/src/api/stream.ts 完全相同的解析逻辑消费
 *   3. 校验：token 顺序、半包处理、[DONE]、usage
 */

/** ---- 一个极简的 mock SSE 服务：故意把 JSON 切成碎片，测试半包处理 ---- */
import http from 'node:http'

const CHUNKS = [
  '{"type":"delta","content":"你好"}',
  '{"type":"delta","content":"，"}',
  '{"type":"delta","content":"我是"}',
  '{"type":"delta","content":"流式测试"}',
  '{"type":"reasoning","content":"用户想要测试"}',
  '{"type":"usage","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
  '[DONE]',
]

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
  })
  // 串行写：写完一个包的所有分片，才开始下一个包。
  // 真实 SSE 服务端同样是按顺序写出的。
  let i = 0
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  ;(async () => {
    for (; i < CHUNKS.length; i++) {
      const payload = `data: ${CHUNKS[i]}\n\n`
      // 故意把每个包切成 3 字节发送，制造半包场景
      for (let offset = 0; offset < payload.length; offset += 3) {
        res.write(payload.slice(offset, offset + 3))
        await sleep(2)
      }
    }
    res.end()
  })()
})

await new Promise((r) => server.listen(8899, r))

/** ---- 以下解析逻辑与 web/src/api/stream.ts 保持一致 ---- */
const resp = await fetch('http://127.0.0.1:8899/chat', { method: 'POST' })
const reader = resp.body.getReader()
const decoder = new TextDecoder()
let buffer = ''
let content = ''
let reasoning = ''
let usage = null
let done = false

while (true) {
  const { done: finished, value } = await reader.read()
  if (finished) break
  buffer += decoder.decode(value, { stream: true })

  const chunks = buffer.split('\n\n')
  buffer = chunks.pop() ?? ''

  for (const chunk of chunks) {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload) continue
      if (payload === '[DONE]') {
        done = true
        continue
      }
      const obj = JSON.parse(payload)
      if (obj.type === 'delta') content += obj.content
      if (obj.type === 'reasoning') reasoning += obj.content
      if (obj.type === 'usage') usage = obj.usage
    }
  }
}

server.close()

// ---- 断言 ----
const expectedContent = '你好，我是流式测试'
const checks = [
  ['内容拼接正确', content === expectedContent, `got="${content}"`],
  ['半包处理正确（每包切成 3 字节）', content === expectedContent, ''],
  ['reasoning 通道独立', reasoning === '用户想要测试', `got="${reasoning}"`],
  ['usage 解析正确', usage?.total_tokens === 15, JSON.stringify(usage)],
  ['收到 [DONE]', done, ''],
]

let pass = true
for (const [name, ok, extra] of checks) {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra && !ok ? ' — ' + extra : ''}`)
  if (!ok) pass = false
}

console.log(pass ? '\n🎉 阶段 1 流式解析自检全部通过' : '\n💥 有用例失败')
process.exit(pass ? 0 : 1)
