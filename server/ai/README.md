# AI 模型连接（server/ai/ + src/ai/）

管理各家大模型的 API Key，并提供一个统一的“发消息拿回复”入口。自成一个目录：后端只依赖 `../db.ts` 的连接池，前端只用了 `components/ui` 里的按钮等通用组件。以后别的项目要用，把这两个目录拷过去、挂上路由就行。

## 支持的厂商

| 连接类型 | 用的官方 SDK | 列模型 | 对话 |
| --- | --- | --- | --- |
| Anthropic（Claude） | `@anthropic-ai/sdk` | `GET /v1/models` | Messages API `POST /v1/messages` |
| OpenAI | `openai` | `GET /v1/models`（藏掉向量、语音、画图等不能对话的模型） | Responses API `POST /v1/responses`，`store: false` |
| DeepSeek | `openai` | `GET /models` | Chat Completions `POST /chat/completions` |
| Google Gemini | `@google/genai` | `models.list`（只留支持 `generateContent` 的） | Interactions API `interactions.create`，`store: false` |
| OpenAI 兼容接口 | `openai` | `GET {baseUrl}/models` | Chat Completions |

OpenAI 兼容接口预置了：通义千问（百炼）、Kimi、智谱 GLM、豆包（火山方舟）、硅基流动、OpenRouter、Ollama（本机，不需要 Key），也可以自己填任意地址。预置的地址都来自各家官方文档（2026-12 核对）。有的厂商没有模型列表接口，测试时会提示“这个接口地址没有提供模型列表”，在“模型”面板里手动填模型名即可。

**模型名不写死**：一律用各家的模型列表接口实时拿，存在连接上（`models` 列），测试连接时刷新。

每个 SDK 用到时才 `import()`，没配某家就不加载它。三个全加载后进程常驻内存约多 35 MB。

## 文件

```
server/ai/
  index.ts          入口：prepareAi()（建表）、mountAi(app)（挂路由）、chat()（统一对话）
  routes.ts         /api/ai 下的接口和参数检查
  service.ts        取连接 → 解密 Key → 交给适配器 → 翻译错误；截止时间到了主动取消请求
  repo.ts           ai_connections 表的读写；toPublic() 决定前端能看到什么
  crypto.ts         AES-256-GCM 加解密、主密钥指纹、掩码
  errors.ts         各家错误 → 统一错误码 + 中文提示；脱敏
  catalog.ts        厂商清单和兼容接口预置（前端从 /api/ai/providers 拿）
  schema.sql        ai_connections 表（和 server/schema.sql 分开）
  adapters/         每种协议一个适配器：listModels() 和 chat()
  dev/fakeProviders.ts  本地假厂商（测试用，也可以 npm run fake-ai 单独起）
  ai.test.ts        测试（npm run test:ai）
src/ai/
  api.ts            前端调用 /api/ai 的封装和类型
  AiSettingsPage.tsx  设置页（侧栏“AI 模型”，页面地址 #ai）
  ConnectionForm.tsx  添加连接
  ConnectionCard.tsx  连接卡片：启用开关、测试、模型、试一试、编辑、删除
  fields.tsx        输入框、Key 输入框、开关、错误提示
```

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/ai/providers` | 厂商清单、兼容接口预置、主密钥是否就绪 |
| `GET /api/ai/connections` | 全部连接（只有掩码） |
| `POST /api/ai/connections` | 新建：`{ kind, preset?, name?, baseUrl?, apiKey? }` |
| `PATCH /api/ai/connections/:id` | 修改：`{ name?, baseUrl?, apiKey?, enabled?, defaultModel?, isDefault? }` |
| `DELETE /api/ai/connections/:id` | 删除（Key 一起删掉） |
| `POST /api/ai/connections/:id/test` | 测试连接：拉一次模型列表，结果和列表都存起来 |
| `GET /api/ai/connections/:id/models` | 上次拉到的模型列表 |
| `POST /api/ai/chat` | 统一对话：`{ connectionId?, model?, system?, messages: [{ role, content }], maxTokens? }` |

`/chat` 不传 `connectionId` 就用默认连接，不传 `model` 就用连接上选的默认模型。成功返回：

```json
{ "text": "…", "model": "…", "stopReason": "end", "usage": { "input": 12, "output": 40 }, "ms": 830,
  "connection": { "id": "…", "name": "…", "provider": "…" } }
