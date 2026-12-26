-- NextStep 的数据表。服务启动时执行一次，可以反复执行（全部是 if not exists）。
--
-- 账号：
--   users     账号            sessions  登录状态（浏览器里的 cookie 对应这里的一行）
--   invites   注册用的邀请码
--
-- 每个账号的数据是一整份 AppState（见 src/data/types.ts），拆成 8 张表：
--   app_state  整份状态里的单值字段（方向、精力、当前行动……），每个账号一行
--   stages     阶段          tasks      事项
--   artifacts  草稿和成果    events     进展记录
--   outcomes   外部反馈      messages   和助手的对话
--   wins       计划外做成的事（v0.6.0，建表语句在文件末尾）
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
--
-- 另外有一张 activity 表：行为记录（统计用），和上面 7 张表不同，它不随快照同步，只增不减，见文件末尾。
-- 还有 coach_events / coach_prefs：陪跑事件和同步设置（整合 P1），也不随快照同步，见文件末尾。
--
-- 升级规则：已经上线的表只加列、不改不删。新加的列在 create table 里写一遍（新库直接建好），
-- 文件末尾再用 add column if not exists 补一遍（老库启动时补上）。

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
  energy_at         timestamptz,                      -- 精力最近一次切换的时间（v0.4.0）
  saved_direction_title text,                         -- 先存着、还没拆成路线的方向（v0.5.0）；没有就是 null
  saved_direction_at    timestamptz,                  -- 它是什么时候存下的（v0.5.0）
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
  started_at  timestamptz,             -- 成为当前阶段的时间（v0.4.0）
  done_at     timestamptz,             -- 阶段完成的时间（v0.4.0）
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
  estimate       text,                 -- 给人看的预计投入，如“约 20 分钟”
  estimate_mins  integer,              -- 预计分钟数，读不出确定的数就是 null（v0.4.0）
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
  started_at     timestamptz,          -- 第一次开始做的时间（v0.4.0）
  bucket_at      timestamptz,          -- 放进现在这个分组的时间（v0.4.0）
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
  at        timestamptz not null,       -- 最近一次变化（收到回复时更新）
  created_at timestamptz,               -- 第一次记下的时间（v0.4.0）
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

-- ---------------------------------------------------------------------------
-- v0.4.0：给统计打基础（字段和事件的说明见 docs/data-fields.md）
-- ---------------------------------------------------------------------------

-- 老库补列（新库在上面的 create table 里已经有了，这里什么都不做）
alter table app_state add column if not exists energy_at     timestamptz;
alter table stages    add column if not exists started_at    timestamptz;
alter table stages    add column if not exists done_at       timestamptz;
alter table tasks     add column if not exists estimate_mins integer;
alter table tasks     add column if not exists started_at    timestamptz;
alter table tasks     add column if not exists bucket_at     timestamptz;
alter table outcomes  add column if not exists created_at    timestamptz;

-- 行为记录：发生过什么（开始、专注、卡住、完成、移动、精力切换……），统计都从这里算。
-- 只增不减：服务端只有插入（重复的 id 忽略），没有更新和删除的接口。
-- 撤销、换快照不会动这里，撤销本身也是追加一条 type = 'undo'。
-- 唯一的例外：演示账号换成新的演示数据时，它的记录整份换成新的模拟历史（server/activity.ts）。
create table if not exists activity (
  user_id         bigint not null references users (id) on delete cascade,
  id              text not null,                     -- 前端生成，同一个账号里唯一（重复发送只存一次）
  at              timestamptz not null,              -- 发生的时间
  tz              text,                              -- 当时浏览器的时区，如 Asia/Shanghai；导入的旧记录是 null
  utc_offset_min  smallint,                          -- 当时和 UTC 差几分钟（东八区 480）
  local_day       date not null,                     -- 属于哪一天：本地日期，凌晨 5 点前算前一天
  type            text not null,                     -- task_done、stuck、focus_end……（见 src/data/types.ts 的 ActivityType）
  task_id         text,
  stage_id        text,
  data            jsonb,                             -- 每种记录自己的内容
  source          text not null default 'app' check (source in ('app', 'demo', 'import')),
  received_at     timestamptz not null default now(), -- 服务器收到的时间（断网补发时会比 at 晚）
  primary key (user_id, id)
);
create index if not exists activity_user_day_idx on activity (user_id, local_day);
create index if not exists activity_user_type_idx on activity (user_id, type, at);

