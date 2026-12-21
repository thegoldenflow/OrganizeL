/*
 * 支持哪些厂商。界面从 GET /api/ai/providers 拿这份清单，所以加厂商只改服务器这边。
 *
 * - kind 决定用哪个适配器（adapters/ 下）。
 * - preset 是 OpenAI 兼容接口的预置厂商：只是帮你填好 base URL，用的是同一个适配器。
 *
 * 加一家新厂商：
 *   1. 协议和 OpenAI 一样 → 在 PRESETS 里加一行就行；
 *   2. 协议不一样 → 在 adapters/ 下写一个适配器（实现 listModels 和 chat），
 *      在 adapters/index.ts 登记，再在 KINDS 里加一行。
 *
 * 地址都来自各家官方文档（2026-12 核对）。模型名不写死，一律用模型列表接口实时拿。
 */

export type ProviderKind = 'anthropic' | 'openai' | 'deepseek' | 'gemini' | 'openai_compatible'

export interface KindInfo {
  kind: ProviderKind
  label: string
  /** 官方接口地址；“高级”里可以换成中转地址 */
  baseUrl: string
  /** 去哪里创建 Key */
  keyUrl: string
  /** Key 的样子，输入框里的占位提示 */
  keyHint: string
}

export const KINDS: KindInfo[] = [
  { kind: 'anthropic', label: 'Anthropic（Claude）', baseUrl: 'https://api.anthropic.com', keyUrl: 'https://platform.claude.com/docs/en/get-api-key', keyHint: 'sk-ant-…' },
  { kind: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', keyHint: 'sk-…' },
  { kind: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', keyHint: 'sk-…' },
  { kind: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', keyUrl: 'https://aistudio.google.com/apikey', keyHint: 'AIza…' },
  { kind: 'openai_compatible', label: 'OpenAI 兼容接口', baseUrl: '', keyUrl: '', keyHint: '对方控制台给的 Key' },
]

export interface Preset {
  id: string
  label: string
  baseUrl: string
  keyUrl?: string
  /** 不需要 Key（本地 Ollama） */
  keyOptional?: boolean
  note?: string
}

/** OpenAI 兼容接口的预置厂商 */
export const PRESETS: Preset[] = [
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/',
    note: '北京地域的通用地址。百炼控制台也会给你一个带工作空间的专属地址，填那个更稳定',
  },
  { id: 'kimi', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', keyUrl: 'https://platform.kimi.com/' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyUrl: 'https://open.bigmodel.cn/' },
  { id: 'doubao', label: '豆包（火山方舟）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', keyUrl: 'https://console.volcengine.com/ark' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  {
    id: 'ollama',
    label: 'Ollama（本机）',
    baseUrl: 'http://localhost:11434/v1',
    keyOptional: true,
    note: '不用 Key。服务器跑在 Docker 里时，localhost 指的是容器自己，要换成宿主机地址',
  },
  { id: 'custom', label: '其他（自己填地址）', baseUrl: '' },
]

export function kindInfo(kind: string) {
  return KINDS.find((k) => k.kind === kind)
}

export function presetInfo(id: string | null | undefined) {
  return PRESETS.find((p) => p.id === id)
}

/** 连接显示用的厂商名 */
export function labelOf(kind: ProviderKind, preset: string | null) {
  if (kind === 'openai_compatible') return presetInfo(preset)?.label.replace(/（.*）$/, '') ?? 'OpenAI 兼容接口'
  return kindInfo(kind)?.label.replace(/（.*）$/, '') ?? kind
}
