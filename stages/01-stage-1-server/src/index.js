import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { chatRouter } from './chat.js'

const app = express()
const PORT = process.env.PORT ?? 8787

app.use(cors())

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`)
  next()   // ← 不调用 next()，请求就停在这了
})
app.use(express.json({ limit: '2mb' }))

app.use('/api', chatRouter)

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ts: Date.now() })
})

app.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`)
})
