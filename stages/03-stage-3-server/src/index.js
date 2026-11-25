import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { chatRouter } from './chat.js'

const app = express()
const PORT = process.env.PORT ?? 8789

app.use(cors())
app.use(express.json({ limit: '2mb' }))

app.use('/api', chatRouter)

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, stage: 3, ts: Date.now() })
})

app.listen(PORT, () => {
  console.log(`[stage-3 server] listening on http://localhost:${PORT}`)
})