-- ---------------------------------------------------------------------------
-- v0.5.0：方向可以先存着、以后再拆成路线
-- ---------------------------------------------------------------------------

alter table app_state add column if not exists saved_direction_title text;
alter table app_state add column if not exists saved_direction_at    timestamptz;

-- ---------------------------------------------------------------------------
-- v0.6.0：“做到了”页，计划外做成的事也记一笔
-- ---------------------------------------------------------------------------

-- 和上面几张列表表一样跟着快照存。只加了这张表，别的表不变
create table if not exists wins (
  user_id     bigint not null references users (id) on delete cascade,
  id          text not null,
  position    integer not null,
  title       text not null,
  day         date not null,          -- 属于哪一天：本地日期，凌晨 5 点前算前一天；可以补记昨天的
  created_at  timestamptz not null,   -- 记下的时间
  primary key (user_id, id)
);

-- 一次性的数据迁移做过没有（比如把旧的进展记录导入 activity）。表结构的变化不用记在这里：都写成了可以反复执行的语句
create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 整合 P1：陪跑事件（行动教练的每一轮），和任务快照分开存（说明见 src/coach/types.ts）
-- ---------------------------------------------------------------------------

-- 陪跑事件默认只存在用户自己的浏览器里；本人打开同步（coach_prefs.sync）之后才存到这里。
-- 只增不减：服务端只有插入（重复的 id 忽略，内容不一样的报告给前端），没有更新的接口；
-- 唯一的删除是本人在“清空当前档案”里选了删除账号里的陪跑记录。
-- 旧版本页面整份存快照（/api/state）碰不到这张表。轮次不单独存，由事件推出来。
create table if not exists coach_events (
  user_id         bigint not null references users (id) on delete cascade,
  id              text not null,                     -- 操作编号：前端生成，同一个账号里唯一
  round_id        text not null,                     -- 属于哪一轮
  seq             integer not null,                  -- 这一轮里的先后
  type            text not null,                     -- round_start、edit、self_report、round_end……
  at              timestamptz not null,              -- 发生的时间（钟表时间）
  utc_offset_min  smallint not null,                 -- 当时和 UTC 差几分钟
  tz              text,                              -- 当时浏览器的时区
  page            text not null,                     -- 哪个页面写的
  mono_ms         double precision not null,         -- 页面打开后经过的毫秒（单调时钟）
  source          text not null default 'app' check (source in ('app')),
  corrects        text,                              -- 更正的是哪一条
  data            jsonb,                             -- 只有短的枚举值和数字，没有标题、正文
  received_at     timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists coach_events_round_idx on coach_events (user_id, round_id, seq);

-- 每个账号的陪跑设置。sync：是否接收陪跑事件（默认不收）
create table if not exists coach_prefs (
  user_id     bigint primary key references users (id) on delete cascade,
  sync        boolean not null default false,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 整合 P5：陪跑里的 AI 建议，每个账号对“把哪些内容发到哪个模型服务”的持续许可（server/coachAi.ts）
-- ---------------------------------------------------------------------------

-- 模型连接是全站共用的（ai_connections），连接能用不等于本人同意发送。默认每次都问；
-- 本人选了“以后都直接发送”才在这里记一行，绑定当时的连接、实际地址（协议 + 主机 + 端口）、允许的字段和说明版本。
-- 连接换了、地址改了、版本升了就对不上，要重新问。撤回就删掉这一行。不随任务快照、不进备份。
create table if not exists coach_ai_consent (
  user_id     bigint not null references users (id) on delete cascade,
  purpose     text not null,                         -- coach：陪跑里的“给一步”“想三小步”“换个办法”
  conn_id     text not null,                         -- 当时的模型连接编号
  dest        text not null,                         -- 当时连接的实际地址
  fields      text not null,                         -- 允许发送的字段，逗号分隔：title,reason,current
  version     integer not null,                      -- 许可说明的版本
  granted_at  timestamptz not null default now(),
  primary key (user_id, purpose)
);
