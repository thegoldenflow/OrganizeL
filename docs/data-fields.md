# 统计用的数据：字段和行为记录（v0.4.0）

这一版不做统计界面，只把以后做统计需要的数据记全，重点是时间。以后想看的统计有四类：

| 统计 | 想回答的问题 |
|---|---|
| 完成节奏 | 每天、每周做完多少件？从记下到开始、到做完隔了多久？ |
| 预估 vs 实际 | 预计的分钟数和实际专注的时长差多少？哪类事总是低估？ |
| 时段规律 | 一天里几点开始、专注、做完得最多？哪个时段效率高？ |
| 卡住和精力 | 常在哪一步、因为什么卡住？卡住后做完了没有？精力什么时候变低，那天做了多少？ |

## 两份数据：快照和行为记录

| | 快照（AppState） | 行为记录（activity） |
|---|---|---|
| 是什么 | 现在是什么样 | 发生过什么 |
| 存在哪 | `app_state`、`tasks` 等 8 张表，前端整份存（`src/lib/sync.ts`） | `activity` 表，前端一条条追加（`src/lib/activity.ts` → `POST /api/activity`） |
| 撤销、换成别的窗口存的新版本 | 整份换掉，之后的改动没了 | 不动；撤销本身再追加一条 `undo` |
| 能不能改、删 | 每次保存都会改、删 | 只增不减。唯一例外：演示账号换演示数据时整份换掉 |
| 统计用它做什么 | 看“现在”（当前阶段、还没做完的事） | 算历史（每天做了多少、几点做的、卡在哪） |

所以统计历史一律从 `activity` 算。快照里新加的时间字段是方便界面直接用的“当前值”。

## 快照里新加的字段

都是可选字段，旧数据里没有就是空的（不补编）。

| 字段 | 什么时候记 | 用在哪类统计 |
|---|---|---|
| `Task.estimateMins` | 有预计文字时从里面读出确定的分钟数（`lib/dates.ts` 的 `estimateMinutes`）：“约 20 分钟”→20，“15–20 分钟”→18，“约 1 小时”→60；“分 2–3 次完成”读不出，不记。完成后反馈“有点吃力”只改给人看的 `estimate` 文字，不改这个数 | 预估 vs 实际 |
| `Task.startedAt` | 第一次开始做：AI 先帮我做、我来做、进简洁视图、点“卡住了”，哪个先算哪个，之后不改 | 完成节奏（记下 → 开始 → 做完） |
| `Task.bucketAt` | 放进现在这个分组的时间：记下、加入规划、移动、归档、恢复、重新规划时 | 完成节奏（在待整理里放了多久） |
| `Stage.startedAt` / `doneAt` | 阶段成为当前阶段、阶段做完时 | 完成节奏（一个阶段走了多久） |
| `Outcome.createdAt` | 第一次记下（发出去）时，之后不变；`at` 仍然是最近一次变化 | 等回复等了多久 |
| `AppState.energyAt` | 精力最近一次切换时 | 卡住和精力 |

原来就有的：`Task.createdAt`、`doneAt`、`actualMins`（只在打开“计时”时累计，界面上拿来校准同类事的预计时间，**意思没变**）、`planAt`；草稿的 `createdAt` / `updatedAt`。

数据格式版本 `STATE_VERSION` 从 5 升到 6，升级规则在 `src/data/seed.ts` 的 `upgradeState`。

### v0.5.0：先存着、以后再拆

| 字段 | 存在哪 | 说明 |
|---|---|---|
| `AppState.savedDirection` `{ title, savedAt }` | `app_state.saved_direction_title`、`saved_direction_at`（只加了这两列） | 写方向时点了“先存着，以后再拆”：只存这句话和存下的时间，不拟路线，现在的方向和路线都不动。以后点“拆解”、确认路线后，它成为近期方向，这里清空；“不要了”也清空。同一时间只存一个，再存一个就换掉 |

加进规划的事（在阶段里加一件、从待整理或稍后考虑移进来）不再马上拆步骤：**没有 `steps` 就是“还没拆”**，没有新字段。规划页上标“未拆”、行尾有“拆解”；成了当前行动时自动拆（和以前“用到时再拆”一样）。

`STATE_VERSION` 从 6 升到 7：只改版本号，旧数据里没有存着的方向，已经拆好的步骤原样保留。

### v0.6.0：“做到了”页，计划外做成的事也记一笔

