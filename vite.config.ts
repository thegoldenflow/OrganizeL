import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: false,
    // 前端请求 /api/... 时转给后端（server/index.ts）。后端换了端口的话，启动时设 API_PORT，例如：
    //   API_PORT=8797 npx vite --port 5183
    proxy: { '/api': `http://localhost:${process.env.API_PORT ?? 8787}` },
  },
})
