import { readdirSync, readFileSync } from 'node:fs'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { serviceWorkerSource, versionOf } from './src/pwa/swSource.ts'
import { inlineHtml } from './src/build/singleFile.ts'

/**
 * 离线副本（P7，L12）：正式构建时生成 dist/sw.js，里面是这次构建的全部文件清单和版本号（见 src/pwa/swSource.ts）
 */
function offlineCopy(): Plugin {
  return {
    name: 'nextstep-offline-copy',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map'))
      const files = [...built, ...readdirSync('public')].map((f) => (f === 'index.html' ? '/' : `/${f}`))
      const html = bundle['index.html']
      const page = html && html.type === 'asset' ? String(html.source) : ''
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource(files, versionOf([...files.sort(), page])) })
    },
  }
}

/**
 * 单文件版本（P7，L08）：npm run build:single → dist-single/NextStep.html，脚本和样式都内联，可以直接从本机打开
 */
function singleFile(): Plugin {
  return {
    name: 'nextstep-single-file',
    apply: 'build',
    enforce: 'post',
    // 要排在 Vite 自己的 generateBundle 之后：按需加载的占位符（__VITE_PRELOAD__）是 Vite 在这个钩子里换掉的，
    // 先取走脚本会把没换的占位符一起内联进去（调试案例 26）
    generateBundle: { order: 'post', handler(_options, bundle) {
      const html = bundle['index.html']
      if (!html || html.type !== 'asset') throw new Error('单文件打包：没有 index.html')
      const assets: Record<string, string> = {}
      for (const [name, item] of Object.entries(bundle)) {
        if (name === 'index.html') continue
        assets[name] = item.type === 'chunk' ? item.code : typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8')
        delete bundle[name]
      }
      const source = inlineHtml(String(html.source), assets, readFileSync('public/favicon.svg', 'utf8'))
      delete bundle['index.html']
      this.emitFile({ type: 'asset', fileName: 'NextStep.html', source })
    } },
  }
}

export default defineConfig(({ mode }) => {
  const single = mode === 'single'
  return {
    // 单文件从本机打开：路径都要是相对的，也不带 public/ 里的清单和图标（图标内联）
    base: single ? './' : '/',
    publicDir: single ? false : 'public',
    plugins: [react(), tailwindcss(), single ? singleFile() : offlineCopy()],
    build: single
      ? {
          outDir: 'dist-single',
          emptyOutDir: true,
          cssCodeSplit: false,
          assetsInlineLimit: 100_000_000,
          // 按需加载的页面（AI 设置、档案与数据、研究）也并进同一份脚本：本机文件不能再去取别的文件
          rolldownOptions: { output: { codeSplitting: false } },
          chunkSizeWarningLimit: 4000,
        }
      : undefined,
    server: {
      port: 5173,
      strictPort: false,
      // 前端请求 /api/... 时转给后端（server/index.ts）。端口默认跟着 .env 里的 PORT 走；
      // 临时换端口可以在启动时设 API_PORT，例如：API_PORT=8797 npx vite --port 5183
      proxy: { '/api': `http://localhost:${process.env.API_PORT || loadEnv(mode, process.cwd(), '').PORT || 8787}` },
    },
  }
})
