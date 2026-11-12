import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { chatRouter } from './chat.js'

const app = express()
const PORT = process.env.PORT ?? 8788

app.use(cors())
app.use(express.json({ limit: '2mb' }))

app.use('/api', chatRouter)

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ts: Date.now() })
})

app.listen(PORT, () => {
  console.log(`[stage-2 server] listening on http://localhost:${PORT}`)
})