| 字段 | 存在哪 | 说明 |
|---|---|---|
| `AppState.wins` `[{ id, title, day, createdAt }]` | 新表 `wins`（只加了这张表） | 计划外做成的事：没写进规划、待整理，做完了才记一笔。`day` 是属于哪一天（本地日期，凌晨 5 点换天），默认今天，也能补记昨天；`createdAt` 是记下的时间。可以删（记错了），删了就不在快照里了，`activity` 里留着 `win_added` 和 `win_removed` |

“做到了”页列的不只是 `wins`：做完的事项（按 `doneAt`）、维持安排里周期事项的“这次已做”、走完的阶段、收到积极回应的外部结果，都从快照现算（`src/state/done.ts`），没有另存一份。件数只数自己做成的（事项、周期事项、计划外的），阶段和好消息照样列出来，不算件数。

部署时还开着的旧页面不知道 `wins`，存的快照里没有这个字段：服务器这时不动 `wins` 表（`server/stateRepo.ts` 的 `ADDED_LATER`），不会把新页面记下的删掉。

`STATE_VERSION` 从 7 升到 8：旧数据补一个空的 `wins`。

## 行为记录（activity 表）

### 每条都有的列

| 列 | 说明 |
|---|---|
| `id` | 前端生成（`v-…`；演示历史是 `demo-…`；升级时导入的是 `import-…`）。同一个账号里重复的 id 只存一次，所以前端没确认收到就可以放心重发 |
| `at` | 发生的时间（UTC） |
| `tz` | 当时浏览器的时区，如 `Asia/Shanghai`、`America/Toronto`。导入的旧记录是空的 |
| `utc_offset_min` | 当时和 UTC 差几分钟（东八区 480，多伦多冬天 -300） |
| `local_day` | 属于哪一天：本地日期，**凌晨 5 点前算前一天**（熬夜做完的算在当天，和“今天到这里”的规则一样，见 `lib/dates.ts` 的 `dayOf`） |
| `type` | 记录的种类，见下表 |
| `task_id`、`stage_id` | 和哪件事、哪个阶段有关 |
| `data` | 每种记录自己的内容（jsonb）。和事项有关的记录都带当时的 `title`、`category`、`bucket`：事项改名或删掉了，统计也不用回头查 |
| `source` | `app` 用户操作产生的；`demo` 演示账号的模拟历史；`import` 升级时从旧数据导入的 |
| `received_at` | 服务器收到的时间（断网后补发的会比 `at` 晚很多） |

### 记录的种类

规则在 `src/state/activityRules.ts`（由操作前后的两份状态算出来）和几处界面代码（进出简洁视图、今天到这里、撤销、打开页面）。

