import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5181,
    proxy: {
      // 前后端分端口 → 用 proxy 转发，避免跨域
      '/api': {
        target: 'http://localhost:8789',
        changeOrigin: true,
      },
    },
  },
})
