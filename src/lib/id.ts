let seq = 0

/** 前端生成的 id，例如 t-mf3k2a-1：同一个页面里不会重复 */
export const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`

/**
 * 行为记录的 id：同一个账号可能在几台设备上同时用，服务器按 id 去重，所以再加一段随机数，
 * 免得两台设备在同一毫秒生成一样的 id、后到的那条被当成重复丢掉
 */
export const activityId = () => `v-${Date.now().toString(36)}-${(seq++).toString(36)}${Math.random().toString(36).slice(2, 8)}`