| type | 什么时候 | data 里主要有什么 | 统计 |
|---|---|---|---|
| `app_opened` | 打开页面（每次加载一次） | `gapDays` 距上次打开几天、`energy` | 时段规律、使用频率 |
| `direction_set` | 写下或换了近期方向 | `title`、`kind`、`stages`、`movedToLater`、`replan`；拆的是先存着的方向时多 `fromSaved: true`、`savedAt`、`savedMins` 存了多久才拆 | 完成节奏 |
| `direction_saved` | 方向先存着、还没拆成路线（v0.5.0） | `title`、`hasRoute` 当时有没有正在走的路线、`replaced` 换掉了之前存着的哪一个 | 完成节奏（先存后拆隔多久） |
| `direction_dropped` | 存着的方向不要了（v0.5.0） | `title`、`savedAt`、`savedMins` | |
| `stage_started` / `stage_done` | 阶段成为当前 / 做完 | `title`；做完时有 `startedAt`、`stageMins` | 完成节奏 |
| `task_created` | 记下一件事、在阶段里加一件、重新规划生成的事 | `via`（`inbox` / `focus` 简洁视图里走神时记的 / `quick` 首页“直接开始一件事”建的临时事项 / `round` 本轮面板里记下的念头或缺的材料（后两个 v2 整合 P2）/ `plan` / `replan`）、`estimateMins`、`due`、`steps` 加进来时拆了几步（0 是先存着没拆，v0.5.0） | 完成节奏 |
| `task_moved` | 分组变了 | `from`、`to`、`via`（`manual` / `apply_all` 一键整理 / `unarchive` / `focus` / `replan`）；移进规划时带 `steps`（v0.5.0） | 完成节奏（拖延、放弃） |
| `focus_set` | 手动换了当前行动 | `from` 原来那件 | 卡住和精力（来回切换） |
| `due_set` | 改了期限 | `from`、`to` | 完成节奏 |
| `work_started` | 开始做：`via` 是 `ai` / `self` / `focus` / `stuck`（`stuck` 只在第一次接触时记）/ `round`（本轮面板，v2 整合 P2） | `first` 是不是第一次开始、`estimateMins`、`planned` 有没有约时间、`stepIndex` 从第几步开始 | 时段规律、完成节奏 |
| `focus_start` / `focus_end` | 进出简洁视图。**不管开没开“计时”都记**，只进统计，界面照旧不显示，也不拿来校准 | `session`；结束时 `secs` 真正停在这里的秒数（切走、锁屏不算）、`wallSecs` 总时长、`timerShown`、`stepsDone`、`captured` 记下几个念头、`endedBy`（`done` / `exit` / `stuck` / `leave` 关了页面 / `closed`） | 预估 vs 实际、时段规律 |
| `paused` | 草稿改到一半离开（同一位置只记一次） | `artifactId`、`where` | 完成节奏（中断） |
| `step_toggled` | 勾上或取消某一步 | `index`、`done`、`doneCount`、`total`、`via` | 卡住（卡在第几步） |
| `steps_set` | 步骤换了（用户改、AI 拆） | `count`、`by`、`via`（`break_down` 点了“拆解” / `set_steps` 自己写或改 / `set_focus` 等：成了当前行动时自动拆）；`first` 是不是第一次拆，第一次时 `waitMins` 从放进现在这个分组到拆隔了多久（v0.5.0） | 完成节奏（先存后拆隔多久） |
| `stuck` | 点“卡住了”选了原因（包括“容易分心”“太累了”；v2 整合 P2 起多一个 `missing` 缺少材料） | `reason`、`stepIndex` 卡在第几步、`stepsDone`、`stepsTotal`、`energy` 当时的精力 | 卡住和精力 |
| `unstuck` | 卡住后缩小的一步做完了、写好了开头 | `how`（`small_step` / `example`） | 卡住和精力 |
| `energy_set` | 精力切换 | `from`、`to`、`via`（`menu` / `assistant` / `stuck`） | 卡住和精力 |
| `artifact_drafted` / `artifact_adopted` | AI 写好草稿 / 采用 | `artifactId`、`reworking`、`use` | |
| `task_done` | 做完一件 | `via`（`complete` / `adopt`）、`estimateMins`、`timerMins`（打开计时时的分钟数）、`createdAt`、`startedAt`、`leadMins` 从记下到做完、`workMins` 从开始到做完、`steps`、`stepsDone`；维持安排里的周期事项带 `recurring: true`（状态不变） | 完成节奏、预估 vs 实际 |
| `feedback` | 做完后点“刚好 / 有点吃力 / 还有余力” | `level` | 预估 vs 实际 |
| `undo` | 撤销：`what` 是 `complete` 完成 / `plan` 约时间 / `rework` AI 补完 / `break_down` 拆解 / `direction_saved` 先存着 / `direction_dropped` 不要了（后三个 v0.5.0）/ `win_added` 记下计划外的事 / `win_removed` 删掉它（后两个 v0.6.0，带 `winId`） | | 统计完成数时要去掉被撤销的 |
| `plan_set` / `plan_started` / `plan_cancelled` | 约时间 / 到点（或提前）开始了 / 撤回约定 | `planAt`；开始时 `lateMins` 比约定晚几分钟（负数是提前） | 时段规律（约了几点、实际几点开始） |
| `outcome_added` / `outcome_updated` | 记下外部反馈 / 收到回复 | `status`；收到回复时 `waitedMins` | |
| `win_added` / `win_removed` | 在“做到了”页记下一件计划外做成的事 / 删掉记错的（v0.6.0） | `winId`、`title`、`day` 算在哪天；记下时 `late` 是不是补记的（记的是昨天的事），删掉时 `keptMins` 记下多久后删的 | 完成节奏（计划外做了多少） |
| `rest_decision` | 到了休息时间，选“今天到这里”或“还想做一点” | `decision` | 时段规律 |
| `timeline` | 只在升级时由服务器导入：旧的进展记录原样搬过来 | `kind`、`title`、`detail` | 只做参考 |

### 时区和“属于哪一天”

- 前端记录时带上浏览器的时区、和 UTC 的偏移、本地日期（凌晨 5 点换天）。换了时区（出差）也能按当时当地的钟点算。
- 按钟点统计时用 `at at time zone tz`，不要用服务器的时区（服务器是 UTC）。
- 导入的旧记录没有时区：`tz` 是空的，`local_day` 按环境变量 `IMPORT_TZ`（默认 `UTC`）算。统计这类记录时，用用户现在的时区从 `at` 重新算：`at at time zone coalesce(tz, '用户现在的时区')`。

