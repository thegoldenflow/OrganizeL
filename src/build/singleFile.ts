/*
 * 单文件打包（P7，L08）：把 vite build --mode single 产出的页面、脚本、样式合进一个 HTML 文件。
 * 只在 vite.config.ts 里用（构建时），应用代码不引用它。
 *
 * 和 V2 的 scripts/standalone.py 同一个做法：脚本、样式原样内联，图标换成 data: 地址；
 * 单文件没有服务器可装，安装用的清单和桌面图标去掉。内联前检查脚本里有没有会提前结束 <script> 的写法。
 */

/** 内联后的脚本里不能出现 </script：浏览器会把它当成标签结束。换成等价的 <\/script（在字符串、正则、注释里含义不变） */
export const escapeScript = (code: string) => code.replace(/<\/(script)/gi, '<\\/$1')

const norm = (src: string) => src.replace(/^\.?\//, '')

/**
 * html：构建出来的 index.html；assets：文件名 → 内容（脚本、样式）；favicon：public/favicon.svg 的内容。
 * 返回一个不引用任何外部文件的 HTML。还有没处理到的 assets/ 引用就报错（宁可构建失败，也不交一个打不开的文件）
 */
export function inlineHtml(html: string, assets: Record<string, string>, favicon: string): string {
  const take = (src: string) => {
    const name = norm(src)
    const body = assets[name]
    if (body === undefined) throw new Error(`单文件打包：找不到 ${name}`)
    return body
  }
  let out = html
    .replace(/[ \t]*<!--[^>]*安装到桌面和离线副本[\s\S]*?-->\r?\n/, '')
    .replace(/[ \t]*<link rel="manifest"[^>]*>\r?\n?/g, '')
    .replace(/[ \t]*<link rel="apple-touch-icon"[^>]*>\r?\n?/g, '')
    .replace(/[ \t]*<link rel="modulepreload"[^>]*>\r?\n?/g, '')
    .replace(/<link rel="icon" type="image\/svg\+xml" href="[^"]*"\s*\/?>/, `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${Buffer.from(favicon, 'utf8').toString('base64')}" />`)
  out = out.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href: string) => `<style>\n${take(href).replace(/<\/(style)/gi, '<\\/$1')}\n</style>`)
  out = out.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, src: string) => `<script type="module">\n${escapeScript(take(src))}\n</script>`)
  const left = out.match(/(?:src|href)="(?:\.\/|\/)?assets\/[^"]+"/)
  if (left) throw new Error(`单文件打包：还有外部引用 ${left[0]}`)
  // Vite 构建时的占位符没换掉（插件顺序不对时会这样）：打开后按需加载的页面会报错，宁可构建失败
  const marker = out.match(/__VITE_[A-Z_]+__/)
  if (marker) throw new Error(`单文件打包：脚本里还有没替换的占位符 ${marker[0]}`)
  return out
}
