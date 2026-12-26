/*
 * 生成安装用的图标（P7，L12）：public/icon-192.png、icon-512.png、icon-maskable.png。
 * 和 public/favicon.svg 是同一个标志（圆角方块、向上的折线和一个点），不加依赖：自己画、自己编码 PNG。
 *
 *   node scripts/make-icons.mjs
 *
 * 生成的 PNG 已经提交在 public/ 里，构建时不需要跑这个脚本。
 */
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const GREEN = [0x2f, 0x6b, 0x5e]
const LIGHT = [0xf6, 0xf4, 0xef]

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y)
      const i = y * (size * 4 + 1) + 1 + x * 4
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
      raw[i + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

/** 点到线段的距离 */
function seg(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}
/** 32×32 坐标里的标志：inBox 圆角方块，mark 折线（线宽 2.6、圆头）和点（半径 2） */
const inRound = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 32 - r)
  const cy = Math.min(Math.max(y, r), 32 - r)
  return x >= 0 && y >= 0 && x <= 32 && y <= 32 && Math.hypot(x - cx, y - cy) <= r
}
const mark = (x, y) => Math.min(seg(x, y, 10, 21.5, 16, 10.5), seg(x, y, 16, 10.5, 22, 21.5)) <= 1.3 || Math.hypot(x - 16, y - 22) <= 2

function icon(size, maskable) {
  const S = 4 // 每个像素 4×4 采样抗锯齿
  return png(size, (px, py) => {
    let box = 0
    let fg = 0
    for (let i = 0; i < S; i++)
      for (let j = 0; j < S; j++) {
        let x = ((px + (i + 0.5) / S) / size) * 32
        let y = ((py + (j + 0.5) / S) / size) * 32
        if (maskable) {
          // 可裁切图标：整块铺满，标志缩到中间 60% 的安全区里
          box++
          const k = 32 / (32 * 0.6)
          x = (x - 16) * k + 16
          y = (y - 16) * k + 16
          if (mark(x, y)) fg++
        } else if (inRound(x, y, 9)) {
          box++
          if (mark(x, y)) fg++
        }
      }
    const n = S * S
    if (!box) return [0, 0, 0, 0]
    const f = fg / box
    const c = GREEN.map((g, i) => Math.round(g * (1 - f) + LIGHT[i] * f))
    return [...c, Math.round((box / n) * 255)]
  })
}

const out = new URL('../public/', import.meta.url)
writeFileSync(new URL('icon-192.png', out), icon(192, false))
writeFileSync(new URL('icon-512.png', out), icon(512, false))
writeFileSync(new URL('icon-maskable.png', out), icon(512, true))
console.log('icons written')