### 撤销和多窗口

- 撤销完成：快照回到完成前，`activity` 里那条 `task_done` 还在，后面多一条 `undo`（`what = complete`）。统计完成数时去掉“后面 30 分钟内有同一件事的 `undo`”的 `task_done`（撤销只能在刚完成时点）。
- 两个窗口同时改、一个被换成另一个的版本：快照里这一边的改动没了，但这一边已经发出去的行为记录都在。
- 断网：记录先存在本机的待发队列（`localStorage`，键里带账号），连上后补发；服务器按 id 去重。

## 陪跑事件（coach_events 表，整合 P1）

行动教练的每一轮单独记，和快照、行为记录都分开（类型见 `src/coach/types.ts`，推算见 `src/coach/rounds.ts`）：

- **默认只在浏览器里**：每个页面写自己的一段（`<本机键>-coach-seg-<页面编号>`），读时合并、按操作编号去重。账号本人在“档案与数据”打开同步后，才存进 `coach_events`；同步设置在 `coach_prefs`。演示账号和本机档案不上传。
- **一条事件**：操作编号 `id`、所属轮次 `round_id`、轮内先后 `seq`、类型 `type`、钟表时间 `at` 和 `utc_offset_min`、页面编号 `page` 和页面内的单调时钟 `mono_ms`、更正目标 `corrects`、`data`（只有短的枚举值和数字，不存标题、正文）。
- **类型**：`round_start`（带任务编号、入口、规划分类快照、训练分类及来源）、`help_request`、`help_reason`、`hint_shown`、`edit`（第一次有效编辑）、`paste`、`self_report`（明确说动手了）、`ai_draft`、`task_complete`、`complete_undo`、`round_end`（`completed` / `left` / `interrupted`，`why` 写原因）、`category_fix`。
- **P2 本轮面板加的**（`src/coach/actions.ts` 的 `planBegin`、`planEvent`、`planFinish`）：
  - `round_start` 多了 `entry`：`round` 已有的事打开本轮面板、`quick` 首页直接开始；`mode` 起步方式（`quiet` / `nudge` / `direct` / `self` / `guide`）；`effort` 自评启动难度（选填）；续做时 `parent` 原来那一轮、`resume: true`（续做不算新的一次开始，不进训练）。
  - `round_end` 多了两种结束：`ended` 本人点“结束本轮”、`parked` 点“稍后继续”；以及 `activeMs` 这一轮的专注毫秒（不算暂停、切到后台）、`burden` 提示量评价（`ok` / `many` / `few`，和完成后的难度反馈分开）、`note` 有没有给下次留话、`queued` 有没有放进稍后做。留话的文字不在这里。
  - 新类型：`mode_set` 同一轮换了方式、`pause` / `unpause`、`self_step` 写了自拟的第一步（不记文字，不算动手）、`try_start` 限时尝试（`minutes`、`reason`，十分钟、三十秒，和五分钟观察分开）、`quiet_set` 本轮安静、`away` 切到后台又回来（`ms`；第一次动手前切走过的轮次不进训练）。`hint_shown` 的 `kind` 多了 `direct`、`guide`、`resume`。
  - 服务器（`server/coachCheck.ts`）对 `note`、`queued`、`resume`、`sync`、`on` 只收真假，对 `activeMs`、`minutes`、`ms` 只收非负数字。
- **P3 回顾里的更正**（`src/coach/recorder.ts` 的 `review`；推算在 `src/coach/rounds.ts`，标签在 `src/coach/labels.ts`）：都排在这一轮所有事件之后（`seq` 2000000），这一轮结束后照样算进去，原来的事件一条不改。
  - `outcome_fix {answer}`：前五分钟动手了吗（`detected` 按记录 / `yes` / `no` / `unsure`），`corrects` 指向被更正的上一版；`fix_undo`（`corrects` 指向被撤销的那次）回到上一个有效版本。
  - `burden_fix {burden}`：改提示量（`ok` / `many` / `few` / `none` 改回未评价）。`learn_set {use}`：撤回（`false`）或重新纳入（`true`）学习。
  - `hint_planned {kind, ms}`：计划在开始后第 `ms` 毫秒提示（P4 的自适应才会写）。计划不算曝光，只有 `hint_shown` 算。
  - 服务器对 `answer`、`burden`、`mode`、`effort`、`status`、`entry`、`scope` 只收列出的取值（调试案例 18）。