```

`stopReason`：`end` 正常说完，`max_tokens` 到长度上限被截断（默认上限 4096，可以用 `maxTokens` 改），`refusal` 模型拒答。

出错时都是 `{ error: 中文提示, code, detail? }`。我们这边能判断的问题回 4xx（参数不对 400、没有这个连接 404、连接停用或主密钥问题 409），厂商那边的问题回 502：

| code | 什么情况 |
| --- | --- |
| `auth` | Key 无效（401；Gemini 旧格式的 400 + `API_KEY_INVALID`） |
| `quota` | 余额或额度用完（402，或 429 带 `insufficient_quota` 等额度类错误码） |
| `rate_limit` | 请求太频繁（其他 429） |
| `permission` | Key 有效但没权限、地区不支持（403） |
| `not_found` | 模型不存在，或这个地址没有模型列表接口（404） |
| `timeout` | 超过截止时间（测试 20 秒，对话 60 秒），或对方 408 / 504 |
| `network` | 连不上：拒绝连接、域名解析失败、证书问题…… |
| `overloaded` / `server` | 对方过载（503 / 529）/ 对方服务器出错（其他 5xx） |
| `refused` | 模型拒绝回答 |
| `master_key` | 主密钥没设置或换过了，Key 解不开 |

只按状态码和各家文档里稳定的错误码判断，不匹配英文报错原文。厂商原文脱敏后放在 `detail` 里（设置页里“对方返回的原文”）。

SDK 自己会重试 1 次（各家统一；Gemini 的 Interactions 默认重试 4 次、不看 `Retry-After`，已经改成 1 次，见 `docs/debugging-casebook.md` 案例 7）。

## Key 怎么保护

- **只在服务器上**：浏览器只在添加、换 Key 时把用户刚输入的 Key 发给服务器一次；之后所有接口只返回 `keyMask`（`••••` + 末尾 4 位）。调用模型在服务器上完成，前端打包结果里没有任何 SDK 和 Key。
- **加密存储**：AES-256-GCM，每个 Key 一个随机 IV；密钥由环境变量 `AI_MASTER_KEY` 经 HKDF 派生，不进数据库、不进 git。密文绑定连接 id（AAD），抄到别的连接上解不开。库里存 `v1.<iv>.<tag>.<密文>`、主密钥指纹 `key_kid` 和末尾 4 位。
- **主密钥换了**：不用解密就能从指纹看出来，设置页提示逐个重填。
- **不进日志**：日志只记连接 id 前 8 位、用时和错误码；厂商原文先脱敏（去掉本次的 Key，以及 `sk-…`、`AIza…`、`Bearer …`、`?key=` 这类串）。请求体 JSON 写坏时，`/api/ai` 有自己的错误处理，不让全局错误处理把带 Key 的请求体打进日志。
- **换地址必须重填 Key**：否则改一下接口地址，原来的 Key 就会被发到新地址。服务器端强制检查，界面上也会提示。
- **不让 SDK 读服务器的环境变量**：显式传 Key 和地址，OpenAI 的组织 / 项目头置空，Gemini 关掉 Vertex，避免 `OPENAI_API_KEY`、`ANTHROPIC_BASE_URL` 之类意外生效或被发给别家。
- **谁能用**：`server/index.ts` 里挂路由时加了两道检查：要登录（`requireUser`），而且不能是演示账号（它免密就能进，403）。模块本身不认识账号，检查是从 `mountAi(app, ...守卫)` 传进来的。
- **还没做的**：连接是全站共用的，任何登录的普通账号都能用、改、删（看不到明文）。还没有“管理员”角色；要按人隔离，表里预留了 `owner_id`（现在所有查询都是 `owner_id is null`）。接口地址可以填内网地址（为了支持本机 Ollama），也要靠这一层权限来约束。

## 加一家新厂商

1. 协议和 OpenAI 一样：在 `catalog.ts` 的 `PRESETS` 里加一行（id、显示名、base URL、去哪拿 Key）。
2. 协议不一样：在 `adapters/` 下写一个适配器，实现 `listModels(target, signal)` 和 `chat(target, request)`，在 `adapters/index.ts` 登记，在 `catalog.ts` 的 `KINDS` 和 `ProviderKind` 里加上。错误不用自己翻译，`errors.ts` 按状态码统一处理；有特殊错误码就加到那里。再在 `dev/fakeProviders.ts` 里加上它的假接口，`ai.test.ts` 的 `FLAVORS` 里加一行。

## 本机调试

```bash
# .env 里加 AI_MASTER_KEY（见 .env.example）
npm run fake-ai     # 假厂商，8899 端口
npm run dev
```

添加连接时选任意一家，在“使用中转地址（高级）”里填假服务器打印的地址（兼容接口直接填在“接口地址”里），Key 用前缀控制假服务器的行为：`good-` 正常，`bad-` Key 无效，`quota-` 额度用完，`rate-` 限流，`down-` 过载，`slow-` 不回应（等到超时），`refuse-` 模型拒答（只有 Anthropic）。

`npm run test:ai` 跑全部测试：四家 + Ollama 的连通、列模型、对话、多轮；各家的 Key 无效 / 额度 / 限流 / 过载 / 超时 / 连不上 / 模型不存在 / 拒答；停用、默认连接、换地址要重填 Key、参数检查；数据库只有密文、换主密钥、没有主密钥；最后检查所有接口响应和日志里都没有任何一个 Key。测试库是 `nextstep_aitest`（可以用 `AI_TEST_DATABASE_URL` 换，库名里必须带 test）。

## 用真 Key 测试

开发时只用过假服务器。用真 Key 时：

1. 在 `.env` 里设好 `AI_MASTER_KEY`，`npm run dev`，打开 http://localhost:5173/#ai 。
2. “添加连接”→ 选厂商 → 粘贴 Key（不要开“中转地址”）→ “保存并测试”。应该看到“连接正常 · N 个模型”。
3. 点“模型”，选一个默认模型（列表来自厂商，数量多时可以搜索）。
4. 点“试一试”，发一句话。会真的调用一次模型并计费，一句话的费用很低。
5. 想看错误提示：把 Key 改错一位再测试，应该提示“Key 无效”。
6. 用完可以停用或删除连接。删除会把 Key 从数据库里删掉。

各家 Key 在哪里拿：设置页上每家都有“去 … 创建 Key”的链接。Anthropic 也可以在 Claude Console 里建；Gemini 在 Google AI Studio。
