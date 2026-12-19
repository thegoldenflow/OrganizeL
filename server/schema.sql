-- NextStep 的数据表。服务启动时执行一次，可以反复执行（全部是 if not exists）。
--
-- 前端的数据是一整份 AppState（见 src/data/types.ts），这里把它拆成 7 张表：
--   app_state  整份状态里的单值字段（方向、精力、当前行动……），只有一行
--   stages     阶段          tasks      事项
--   artifacts  草稿和成果    events     进展记录
--   outcomes   外部反馈      messages   和助手的对话
--
-- 每张列表表都有 position：前端数组里的顺序，读回来时按它排，保证存进去和读出来一模一样。
--
-- 表之间的引用（tasks.stage_id、events.task_id 等）没有设外键：前端每次存的是整份快照，
-- 有些引用会指向已经不在的行（例如“按新方向重新规划”换掉了阶段、“撤销”回到旧快照），
-- 设了外键这些保存会整个失败。所以这些列只建索引，引用关系由前端的逻辑保证。

create table if not exists app_state (
  id                smallint primary key default 1 check (id = 1),  -- 单用户：永远只有 id = 1 这一行
  revision          integer not null default 0,                     -- 每存一次加 1；0 表示还没存过数据
  version           integer,                                        -- 前端数据格式版本（STATE_VERSION）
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
  id        text primary key,
  position  integer not null,
  title     text not null,
  outcome   text not null,
  status    text not null check (status in ('done', 'current', 'upcoming')),
  summary   text
);

create table if not exists tasks (
  id             text primary key,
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
  done_at        timestamptz
);
create index if not exists tasks_bucket_idx on tasks (bucket);
create index if not exists tasks_stage_idx on tasks (stage_id);

create table if not exists artifacts (
  id              text primary key,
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
  updated_at      timestamptz not null
);
create index if not exists artifacts_task_idx on artifacts (task_id);

create table if not exists events (
  id           text primary key,
  position     integer not null,
  at           timestamptz not null,
  kind         text not null,
  title        text not null,
  detail       text,
  task_id      text,
  artifact_id  text,
  outcome_id   text
);
create index if not exists events_task_idx on events (task_id);
create index if not exists events_at_idx on events (at);

create table if not exists outcomes (
  id        text primary key,
  position  integer not null,
  title     text not null,
  status    text not null check (status in ('waiting', 'positive', 'neutral', 'negative')),
  result    text,
  at        timestamptz not null
);

create table if not exists messages (
  id        text primary key,
  position  integer not null,
  role      text not null check (role in ('assistant', 'user')),
  body      text not null,
  at        timestamptz not null,
  action    jsonb
);