- **三项标签不存，每次从全部轮次重新算**：本轮启动（五分钟内含第 300 秒、没追加求助）、提示前启动（早于任何实际提示和求助）、下次自主（紧挨着的下一轮同类事在七天内含整七天、前 20 秒不含 20 秒、求助前动手）。没证据、不确定、中断、续做、稍后继续、观察中途暂停或切走、撤回的轮次没有标签，并切断下次自主的关联。规则对照 V2 的 `policy.js`。
- **七天回顾的两种日界**：“做到了”按任务日（`dayOf`，凌晨 5 点换天）；启动轮次按 `round_start` 的 `offsetMin` 算当时所在时区的自然日，没有偏移量的不归日（不拿现在的时区去猜）。
- **P4 自适应陪跑**（`src/coach/adaptive.ts`、`model.ts`、`bandit.ts`、`autopilot.ts`，逐行移植 V2 的 `policy.js`、`model.js`、`bandit.js`）：
  - `round_start.mode` 多了 `auto`。开始时写 `decision`（决策快照）：方案编号 `arm`（0–9，十个方案编号固定）、首选 `best`、帮助上限 `cap`（0 / 2 / 4 / 5）、同类有效记录数 `n`、`nNext`、`nBurden`、理由代码 `reason`（`cap0` / `too_much` / `fast` / `more` / `cold` / `ranked` / `explore` / `fallback`）、情境 `period`（时段）和 `effort`（自评启动难度，没填是 `unknown`）、当时对选中方案的预测 `pStart`、`pNext`、`pBurden` 和不确定度 `unc`、探索概率 `eps`、随机数 `draw`（探索时才有）、`explored`、版本 `policy`、`model`、`version`。快照只读，回看“为什么这样提示”用它。
  - 有等待时间的方案同时写 `hint_planned {kind, ms}`（计划提示，不算曝光）；真正显示时写一条固定编号的 `hint_shown`（每轮最多一次）。关掉自适应、换成固定方式时写 `plan_cancel`，之后不补发。
  - 模型不存，每次从轮次重建；只用自适应开始、有快照的轮次学习，前五分钟暂停或切走过的不学习，“本轮安静”算“提示太多”。模型算不出来时这一轮用固定起点，快照版本记成 `fallback`，不学习。
  - 设置在本机（`coach-settings`）：`autoOk` 看过说明并启用、`cap` 帮助上限、`explore` 随机探索（默认关）。
- **P5 陪跑里的 AI 建议**（`src/coach/ai.ts`、`server/coachAi.ts`）：
  - 新类型 `ai_suggest {ask, result}`：请过一次 AI 建议。`ask` 是 `step`（一步）/ `steps`（三小步）/ `stuck`（针对卡点），`result` 是 `ok` 或失败原因（`offline` / `timeout` / `down` / `stale` / `required` / `bad` / `not_ready` / `off` / `cancelled`）。不记标题和建议原文；不算动手证据、不算提示曝光（`Round.aiSuggest` 只计拿到过几次）。服务器对 `ask`、`result` 只收列出的取值。
  - AI 给的建议本身存在本机会话里（`session.ai`：一步、三小步、针对哪个卡点换的办法、来自哪个服务），不进任务、不上传；本人确认“写进步骤清单”才写回 `Task.steps`。
  - 本机设置 `aiOff`：关掉陪跑里的 AI 建议（不影响许可）。
- **P6 群体参考和扩展策略**（`src/coach/cohort.ts`、`bandit.ts` 的 `daily`、`model.ts` 的 `trackChange`）：
  - `decision` 多了：`pooled`（选中方案的估计里混进了群体参考）、`poolW` / `poolWN` / `poolWB`（本轮启动、下次自主、提示负担三项各自的群体权重）、`people`（贡献人数）、`exp0`–`exp9`（各专家的占比，键里的数字是专家偏好的方案）、`pkg`（当时导入着的群体包指纹，`c1-` 或 `c2-` 加 8 位十六进制；没有群体包就没有这个键）、`prefix`（`pool_wait` 暂停群体参考、`mismatch` 群体预测和近期表现不符）和 `poolWait`（暂停还剩几次）；扩展策略另有复核摘要 `chFrom`（原方案）、`chTo`（核对通过的新方案，没通过就没有这个键）、`chAge`（复核了几轮）、`chW`（临时估计的权重）、`chCand` / `chNeed` / `chGotW` / `chGotN`（候选、需要的新成功次数、提名后的新成功和新次数）。
  - `reason` 多了 `pooled`、`pool_experts`、`pool_miss`、`pool_back`、`pool_retry`、`follow`、`keep`、`recheck`、`search_uncovered`、`search_new`、`change_search`、`change_to`；`policy` 多了 `contextual.3`（主线拿到带匹配度的群体参考）和 `contextual.8`（扩展策略）。服务器对这些键只收数字、真假或列出的取值，指纹按格式收。
  - 复核状态（轨迹、复核、冷却）和群体匹配用的“最近八条标签”都在重建出来的模型里，不存。
  - 本机设置 `policy`：`main`（默认）或 `ext`。
