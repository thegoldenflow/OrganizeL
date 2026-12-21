-- AI 模型连接（server/ai/）。服务启动时执行一次，可以反复执行。
-- 和 server/schema.sql 分开放，AI 模块自己管自己的表。
--
-- 一行 = 一个连接：一家厂商 + 一个 Key。同一家可以有多个连接（比如两个 Key）。
-- Key 只存密文（AES-256-GCM，主密钥在环境变量 AI_MASTER_KEY），明文不落库、不进日志、不回给前端。

create table if not exists ai_connections (
  id             text primary key,
  owner_id       integer,              -- null = 全站共用。账号功能合并后，要按人隔离时用
  kind           text not null,        -- anthropic | openai | deepseek | gemini | openai_compatible
  preset         text,                 -- 兼容接口的预置厂商（qwen、kimi、ollama……）
  name           text not null,        -- 显示名
  base_url       text not null,        -- 接口地址
  key_cipher     text,                 -- Key 的密文：v1.<iv>.<tag>.<密文>；本机 Ollama 可以没有
  key_kid        text,                 -- 加密时主密钥的指纹：换了主密钥，不用解密就知道要重填
  key_last4      text,                 -- 界面掩码用的末尾 4 位
  enabled        boolean not null default true,
  is_default     boolean not null default false,  -- 统一对话接口不指定连接时用它
  default_model  text,
  models         jsonb,                -- 上次拉到的模型列表 [{ id, name, contextWindow, ... }]
  models_at      timestamptz,
  last_check     jsonb,                -- 上次测试结果 { ok, at, ms, count, code, message }
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists ai_connections_owner_idx on ai_connections (owner_id);
