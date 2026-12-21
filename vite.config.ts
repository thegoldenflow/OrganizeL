import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: false,
    // 前端请求 /api/... 时转给后端（server/index.ts），端口跟着 .env 里的 PORT 走
    proxy: { '/api': `http://localhost:${loadEnv(mode, process.cwd(), '').PORT || 8787}` },
  },
}))