- **P6 群体包和档案码只在本机**（`src/coach/cohortStore.ts`）：`<本机键>-cohort` 是导入的群体包（`{v, importedAt, model}`；`model` 是 `cohort.1` 或 `cohort.2`：贡献档案码 `donors`、按“类别/方案”的三项（平滑后的比例, 贡献人数）`cells`、`cohort.2` 另有按行为分的专家 `experts`）；`<本机键>-cohort-donor` 是本档案的随机档案码（第一次导出摘要时才生成）。都不上传、不进快照；“停用并移除”删掉群体包，清空当前档案时两个都删。本人导出的摘要（`contribution.1`：档案码和每个单元的（成功次数, 次数））只下载到本机。
- **P6 研究记录只在本机**（`<本机键>-research`，`src/research/store.ts`）：`pairs`（配对练习：分配 `assignment`、A 和 B 两轮的开始时刻、状态、事件 `{kind, ms}`、结果、缺失原因）、`trial`（十六天计划：登记时刻、材料轮换、帮助上限、锁定的策略和模型 `lock`、群体快照 `prior`、计划自己的练习模型、分组、十二轮的状态和事件）、`pausedNew`（暂停新入组）。和陪跑事件分开存，日常模型读不到；不上传、不进快照；清空当前档案时删掉。写的文字不存。导出走白名单（`checkExport`）：配对导出 `{schema: 1, exportedAt, pairs}`，验证记录 `{schema: 1, exportedAt, trial}`（只有相对时刻，没有模型）。
- **本轮面板的文字只在本机**（`<本机键>-round`，`src/coach/session.ts`）：正在进行的这一轮（方式、计时、随手写、自拟的第一步、缺什么）、稍后做队列（任务编号、续做说明）、每件事的草稿和给下次的留话。不进快照、不进行为记录、不上传，换设备看不到；清空当前档案时一起删。
- **和行为记录的关系**：原来的 `work_started` 仍然记在 activity 里，含义是“接触”；陪跑事件不从 activity 推出来，旧的接触记录不会变成训练样本。
- **只增不减**：没有更新接口；唯一的删除是本人在“清空当前档案”里选了“账号里的”。

## 约定和到点提醒（整合 P5）

- **约定仍在每件事自己的 `Task.planAt` 上**（原版字段，随快照同步；`planEventId` 是这次约定在进展里的那条记录，每次约好、改约都换一个；`planCal` 是生成日历文件时约的时间）。P5 起换当前行动不再清掉任何一件的约定，多件事可以同时有约定。行为记录照旧：`plan_set`（`rebook`、`from`、`leadMins`）、`plan_cancelled`、`plan_started`（`lateMins`）。
- **提醒过没有只记在这台设备上**（`<本机键>-plan-remind`，`src/lib/remind.ts`），不进快照、不上传：
  - `told`：修订号（`任务编号:planEventId`）→ 提醒的时刻。同一版约定在这台设备上最多提醒一次；两周前的记录自动丢掉。
  - `booked`：任务编号 → 最近一次在这台设备上约的情况（`id` 约定编号、`at`、`tz` 时区、`offsetMin` 当时和 UTC 差几分钟、`rev` 在这台设备上第几次约）。显示仍按现在所在地的钟点。
  - `off`：关掉了到点提醒。
- 统计“约了之后有没有按时开始”仍用行为记录里的 `plan_set` / `plan_started`；提醒有没有弹出不进行为记录。

## AI 建议的发送许可（coach_ai_consent 表，整合 P5）

- 每个账号、每种用途一行（现在只有 `coach`）：`conn_id` 当时的模型连接、`dest` 当时连接的实际地址（协议 + 主机 + 端口）、`fields` 允许发送的字段（`title,reason,current`）、`version` 许可说明的版本、`granted_at`。
- 只有本人选了“以后都直接发送”才有这一行；“改回每次询问”删掉它。连接换了、地址改了、版本升了就对不上，等于没有许可。
- 不随任务快照同步，不进备份（P7 的备份文件里也没有）；模型连接本身仍在 `ai_connections`（全站共用，见 `server/ai/README.md`）。

