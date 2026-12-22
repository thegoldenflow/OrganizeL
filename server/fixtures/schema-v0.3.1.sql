-- v0.3.1（main e2b61d1）的 server/schema.sql 原样拷贝，只给 server/activity.test.ts 用：在它建出的旧库上测升级
-- NextStep 的数据表。服务启动时执行一次，可以反复执行（全部是 if not exists）。
--
-- 账号：
--   users     账号            sessions  登录状态（浏览器里的 cookie 对应这里的一行）
--   invites   注册用的邀请码
--
-- 每个账号的数据是一整份 AppState（见 src/data/types.ts），拆成 7 张表：
--   app_state  整份状态里的单值字段（方向、精力、当前行动……），每个账号一行
--   stages     阶段          tasks      事项
--   artifacts  草稿和成果    events     进展记录
--   outcomes   外部反馈      messages   和助手的对话
--
-- 这 7 张表都带 user_id，主键是 (user_id, id)：id 是前端生成的（例如演示数据里的 't-project'），
-- 不同账号里可以重复，所以只在同一个账号里唯一。删掉账号时，它的数据一起删掉（on delete cascade）。
--
-- 每张列表表都有 position：前端数组里的顺序，读回来时按它排，保证存进去和读出来一模一样。
--
-- 表之间的引用（tasks.stage_id、events.task_id 等）没有设外键：前端每次存的是整份快照，
-- 有些引用会指向已经不在的行（例如“按新方向重新规划”换掉了阶段、“撤销”回到旧快照），
-- 设了外键这些保存会整个失败。所以引用关系由前端的逻辑保证。
--
-- 从单用户版本（app_state 只有 id = 1 一行、表里没有 user_id）升级的迁移在 server/migrate.ts。

create table if not exists users (
  id             bigint generated always as identity primary key,
  username       text not null,
  password_hash  text,                                -- null：不能用密码登录（演示账号、迁移出来还没设密码的账号）
  is_demo        boolean not null default false,      -- 演示账号：登录页点“看看演示”免密进入，只有它有演示数据
  created_at     timestamptz not null default now(),
  last_login_at  timestamptz
);
-- 用户名不分大小写：Jason 和 jason 是同一个
create unique index if not exists users_username_key on users (lower(username));
-- 演示账号只有一个
create unique index if not exists users_one_demo_key on users (is_demo) where is_demo;

create table if not exists sessions (
  token_hash  text primary key,                       -- cookie 里 token 的 sha256；库里不存 token 本身
  user_id     bigint not null references users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists sessions_user_idx on sessions (user_id);

create table if not exists invites (
  code_hash   text primary key,                       -- 邀请码的 sha256；邀请码只在生成时显示一次
  note        text,                                   -- 给谁的，方便以后查
  created_at  timestamptz not null default now(),
  expires_at  timestamptz,
  used_by     bigint references users (id) on delete set null,
  used_at     timestamptz
);

create table if not exists app_state (
  user_id           bigint primary key references users (id) on delete cascade,
  revision          integer not null default 0,       -- 每存一次加 1；0 表示还没存过数据
  version           integer,                          -- 前端数据格式版本（STATE_VERSION）
  scenario          text,
  energy            text,
  direction_title   text,
  direction_horizon text,
  adjust_condition  text,
  plan_kind         text,
  focus_task_id     text,
  resume            jsonb,
  just_completed    jsonb,
  updated_at        timestamptz not null default now()
);

create table if not exists stages (
  user_id   bigint not null references users (id) on delete cascade,
  id        text not null,
  position  integer not null,
  title     text not null,
  outcome   text not null,
  status    text not null check (status in ('done', 'current', 'upcoming')),
  summary   text,
  primary key (user_id, id)
);

create table if not exists tasks (
  user_id        bigint not null references users (id) on delete cascade,
  id             text not null,
  position       integer not null,
  title          text not null,
  category       text not null,
  bucket         text not null check (bucket in ('inbox', 'plan', 'maintain', 'later', 'archived')),
  prev_bucket    text,
  stage_id       text,                 -- 所在阶段（stages.id）
  sort_order     integer not null,     -- 阶段内的先后（前端的 order 字段）
  status         text not null check (status in ('todo', 'draft', 'done')),
  why            text,
  criteria       text,
  steps          jsonb,                -- ["第一步", "第二步", ...]
  steps_done     jsonb,                -- 做完的步骤下标 [0, 1]
  steps_by       text,                 -- 'ai' | 'user'
  reasons        jsonb,
  estimate       text,
  due            date,
  schedule       text,
  rest           boolean,
  rest_after     text,                 -- 'HH:MM'
  ai_kind        text,
  artifact_id    text,
  suggestion     jsonb,
  organizing     boolean,
  adjust         jsonb,                -- 卡住时的调整方案，结构随原因不同
  progress       jsonb,
  note           text,
  actual_mins    integer,
  captured       boolean,
  plan_at        timestamptz,
  plan_event_id  text,
  plan_cal       timestamptz,
  created_at     timestamptz not null,
  done_at        timestamptz,
  primary key (user_id, id)
);

create table if not exists artifacts (
  user_id         bigint not null references users (id) on delete cascade,
  id              text not null,
  position        integer not null,
  task_id         text not null,
  title           text not null,
  kind            text not null,
  context         text,
  content_before  text,                -- 改写前的原文
  content_after   text not null,       -- 草稿 / 成果正文
  note            text not null,
  use_as          text,                -- 'result' | 'steps' | 'step'
  status          text not null check (status in ('draft', 'adopted')),
  created_at      timestamptz not null,
  updated_at      timestamptz not null,
  primary key (user_id, id)
);

create table if not exists events (
  user_id      bigint not null references users (id) on delete cascade,
  id           text not null,
  position     integer not null,
  at           timestamptz not null,
  kind         text not null,
  title        text not null,
  detail       text,
  task_id      text,
  artifact_id  text,
  outcome_id   text,
  primary key (user_id, id)
);

create table if not exists outcomes (
  user_id   bigint not null references users (id) on delete cascade,
  id        text not null,
  position  integer not null,
  title     text not null,
  status    text not null check (status in ('waiting', 'positive', 'neutral', 'negative')),
  result    text,
  at        timestamptz not null,
  primary key (user_id, id)
);

create table if not exists messages (
  user_id   bigint not null references users (id) on delete cascade,
  id        text not null,
  position  integer not null,
  role      text not null check (role in ('assistant', 'user')),
  body      text not null,
  at        timestamptz not null,
  action    jsonb,
  primary key (user_id, id)
);
