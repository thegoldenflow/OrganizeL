import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: false,
    // 前端请求 /api/... 时转给后端（server/index.ts）。.env 里改了 PORT 的话，这里一起改
    proxy: { '/api': 'http://localhost:8787' },
  },
})