## 备份、恢复和离线副本（整合 P7）

- **备份文件**（`src/backup/format.ts`，本人在“档案与数据 → 备份与恢复”下载到自己的设备，不上传）：`{app: "nextstep", kind: "backup", schema: 1, id, exportedAt, stateVersion, note, contains, excludes, profiles}`。`id` 是这份备份的随机编号；`note`、`contains`、`excludes` 写给人看（含什么、不含什么、没有加密、不是研究摘要）。每个档案 `{name, source: {scope: account | local, id}, data}`，`data` 里：
  - `state` 任务快照（原样，恢复时按字段白名单重拼、升级到当前版本；`null` 表示还没存过任务）
  - `coach` 陪跑事件（和 `coach_events` 同一套检查，演示来源的整份拒收）
  - `round` 本轮草稿和稍后做（`session` 进行中的那一轮恢复时不搬，写的内容转成这件事的草稿）
  - `settings` 陪跑设置（**不含** `syncFrom`、`includeEarlier`：同步到账号的许可不继承；`aiOff`、上限这类收紧照旧）
  - `cohort`、`donor` 群体包和档案码（群体包再校验一次；档案码跟着记录走，防止同一个人被汇总两次）
  - `research` 研究记录（结束的轮次恢复时按事件重新计分；没做完的配对两轮记 `cancelled`，原因 `restored`；十六天计划停止，`trial.restored = true`；分配原样，不重抽；计划自己的练习模型清空）
  - `remind` 约定提醒记录（恢复时已经到点的约定也记进 `told`，换设备不再提醒）
  - `activity` 本机档案的行为记录（`activity-local`；账号的行为记录在服务器上，不进备份）
  - 不进备份：密码、AI 连接和 Key、`coach_ai_consent`、通知权限、`acked`（哪些事件存进了账号）、个人模型（恢复后从事件重建）
- **恢复时补的事件**：没结束的轮次补一条 `round_end {status: "interrupted", why: "restore"}`，编号 `轮次编号:end`（和关页面后补写的同一种写法），不用于个人学习。
- **本机键**：
  - `nextstep-local-restores`：导入批次 `imports`（`batch` 批次编号、`file` 备份编号、`at`、`mode` 是 `new` 或 `overwrite`、`profiles` 每个档案的来源 `from`、`scope` 和恢复成的新编号 `to`、名字）和覆盖时留下的旧副本 `retired`（旧编号 `id`、名字、时间、批次、换成了哪个编号 `by`）。同一份备份（`file`）恢复过、目标档案还在，就不再恢复。不放进档案目录（旧版本页面重写目录时会丢掉不认识的字段）。
  - `<本机键>-backup-at`：这个身份上次导出备份的时间（只用来显示“上次备份”）。
  - `<本机键>-coach-seg-restore`：恢复写进去的陪跑记录（一段标成已关闭的段，第一次打开这个档案时并进页面自己的那一段）。
  - `nextstep-file-path`：单文件版本上次从哪个位置打开（换了位置先提示）。
  - `nextstep-offline-off`：本人删掉了离线副本（之后不再注册）。
- **覆盖当前本机档案**：新内容写到一个新的档案编号下，档案目录里把当前档案换成新编号（名字不变），旧编号的数据原封不动留着，记在 `retired` 里；“退回到这份”把目录换回旧编号，覆盖后的那份也留作旧副本。
- **离线副本**（`dist/sw.js`，`src/pwa/swSource.ts` 生成）：缓存名 `nextstep-shell-<版本>`，只存页面、脚本、样式、图标和清单；`/api/` 一律不缓存，任务和记录照旧在浏览器存储里。
- **单文件版本**（`dist-single/NextStep.html`）：数据存在浏览器给本机文件的那块存储里（Chrome、Edge 里同一个浏览器的本机文件共用一块；有的浏览器按文件位置分开），键和网页版一样。

## 旧数据和演示数据

- **旧数据不编造。** 升级时（`server/migrate.ts` 的 `importHistory`，只做一次，记在 `schema_migrations`）：每条旧的进展记录导入为 `timeline`；每件事的创建时间导入为 `task_created`，做完的事的完成时间导入为 `task_done`；都标 `source = import`。前端读到版本 5 的快照时，只把读得出确定分钟数的预计文字补成 `estimateMins`，开始时间、移动时间、阶段起止都留空，从升级之后开始记。
- **演示账号有 3 周的模拟历史**（`src/data/demoHistory.ts`，`source = demo`）。固定的随机种子，日期跟着今天走。演示账号第一次打开、切演示场景、重置演示、数据格式升级时，整份换成新的。里面放了几条规律，方便演示统计：工作日每天 2–3 件、周日基本不做；求职和学习的实际用时约是预计的 1.5 倍、生活类约 1.2 倍；上午做完的最多、下午最容易卡住；每周有一天精力偏低（那天的卡住原因是“太累了”）；约好第二天早上做的，开始时间常常晚一些。最近 6 天和演示快照里的故事一一对应。

## 以后做统计：查询示例

下面的 SQL 都在演示账号的模拟历史上跑过。`$1` 是账号 id，`$2` 是用户现在的时区（给没有时区的导入记录用）。

```sql
-- 完成节奏：每天做完多少（去掉被撤销的；周期事项单独数）
select d.local_day,
       count(*) filter (where not coalesce((d.data->>'recurring')::boolean, false)) as done,
       count(*) filter (where (d.data->>'recurring')::boolean) as routine
  from activity d
 where d.user_id = $1 and d.type = 'task_done'
   and not exists (select 1 from activity u
                    where u.user_id = d.user_id and u.type = 'undo' and u.data->>'what' = 'complete'
                      and u.task_id = d.task_id and u.at >= d.at and u.at < d.at + interval '30 minutes')
 group by 1 order by 1;

-- 完成节奏：从记下到做完、从开始到做完（中位数，分钟）
select data->>'category' as category, count(*) as n,
       percentile_cont(0.5) within group (order by (data->>'leadMins')::int) as lead_median,
       percentile_cont(0.5) within group (order by (data->>'workMins')::int) as work_median
  from activity where user_id = $1 and type = 'task_done' and data ? 'leadMins'
 group by 1;

-- 预估 vs 实际：专注时长 / 预计分钟数，按类别取中位数（大于 1 是低估）
with focus as (
  select task_id, sum((data->>'secs')::int) / 60.0 as focus_mins
    from activity where user_id = $1 and type = 'focus_end' group by 1
)
select d.data->>'category' as category, count(*) as n,
       percentile_cont(0.5) within group (order by f.focus_mins / (d.data->>'estimateMins')::numeric) as median_ratio
  from activity d join focus f on f.task_id = d.task_id
 where d.user_id = $1 and d.type = 'task_done' and d.data ? 'estimateMins'
 group by 1;

-- 时段规律：按本地钟点数开始、做完、卡住、专注分钟
select extract(hour from at at time zone coalesce(tz, $2))::int as hour,
       count(*) filter (where type = 'work_started') as started,
       count(*) filter (where type = 'task_done') as done,
       count(*) filter (where type = 'stuck') as stuck,
       round(coalesce(sum((data->>'secs')::int) filter (where type = 'focus_end'), 0) / 60.0) as focus_mins
  from activity where user_id = $1
 group by 1 order by 1;

-- 卡住：原因、平均卡在第几步、后来做完了几次
select s.data->>'reason' as reason, count(*) as times,
       round(avg((s.data->>'stepIndex')::int), 1) as avg_step,
       count(*) filter (where exists (select 1 from activity d
                                       where d.user_id = s.user_id and d.type = 'task_done'
                                         and d.task_id = s.task_id and d.at > s.at)) as later_done
  from activity s where s.user_id = $1 and s.type = 'stuck'
 group by 1 order by 2 desc;

-- 精力：哪天调低过，那天做完多少
select local_day,
       bool_or(type = 'energy_set' and data->>'to' = 'low') as went_low,
       count(*) filter (where type = 'task_done' and not coalesce((data->>'recurring')::boolean, false)) as done
  from activity where user_id = $1
 group by 1 order by 1;
```

## 还没记、或者记不准的

- **“我来做”里的实际用时**：这个视图不计时，只知道开始（`work_started`）和做完（`task_done`）的时间，`workMins` 是上限，不是专注时长。只有在简洁视图里做的事有准确的专注时长。
- **在别的地方做的事**（比如手机上直接去交了电费，回来点完成）：只有完成时间。
- **AI 写草稿那段**：只记了生成和采用的时间，用户改草稿用了多久没记（改草稿时每敲一个字都会存一次，记下来太多）。
- **导入的旧记录**：没有时区；旧的进展记录是中文标题，没有拆成结构化的种类。
