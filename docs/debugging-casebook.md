# 调试案例集

每个案例按同一个顺序写：现象 → 怎么查的 → 根因 → 怎么修 → 怎么证明 → 经验。重点放在排查过程：当时有哪些猜测，各自用什么实验证实或推翻。

---

## 案例 1：数据库重启一次，后端进程就退出了，再也不恢复

- 日期：2026-12-19
- 分支：`feat/postgres`，提交 `3037548`（接入 PostgreSQL，修复包含在内）
- 相关代码：`server/db.ts`（连接池）、`src/lib/sync.ts`（前端保存和重试）

### 现象

给 NextStep 接上 PostgreSQL 之后做断线测试：停掉数据库 → 在“待整理”里加一条 → 页面提示“暂时没存进数据库，改动先留在本机，会自动重试” → 再把数据库启动起来。

预期是 5 秒内重试成功，提示“数据库连上了，改动都已存好”。等了 7 秒，页面上没有这条提示。

### 怎么查的

1. **猜测：提示出现过，只是已经消失了。**
   查 `src/components/Layout.tsx:322`，提示 3.2 秒后自动消失（`toast.undo ? 8000 : 3200`），而我等了 7 秒才去找。这个猜测说得通，但还解释不了另一件事：用 psql 查那条事项时，命令报了错。

2. **干扰项：psql 报 `ERROR:  invalid byte sequence for encoding "UTF8": 0xb2`。**
   这是我的检查命令出的问题，不是应用的问题：在 Git Bash 里把中文写进 `-c "... like '测试断线%'"`，传给 psql.exe 时不是 UTF-8 编码。改成不带中文的查询（`order by created_at desc limit 1`）就不报错了。记下来是因为它差点把注意力引到“数据库编码设错了”上。

3. **猜测：重试根本没成功，后端出了问题。**
   直接请求 `curl http://localhost:8787/api/health`，没有任何响应：连接被拒绝，后端进程已经不在了。

4. **看后端日志。** `npm run dev` 的输出里，`[api]` 那一路有：

   ```
   node:events:497
         throw er; // Unhandled 'error' event
         ^
   error: terminating connection due to administrator command
       at parseErrorMessage (...\pg-protocol\dist\parser.js:306:11)
       ...
   Emitted 'error' event on BoundPool instance at:
       at Client.idleListener (...\pg-pool\index.js:62:10)
   ...
   Failed running 'server/index.ts'. Waiting for file changes before restarting...
   ```

   `[web]` 那一路每 5 秒一条 `http proxy error: /api/state` 和 `AggregateError [ECONNREFUSED]`。说明前端的重试一直在跑，只是后端已经没了，Vite 代理连不上。

   日志里还有一条更早的 `ReferenceError: storage is not defined`（`Layout.tsx:82`）。那是改 `Layout.tsx` 时两处编辑只生效了一处、热更新正好跑在中间造成的，下一处编辑生效后就没了，和这次的问题无关。

5. **为什么会抛到 pool 上？** 关键是 `Client.idleListener`：
   - `pg_ctl stop -m fast` 会给每条连接发 `terminating connection due to administrator command`（SQLSTATE 57P01）。
   - 正在执行查询的连接，错误会让那次查询的 Promise reject，由 Express 的错误处理接住。
   - 闲在池子里的连接没有查询可以 reject。pg-pool 给闲置连接挂了 `idleListener`，把错误转成 pool 上的 `'error'` 事件。
   - Node 里没人监听的 `'error'` 事件会直接抛出，整个进程退出。

6. **为什么没有自动重启？** `node --watch` 只在文件变化时重启。进程崩了之后它打印 `Waiting for file changes before restarting...`，然后一直等着。

### 根因

`server/db.ts` 里的 `pg.Pool` 没有注册 `'error'` 监听。数据库一重启，闲置连接收到的错误变成没人处理的 `'error'` 事件，Node 进程直接退出。

### 怎么修

在 `server/db.ts` 给连接池加监听，只记一条日志：

```ts
pool.on('error', (err) => {
  console.warn(`[db] 一条空闲连接断开了（${err.message}），下次查询会重新连接`)
})
```

pg-pool 收到错误后会自己把那条坏连接从池子里移掉，下一次查询会新建连接，不需要别的处理。

### 怎么证明

注意：改完 `db.ts`，`node --watch` 因为文件变了把后端重启了，所以紧接着那次“重试成功”不能算证据，它是重启带来的。要证明修好了，得在不重启后端的情况下再断一次：

1. 再停一次数据库：`/api/health` 返回 **500**（进程还活着，只是查不了库）。修之前这里是连接被拒绝。
2. 启动数据库：`/api/health` 返回 **200** `{"ok":true}`；日志里的 `Restarting 'server/index.ts'` 还是只有改文件时那 1 次。
3. 在页面上用 MutationObserver 把出现过的提示都记下来，再走一遍“停库 → 加一条 → 启库”：

   ```
   21:29:52 记下了，在下面的列表里
   21:29:53 暂时没存进数据库，改动先留在本机，会自动重试
   21:29:58 数据库连上了，改动都已存好
   ```

   失败到恢复正好隔了一个重试间隔（5 秒）。数据库里 `app_state.revision` 变成 5，新加的那条在 `tasks` 表里。

### 经验

- **node-postgres 的 Pool 一定要监听 `'error'`。** 这是它文档里写明的要求，最容易漏。只要数据库会重启、断网、被运维踢连接，没有监听的服务迟早会崩。
- **测失败路径，要真的让依赖挂掉。** 只停后端测不出这个问题；停数据库，问题才出现。
- **验证要排除“修复动作本身”的影响。** 这次改文件会触发自动重启，第一次看到的“恢复正常”其实是重启的效果。必须在修好的进程上再复现一次原来的场景，才能算证明。
- **“前端在重试”和“后端活着”是两件事。** 前端提示和重试都正常，不代表后端没事。直接请求健康检查接口、看后端日志，比盯着页面提示更快找到问题。

---

## 案例 2：`npm run db:start` 报端口已被占用，可端口检查明明是空的

- 日期：2026-12-19
- 分支：`feat/postgres`（加入 Docker 数据库配置的那个提交）
- 相关代码：`compose.yaml`、`.env.example`

### 现象

第一次 `npm run db:start`（`docker compose up -d --wait`），容器建好了，启动时失败：

```
Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint nextstep-db (...): Bind for 127.0.0.1:5433 failed: port is already allocated
```

奇怪的是，启动前刚查过 5433：`Get-NetTCPConnection -LocalPort 5433 -State Listen` 返回 0 条，没人在用。

### 怎么查的

1. **猜测：本机直接安装的 PostgreSQL 占着。** 不对：它的服务是 Disabled，而且端口是 5432。
2. **注意报错的来源：`Error response from daemon` 和 `port is already allocated`。** 这是 Docker 自己记的端口分配，不是操作系统层面的“端口被占用”（那种报错一般是 `bind: address already in use`）。所以先查别的容器：

   ```
   docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}} | {{.Ports}}'
   ```

   找到 `imaging-ops-copilot-postgres-1 | postgres:16-alpine | Up 39 seconds (healthy) | 127.0.0.1:5433->5432/tcp`。

3. **为什么之前的检查是空的？** 注意 `Up 39 seconds`：这个容器是刚刚才启动的。查端口的时候 Docker Desktop 还没运行，是我为了这次启动才把它打开的；它一启动，就把别的项目设了自动重启的容器一起拉了起来，5433 才被占上。再查主机端口，`127.0.0.1:5433` 已经在 Listen 了。

### 根因

另一个项目的 Postgres 容器发布在 `127.0.0.1:5433`，Docker Desktop 启动时自动把它拉起来了。之前的端口检查发生在 Docker Desktop 启动之前，看到的不是之后的状态。

### 怎么修

不动别的项目的容器，NextStep 换一个端口：`compose.yaml` 改成 `127.0.0.1:5440:5432`，`.env.example`（和本机的 `.env`）的 `DATABASE_URL` 改成 `localhost:5440`。换之前确认过：`docker ps -a` 的发布端口里没有 5440，主机上也没有进程监听 5440。

### 怎么证明

`npm run db:start` 输出 `Container nextstep-db Healthy`，`docker ps` 显示 `127.0.0.1:5440->5432/tcp`。`npm run dev` 的后端日志是 `[db] 已连接 localhost:5440/nextstep，表已就绪`，页面侧栏显示“数据存在 PostgreSQL”。

### 经验

- **`port is already allocated` 先查 `docker ps -a`。** 这是 Docker 的报错，占端口的多半是另一个容器（包括已停止、设了自动重启的）。
- **检查环境要在“它最终会处于的状态”下做。** 启动 Docker Desktop 本身就会改变端口占用；该在引擎起来之后再查端口。
- **开发用的端口别选常见值的邻居。** 5433、5434 是大家给第二个 Postgres 的常用端口，最容易撞。

---

## 案例 3：什么文件都没改，`node --watch` 却把后端重启了一次（根因未确定）

- 日期：2026-12-20
- 分支：`feat/postgres`，在 `988bd13` 上观察到；根因没修，`dev:api` 加了 `--watch-preserve-output`（和本案例同一个提交）
- 相关代码：`package.json` 的 `dev:api`（`node --watch --env-file-if-exists=.env server/index.ts`）、`src/lib/sync.ts`（保存失败后的重试）
- 环境：Windows 10，Node v22.22.1，后端和 Vite 从前一天 16:45 起一直开着

### 现象

隔了一天回来试应用。在“现在”页点“我来做”，勾第 1 步、第 2 步。勾第 2 步时页面弹出“暂时没存进数据库，改动先留在本机，会自动重试”。

- 浏览器网络记录：`GET /api/state → 200`，`PUT /api/state → 200`，下一条 `PUT /api/state → 502 Bad Gateway`。
- 终端（`npm run dev`）只剩几行：

  ```
  Restarting 'server/index.ts'
  [web] 19:57:52 [vite] http proxy error: /api/state
  [web] AggregateError [ECONNREFUSED]:
  [api] [db] 已连接 localhost:5440/nextstep，表已就绪
  [api] [api] http://localhost:8787
  ```

- 后端子进程的创建时间是 `19:57:51.775`：它正好在两次保存之间被重启了，第二次保存撞上了“旧进程已退出、新进程还没监听端口”的空档。

数据没有丢：5 秒后前端自动重试成功，`app_state.revision` 变成 3，`steps_done` 是 `[0, 1]`。

### 怎么查的

1. **先读 `node --watch` 的源码，弄清“什么会触发重启”。** 下载 v22.22.1 的 `lib/internal/main/watch_mode.js` 和 `lib/internal/watch_mode/files_watcher.js`：
   - 只有 `fs.watch` 报告的事件路径落在 `#filteredFiles` 里才会重启（`files_watcher.js` 的 `#onChange`）。`#filteredFiles` 是子进程加载过的模块，加上 `--env-file` 指定的文件。
   - 因为过滤了 `.env`，`filterFile` 会对 `dirname('.env')`，也就是**整个仓库根目录**开一个递归监听。
   - 重启前会先输出清屏符（除非加 `--watch-preserve-output`），所以重启之前的日志全被清掉了。这也是终端里只剩几行的原因。

2. **猜测 1：某个被监听的文件真的被改了。** 写脚本把仓库里 9677 个文件和目录（含 `node_modules`，不含 `.git`）的 `mtime`、`ctime`、`birthtime` 都扫一遍，找 19:50–20:10 之间的：**0 条**。
   - 先验证这把尺子：在 Windows 上 Node 的 `ctime` 是 NTFS 的 ChangeTime。对一个探针文件 `attrib +r`，`ctime` 跟着变、`mtime` 不变。所以“只改了属性或权限”也逃不过这次扫描。
   - 结论：推翻。没有任何文件的内容或元数据在那段时间变过。

3. **猜测 2：每次保存都会触发重启。** 另开一个递归 `fs.watch` 监听仓库根目录，记下所有原始事件，然后在页面上取消再勾选第 2 步（两次 PUT）。结果 revision 4、5 都存进去了，后端 PID 没变，监听脚本**一个事件都没收到**。推翻，而且复现不了。

4. **猜测 3：“读文件”也会触发。** 读文件会更新访问时间（atime），Windows 的目录监听可以订阅这类变化（`FILE_NOTIFY_CHANGE_LAST_ACCESS`）。
   - `fsutil behavior query disablelastaccess` 显示 `2 (System Managed, Disabled)`，但探针实验里 `cat` 一下 atime 就变了，说明这台机器上 atime 确实会更新。
   - 把 19:57 这一分钟 atime 落在里面的文件按秒分组，正好能看出“谁在什么时候读了什么”：
     - 19:57:13，10 个我在前几次会话里读过的文件（`README.md`、`compose.yaml`、`src/*.tsx`……）。
     - 19:57:31，`index.html`，是 Vite 在给刚打开的页面送文件。
     - 19:57:51–52，`.env`、`package.json`、`server/*.ts` 和 238 个 `node_modules` 文件。
   - 关键对比：`.env`（.917）、`package.json`（.954）、`server/index.ts`（.954）都晚于新进程创建时间 .775，是新进程启动时读的，是重启的**结果**，不是原因。重启前那几秒，没有任何外部读取。
   - 直接实验：只读一次 `server/db.ts`，atime 变成 `20:03:24.329`，但监听脚本 35 秒内没有任何事件，后端也没重启。
   - 变体：会不会是 NTFS 把 atime 延迟写盘时才发通知？用 `Write-VolumeCache -DriveLetter D` 强制刷盘，仍然没有事件、没有重启。
   - 结论：按现有实验推翻。

5. **补查覆盖面：被监听的文件会不会在仓库外面？** 按 `node --watch` 的方式（IPC 加 `WATCH_REPORT_DEPENDENCIES=1`）启动一份后端（`PORT=0`），收集它上报的依赖：167 个，全在仓库里，剩下的只有 `node:fs` 这类内置模块和一个 `null`（`filterFile` 会跳过）。所以第 2 步的扫描已经覆盖了所有可能的触发源。

6. **查已知问题。** 搜索 Node 的 issue，没找到完全对得上的。最接近的是 [nodejs/node#52721](https://github.com/nodejs/node/issues/52721)（重启没走防抖）。

### 根因

**未确定。** 能确定的是：`node --watch` 在 19:57:51.5 左右收到了一个落在被监听文件上的事件，而那段时间没有任何被监听文件的内容、属性或创建时间发生变化。还没验证的方向：不改时间戳的通知（比如安全描述符变化，或杀毒、索引程序打开文件），以及 Windows 递归监听本身的异常通知。

### 怎么修

根因没修（还不知道是什么）。前端已有的处理接住了这次失败：保存失败就把改动留在本机，5 秒后重试成功，数据没丢。

改了一处，为的是下次能留下证据：`package.json` 的 `dev:api` 加上 `--watch-preserve-output`，重启时不再清屏，重启前的日志会留在终端里。

如果再遇到，同时开一个递归 `fs.watch` 监听仓库根目录、记录原始事件（`fs.watch(root, { recursive: true })`，把事件类型和文件名带时间写进日志），就能看到是哪个路径触发的。

### 怎么证明

这次证明的是“影响可控”，不是“修好了”：

- 重试后 `revision` 3、`steps_done [0, 1]`。
- 接着做完整流程：做完任务、在“待整理”记一条“本地测试：明天去取快递”（`due` 识别成 2026-12-21）、精力改成偏低。数据库 `revision` 到 10，内容全部对得上。
- 清空浏览器 localStorage 再刷新，页面从数据库恢复成同样的状态。
- 之后后端 PID 一直是 13296，没有再重启。

### 经验

- **工具会销毁证据。** `node --watch` 默认在重启时清屏，正好把最需要的日志清掉了。开发服务器要保留输出（`--watch-preserve-output`）。
- **`--env-file` 加 `--watch` 会递归监听整个当前目录**（Node 22.22 源码里如此）。只是“读源码确认行为”这一步，就把猜测范围从“任何东西”缩到了“被监听文件上的事件”。
- **先校准尺子再量。** 用探针文件确认 `ctime` 能反映属性变化、atime 在这台机器上确实会更新，之后“0 条”和“没有事件”才有分量。
- **atime 加进程创建时间，可以区分原因和结果。** 同一秒里读文件的，有可能是触发者，也有可能是重启后的新进程；精确到毫秒和进程创建时间一比，就分开了。
- **知道什么时候停。** 6 个实验都没复现，影响是一次能自动恢复的保存失败。这时候该做的是留好记录和下次能抓到证据的手段，而不是继续猜着改。

---

## 案例 4：新手导览“看起来坏了”：背景不暗，气泡半透明，还像被卡片盖住

- 日期：2026-12-20
- 分支：`feat/guided-tour`（新手导览，driver.js）
- 相关代码：`src/lib/tour.ts`、`src/components/TourHand.tsx`、`src/index.css` 里的导览样式

### 现象

在 Claude 桌面应用的浏览器面板里点“带我走一遍”，导览出来了（气泡上写着“首页只放一件事”“1 / 7”），可是：

- 背景几乎没变暗；
- 气泡发灰、半透明；
- 下面“有期限的事”那张卡片的字透过气泡显示出来，看起来像气泡被卡片盖住了。

### 怎么查的

1. **猜测 1：层级（z-index）不对，气泡被页面盖住了。** 用脚本读气泡和遮罩的计算样式：气泡 `z-index: 1000000000`，遮罩 `z-index: 10000`，都挂在 `body` 下，`position: fixed`。层级没问题。推翻。

2. **关键数据：透明度停在半路。** 同一次读到遮罩 `opacity: 0.114118`、气泡 `opacity: 0.538236`。driver.js 的淡入动画（`animate-fade-in`，0.4 秒）早该结束了，这两个值说明动画卡在中间。“被卡片盖住”其实是气泡半透明，透出了后面的字。

3. **猜测 2：动画被反复重启。** 用 `getAnimations()` 看遮罩上的动画：`playState: running`，`currentTime: 94`；等 800 毫秒再读，**还是 94**。动画没有重启，是时间根本没走。

4. **为什么时间不走？** `tabs_context` 显示 “The Browser pane is currently hidden”：浏览器面板没有显示在屏幕上（当时会话也没在任何窗口里打开），页面按后台页运行。后台页的动画时间轴会暂停或被大幅节流。再量一次 `requestAnimationFrame`：一帧要等 **604 毫秒**（正常约 16 毫秒）。

5. **顺带解释了两件怪事：**
   - 导览开始前要等两帧，在这种页面上要等 1 秒多，所以点完“新手引导”2 秒内读不到导览；
   - 导览结束后把焦点交给主按钮也要等两帧。第一次检查时焦点还在 `body`，等 3 秒再看才到“接着改”上。

### 根因

不是应用的问题：浏览器面板隐藏，页面成了后台页，CSS 动画和 `requestAnimationFrame` 几乎停住，淡入停在了半透明。用户在看得见的窗口里打开，0.4 秒就淡入完了。

### 怎么修

应用不用改。验证方法改了：截图前用调试脚本把动画直接跳到结束（有限次的 `finish()`，无限循环的小手设 `currentTime = 850`，停在“按下去”那一帧），看的就是动画播完的样子：

```js
document.getAnimations().forEach((a) => {
  try { if (a.effect?.getTiming().iterations === Infinity) a.currentTime = 850; else a.finish() } catch {}
})
```

### 怎么证明

跳到结束后：遮罩 `opacity` 为 1，遮罩路径 `opacity: 0.6`，气泡 `opacity` 为 1。截图里页面压暗、行动卡被照亮、气泡完整不透明。之后桌面和手机尺寸都完整走了 7 步：前进、后退、跨页（“现在”和“待整理”之间来回切）、Esc 退出、最后一步“知道了”都正常，数据库 `revision` 前后都是 15，导览没改任何数据。

### 经验

- **先确认“看见的”是不是终态。** 透明度停在 0.11、0.54 这种不整的数，就是动画停在半路的信号。
- **`getAnimations()` 加 `currentTime` 隔一会儿读两次**，能马上分清“动画被反复重启”和“时间轴不走”。
- **后台页不能拿来判断动画和时序。** 截图前确认面板看得见；看不见时，把动画跳到结束再截。量一次 `requestAnimationFrame` 的间隔，就知道这个页面的时间准不准。
- **“被盖住”不一定是层级问题。** 先看透明度：半透明的东西也会“透出”后面的内容。

---

## 案例 5：新注册的账号 id 是 8，可库里一共才 3 个账号

- 日期：2026-12-21
- 分支：`feat/accounts`，提交 `f7e8603`（多账号，修复包含在内）
- 相关代码：`server/accounts.ts` 的 `ensureDemoUser`、`server/migrate.ts` 的 `prepareDatabase`、`server/schema.sql` 的 `users.id`（`bigint generated always as identity`）

### 现象

在迁移测试库 `nextstep_migtest` 上用接口测注册：迁移出来的账号是 1，演示账号是 2，接着用邀请码注册 `newbie`，返回的却是：

```
register (code typed lowercase, no dashes): {"user":{"id":8,"username":"newbie","isDemo":false}} 200
```

库里只有 3 个账号，id 3 到 7 都不存在。功能上没错（id 本来就不保证连续），但“每次都跳号”说明有什么东西在反复白白占用 id。

### 怎么查的

identity 列背后是一个序列（`users_id_seq`）。序列的特点是：取了号就不还，事务回滚也不还。所以问题变成：在这之前，有哪些语句向 `users` 插过行（或者试图插过）？

1. **猜测一：注册时用户名重复的那次失败插入占了一个号。** 测试里确实有一步故意用已存在的用户名注册（返回 409 “这个用户名已经有人用了”）。`insert` 先取号、再检查唯一索引，冲突时报 23505 回滚，号不还。这能解释 1 个，解释不了 5 个。
2. **猜测二：每次启动都在占号。** `prepareDatabase()` 每次都会执行 `ensureDemoUser`，当时写的是：

   ```sql
   insert into users (username, is_demo) values ('demo', true) on conflict do nothing
   ```

   演示账号已经存在时它什么都不插，但 `on conflict do nothing` 也是先取号再发现冲突。服务启动和 `admin.ts` 的每条命令都会调用 `prepareDatabase()`。

   按时间顺序数一遍：第一次启动建了 1（迁移账号）和 2（演示账号）；之后 `admin.ts set-password`、`admin.ts users`、第二次启动、`admin.ts invite` 四次调用各占一个号（3、4、5、6）；重名注册失败占 7；`newbie` 拿到 8。和现象完全对上。

3. **做实验确认**（在另一个测试库 `nextstep_migtest2` 上）：

   ```
   seq before: 2
   after 2 startups (new ensureDemoUser): 2
   after 1 old-style 'on conflict do nothing': 3
   ```

   换成新写法后连续两次调用，序列不动；手动执行一次旧写法，序列加 1，表里却没有多出行。

### 根因

`insert ... on conflict do nothing` 在检测冲突之前就已经从序列取了值。它适合“偶尔可能冲突”的插入；放在“每次启动都执行、几乎每次都冲突”的地方，每执行一次就浪费一个 id。

### 怎么修

`ensureDemoUser` 改成先判断再插，已经有演示账号时根本不执行插入，也就不取号：

```sql
insert into users (username, is_demo)
select $1, true where not exists (select 1 from users where is_demo)
```

两个进程同时启动时，`prepareDatabase()` 整个在事务里并先拿 `pg_advisory_xact_lock`，不会两个都判断“不存在”再各插一条；万一真有，`users_one_demo_key`（`is_demo` 上的部分唯一索引）也会挡住第二条。

注册时用户名重复占掉的那个号没有处理：那是真实的插入尝试，跳一个号无所谓。

### 怎么证明

上面第 3 步的实验：新写法调用两次序列不变（2 → 2），旧写法调用一次序列加 1（2 → 3）。

### 经验

- **序列/identity 的号取了就不还**：失败的插入、回滚的事务、`on conflict do nothing` 都会占号。id 跳号本身不是 bug，但“规律地跳”值得查，往往说明有语句在反复做无用功。
- **数清楚“谁碰过它”**：把测试过程中每一次可能插入的调用按顺序列出来，和缺的号逐个对上，比猜更快。
- **“幂等的初始化”优先写成先判断再插**（`insert ... select ... where not exists`），而不是靠冲突兜底；冲突兜底留给真正的并发竞争。

---

## 案例 6：验证时的两个坑：后台命令里的变量丢了，“刷新”其实没刷新

- 日期：2026-12-21
- 分支：`feat/accounts`（只影响验证过程，代码没改）

### 现象

1. 用旧版后端读一份“迁移前”的数据做对照，命令大致是：

   ```bash
   S=暂存目录 && mkdir -p "$S" && DATABASE_URL=... node old/server/index.ts > "$S/old-server.log" 2>&1 &
   sleep 4; curl -s -o "$S/before.json" ... ; cat "$S/old-server.log"
   ```

   输出 `cat: /old-server.log: No such file or directory`，而 `wc -c "$S/before.json"` 显示的路径是 `/before.json`，文件写到了根目录。之后 `kill %1` 也没停掉旧后端，8797 端口还在监听。

2. 浏览器验证“数据来自数据库，不是本机副本”：先 `localStorage.clear()`，再导航到当前地址 `http://localhost:5183/#inbox`，页面上数据还在，看起来通过了。但紧接着读 `localStorage`，结果是空数组：登录后的启动流程一定会写本机副本，空的说明页面根本没重新加载。

### 怎么查的

1. `/old-server.log` 说明 `$S` 是空的。整行是 `A && B && C &`：`&` 作用于整个 `&&` 链，整个链在一个子 shell 里后台运行，`S=...` 的赋值只在子 shell 里生效，后面的 `curl`、`cat` 在父 shell 里看到的 `$S` 是空的。`kill %1` 杀掉的是子 shell，不是它启动的 `node`。用 `netstat -ano` 找到监听 8797 的 PID，`tasklist` 确认是 `node.exe`，按 PID 停掉。
2. 导航到和当前地址只差（甚至完全相同的）`#hash` 的 URL，浏览器只做同文档跳转，不重新加载。用 `location.reload()` 真正刷新，再看 `performance.getEntriesByType('navigation')[0].type` 是 `"reload"`，`localStorage` 里重新出现 `nextstep-u2-v1` 等键，页面数据仍在：这次才证明数据来自数据库。

### 根因

1. shell 的 `&` 优先级低于 `&&`，变量赋值连同整个链进了后台子 shell。
2. 只改 hash 的导航不会重新加载页面。

### 怎么修

1. 变量单独一行赋值，后台只放要后台跑的那一条命令，并用 `$!` 记下 PID：`S=...; mkdir -p "$S"; node ... & PID=$!`。
2. 要验证“刷新后还在”，用 `location.reload()`（或换一个查询参数），并检查导航类型确实是 `reload`。

### 怎么证明

改写后 `before.json` 写进了暂存目录，旧后端按 `$!` 记下的 PID 能正常停掉；`location.reload()` 之后导航类型为 `reload`，清空的本机存储被启动流程重新写入，页面数据来自数据库。

### 经验

- **验证结果和预期“好得可疑”时，再看一眼旁证。** 这次是本机存储为空这个矛盾暴露了“没刷新”。
- **后台命令只放一条**，需要的变量在前面单独赋值；停进程用 PID，不用作业号。

---

## 案例 7：Gemini 的“限流”“过载”测试每条要多等 6 秒，别家都不到 1 秒

- 日期：2026-12-21
- 分支：`feat/ai-keys`，提交 `06b4a6c`（AI 模型连接，修复包含在内）
- 相关代码：`server/ai/adapters/gemini.ts`（`retryOptions`、`INTERACTION_RETRIES`）、`server/ai/dev/fakeProviders.ts`（假厂商）、`server/ai/ai.test.ts`

### 现象

`npm run test:ai` 44 项全部通过，但总共跑了 35 秒。按耗时排序：

```
30299 ms  错误翻译成中文（整组）
 7201 ms  gemini · rate → rate_limit
 6576 ms  gemini · quota → quota
 6293 ms  gemini · down → overloaded
  968 ms  anthropic · rate → rate_limit
```

同样是 429 / 503，Anthropic、OpenAI、DeepSeek 每条不到 1 秒，Gemini 每条 6～7 秒。线上真遇到限流时，用户在“试一试”里要干等。

### 怎么查的

1. **先缩小范围。** 慢的只有 Gemini，而且只在 429 / 503 这几类“可以重试”的错误上慢；Key 无效（不重试的 400）就不慢。猜测：Gemini 的 SDK 在自己重试，而且等得比别家久。
2. **猜测：Gemini SDK 不看我们给的 `retry-after-ms: 0`。** 假服务器给所有错误响应都加了 `retry-after-ms: 0`，Anthropic 和 OpenAI 的 SDK 会照着立刻重试。去读 `@google/genai` 3.12.0 的打包代码（`node_modules/@google/genai/dist/index.mjs`），发现它里面有**两套**请求客户端：
   - 老的 `ApiClient`（`models.list` 走它）：代码里有 `DEFAULT_RETRY_ATTEMPTS = 5`、初始等 1 秒、最长 60 秒；
   - 新的 Interactions 客户端（`interactions.create` 走它）：默认 `strategy: "attempt-count-backoff"`、`maxRetries: 4`、初始 500 毫秒、最长 8 秒、总共最多 30 秒，重试码 `["408", "409", "429", "5XX"]`，没有读 `Retry-After` 的逻辑。
3. **用实验数请求次数，而不是只看代码。** 写了个小脚本：用假服务器和会被限流的 Key（`rate-…`），分别调一次 `models.list` 和 `interactions.create`，数假服务器收到几次请求：

   ```
   默认设置   models.list         1 次请求    44 ms
   默认设置   interactions.create 5 次请求  6969 ms
   ```

   结果和第 2 步读代码时的推断**只对了一半**：`interactions.create` 确实首次 + 重试 4 次、按退避等了近 7 秒；但 `models.list` 根本没重试，代码里那个“5 次”默认并没有生效（只在传了 `retryOptions` 时才用，这是从实验结果推出来的，没再细读代码确认）。所以每条测试里慢的是“对话”那一步，不是“测试连接”。
4. **为什么没被拖到 30 秒？** 超时测试用的是 `slow-` Key（不回应），由我们自己的 `AbortController` 在 0.8 秒时取消；生产环境里也有 20 / 60 秒的总截止时间兜底，所以只是“慢”，不会“卡死”。

### 根因

`@google/genai` 的 Interactions 客户端默认重试 4 次、按自己的指数退避等（最多 30 秒），不看服务器给的 `Retry-After`；另外两个 SDK 我们设的是重试 1 次。适配器里没改 Gemini 的默认值，限流、过载时“对话”要等完这些退避。

### 怎么修

在 `server/ai/adapters/gemini.ts` 里把两套客户端的重试都明确设成和其他家一样的 1 次（`SDK_RETRIES`）。`models.list` 原来不重试，现在也重试 1 次，和别家一致：

```ts
httpOptions: { baseUrl, timeout, retryOptions: { attempts: 1 + SDK_RETRIES, initialDelay: 0.5, maxDelay: 2 } }
// interactions.create 的第二个参数：
{ signal, retries: { strategy: 'attempt-count-backoff', maxRetries: SDK_RETRIES,
  backoff: { initialInterval: 500, maxInterval: 2000, exponent: 2, maxElapsedTime: 10_000 }, retryConnectionErrors: false } }
```

### 怎么证明

- 同一个计数脚本，换成修好后的设置：`models.list` 2 次请求 602 ms，`interactions.create` 2 次请求 435 ms（都是首次 + 重试 1 次）。
- 重跑 `npm run test:ai`：44 项通过，总耗时 35.6 秒 → 23.7 秒；Gemini 的三项各 1.3～1.6 秒，和别家同一个量级。剩下的时间主要是 4 项超时测试（每项约 1.7 秒）和第一次加载 SDK。

### 经验

- **测试全绿也要看耗时。** 某一家明显慢，往往说明它的行为和别家不一样（这里是重试），测试只是没断言时间而已。
- **读代码得出的推断要用实验核对。** 读代码时以为两套客户端都会重试 5 次，一数请求才发现只有一套会。假服务器把收到的每个请求记下来，数一下次数就能分清。
- **同一个 SDK 里可能有两套客户端。** `@google/genai` 的 `models.*` 和 `interactions.*` 的重试配置、错误类型都不一样（前者抛 `ApiError`，响应原文塞在 `message` 里；后者抛 `AuthenticationError` 等，原文在 `body` 里），配置和错误处理要分别照顾到。
- **重试次数要和总截止时间一起设计。** 自己有截止时间时，SDK 重试得太多只会把时间花在等待上，用户看到的还是超时。

---

## 案例 8：升级到多账号后，自己的 jason 账号里还是演示任务

- 日期：2026-12-21
- 分支：`feat/guest-account`（演示账号改名为 guest、密码 guest 的代码改动和本案例同一个提交）；线上数据的处理是在服务器上直接执行的 SQL，不在 git 里
- 相关代码：`server/migrate.ts`（单用户 → 多账号的迁移）、v0.1.0 的 `src/lib/sync.ts`（库是空的时候存第一版）、`src/data/seed.ts`（演示数据，`pastAt` 按浏览器本地日期算时间）

### 现象

v0.2.0 上线，现有数据按约定迁移到了 `jason` 账号。登录 `jason` 后，待整理里是“整理一下电脑桌面”“交这个月的电费”“示例岗位 B 的内推快截止了”这些演示事项，全部事项 20 件。而设计是：演示数据只在演示账号里，自己的账号从空白开始。

### 怎么查的

1. **先确认是不是“演示数据本身”，而不是长得像。** 在线上库里列出 `jason` 的事项 id：`t-browse t-roles t-project … i-bill i-desk`，正好是 `seed.ts` 里写死的 22 个 id；进展 `e1`–`e6`、对话 `m1`–`m3` 也是 seed 里的 id。用户自己加的事，id 是 `uid()` 生成的（`t-mxx…-0` 这种），一条都没有。结论：就是演示数据。
2. **看它被改过几次。** `app_state.revision` 是 3。除了 seed 的 3 条对话，多了 2 条助手消息，时间相隔 1 秒：“好，今天只推进一小步”和“状态回来了”，就是把精力切到“偏低”又马上切回。所以第 2、3 版是一次随手点击，不是真实使用。
3. **第 1 版从哪来？时间对不上。** seed 用 `pastAt(天数, 时, 分)` 按浏览器的本地日期算时间，第一条对话 `m1` 是 `pastAt(0, 8, 50)`，库里存的是 `2026-12-20 13:50 UTC`。这说明生成这份数据的浏览器当时是 UTC-5 的 12 月 20 日。可网站是 12-21 21:30 UTC 才上线的：如果是线上第一个访客的浏览器生成的，日期应该是 12-21。
   - 猜测 A：v0.1.0 的同步逻辑在库为空时，把浏览器里的副本（没有就新建演示数据）存成第一版。这条逻辑确实存在（`if (res.status === 204) return await adopt(local, null)`），但新域名的 localStorage 是空的，只会现建一份 12-21 的演示数据，解释不了 12-20。
   - 猜测 B：第一版不是浏览器存的，是部署时导进去的。翻首次部署会话留下的记录：数据是“用本机后端的 `GET /api/state` 导出……经服务器应用自己的 `PUT /api/state`（`baseRevision: null`）导入”。本机开发库里一直是 12-20 生成的演示数据。日期对上了，猜测 B 成立。
4. **为什么迁移时没发现。** 问“现有数据归到哪个账号”时，我把它描述成“单用户时代的方向、事项、进展”，没先看内容；部署时看到 revision 只有 3、方向还是演示那句“找到合适的软件／AI 工程师岗位”，也没有停下来说。迁移代码本身按设计工作：逐表核对和 `legacy_*` 完全一致。

### 根因

线上“现有数据”从来不是真实数据：首次部署时把本机开发库（里面是演示数据）原样导进了线上，之后只有一次随手点击。多账号迁移按约定把它整份搬进了 `jason`，于是自己的账号里出现了演示任务。迁移代码没有 bug，问题出在迁移之前没有核实“要迁的是什么”。

### 怎么修

用户决定：演示数据只放在演示账号里，演示账号改成用户名 `guest`、密码 `guest`（公开的）；`jason` 是自己用的，清成空白。

1. **清空 jason（线上直接执行 SQL）。** 先核对 `jason` 自迁移后没被动过：`revision` 仍是 3，6 张表和 `legacy_*` 逐行比较（`to_jsonb(行) - 'user_id'` 做 `except`）两个方向差异都是 0。然后在一个事务里：
   - 只在 `revision` 仍是 3 时才动（期间有人改过就报错放弃）；
   - 删掉 `jason` 在 6 张列表表里的行；
   - `app_state` 写成和前端 `emptyState()` 一样的空白状态，**`revision` 加 1** 而不是删掉这一行。原因：浏览器里开着的旧页面基于第 3 版，如果直接删掉 `app_state`，服务端会当成“从没存过”（revision 0）接受任何保存，旧页面一保存就把演示数据又写回去；加 1 之后它再保存会收到 409，换成空白的这一版。
2. **演示账号改名为 guest、密码 guest（代码）。** `DEMO_USERNAME` 改为 `guest`，新增 `DEMO_PASSWORD`；启动时把 v0.2.0 的 `demo` 改名为 `guest`（已有普通账号叫 guest 就不动，免得撞名启动失败）；`/login` 对演示账号只认 `guest`，而且不计失败次数（密码公开，没有“猜”的问题，也不会因为别人输错 10 次把大家都挡在外面）；`guest` 和 `demo` 都不让注册；登录页写明用户名和密码。演示账号第一次打开时照旧放入一份新的演示数据，日期按当天算。

### 怎么证明

- 清空后：`jason` 的 `revision` 为 4，`direction_title` 为空串，6 张表 0 行；`legacy_tasks` 仍是 22 行（备份还在）。在应用容器里直接调用服务端的 `readState(1)`，返回 `{"version":5,"scenario":"normal","energy":"normal","direction":{"title":"","horizon":""},"adjustCondition":"",…,"tasks":[],…,"revision":4}`，和新注册账号的空白状态一样，前端首页会请用户写近期方向。
- 演示账号：本机测试库里 `guest`/`guest` 和 `Guest`/`guest` 都能登录；密码错返回“演示账号的密码是 guest”；连续输错 12 次后用对的密码仍能登录；注册 `GUEST`、`demo` 被拒；`set-password guest` 被拒。把演示账号名手动改回 `demo` 再启动，被改成 `guest`，序列没有多占号；已有普通账号叫 `guest` 时启动不报错、两个账号都不动。浏览器里用登录表单输 `guest`/`guest` 进入，看到演示数据和“演示数据”菜单。

### 经验

- **迁移前先看要迁的是什么。** 行数和结构对上只说明“搬得对”，不说明“该搬”。这次只要看一眼事项 id（seed 的固定 id）或 revision（只有 3），就能在迁移前发现这是一份演示数据。
- **数据的时间戳是线索。** 演示数据按“浏览器的今天”生成，时间落在上线前一天，直接指向“不是线上生成的”，顺着去查部署记录就找到了来源。
- **清空数据时不要删“版本号那一行”。** 有乐观锁的系统里，删掉版本记录等于把锁也删了，开着的旧页面能把旧数据写回来；把内容清空、版本号加 1，旧页面才会被挡住。
- **公开的密码不要算进防猜测的失败次数**，否则任何人输错几次就能把大家挡在门外。

---

## 案例 9：导入旧历史时默认按北京时间分天，可用户其实在多伦多

- 日期：2026-12-21
- 分支：`feat/data-fields`（v0.4.0，统计用的数据；修复和功能是同一个提交）
- 相关代码：`server/migrate.ts` 的 `importHistory`（升级时把旧进展记录导入 `activity`）、`src/lib/dates.ts` 的 `dayOf` / `timeZone`、`src/lib/activity.ts` 的 `stamp`

### 现象

在浏览器里实际操作一遍之后，到测试库里看新写进 `activity` 的记录：

```
    bj    |    day     |       tz        | off  |     type
 09:16:14 | 2026-12-21 | America/Toronto | -300 | app_opened
 09:16:25 | 2026-12-21 | America/Toronto | -300 | work_started
```

浏览器报的时区是 `America/Toronto`，和 UTC 差 -300 分钟。而同一个库里升级时导入的旧记录，`local_day` 是按代码里的默认值 `Asia/Shanghai` 算的。同一个人的新旧记录，分天用的时区差了 13 个小时。

### 怎么查的

1. **先怀疑是内置浏览器自己模拟了一个时区**（浏览器面板是 Claude 应用里的，不一定跟系统走）。对照页面上能看到的东西：顶部日期是“12月21日 · 周一”，问候语是“晚上好”；同一时刻服务器的 UTC 时间是 12-22 01:16，北京时间是 12-22 早上 09:16。页面认为是 21 日晚上，只有在西五区才对得上。但这只说明浏览器在西五区，还分不清是模拟的还是真的。
2. **查这台电脑的系统时区**：`(Get-TimeZone).Id` 返回 `Eastern Standard Time`；`ls --time-style=full-iso` 列出的文件时间也是 `-0500`。浏览器和系统一致，说明不是模拟，用户就在多伦多时区。
3. **回头看假设是从哪来的。** 问用户时区怎么处理时，我写的第三个选项是“只存 UTC，统计时按北京时间算”。我默认用户在东八区，依据只有“界面是中文”。用户选了“存时区”，新记录没问题（时区从浏览器取）。但旧数据没有时区可取，写导入时我又顺手写了 `IMPORT_TZ ?? 'Asia/Shanghai'`，落回了同一个没核实的假设。
4. **量一下影响有多大。** 在本机开发库上（只读）把 31 条旧时间（7 条进展、22 个创建时间、2 个完成时间）分别按北京时间和多伦多时间、凌晨 5 点换天算日期：12 条落在不同的日子。按 UTC 算和按多伦多算，这批数据里 0 条不同。这是凑巧：这批记录没有一条落在多伦多凌晨 0–5 点。
5. **为什么单元测试没发现。** `test/fields.test.ts` 开头自己设了 `process.env.TZ = 'Asia/Shanghai'`，测的是“给定时区，换天规则对不对”，正好绕开了“时区该取什么”这个问题。

### 根因

把“界面是中文”当成了“用户在东八区”，并写成了导入旧数据时的默认时区。新记录不受影响，因为时区从浏览器取。旧记录本来就不知道时区，代码却假装知道。

### 怎么修

- `importHistory` 的默认时区改成 `UTC`，意思是“不知道”。环境变量 `IMPORT_TZ` 留着，需要时可以指定。导入的记录 `tz` 留空，`source = 'import'`，看得出是猜的。
- `docs/data-fields.md` 写明：统计时遇到 `tz` 为空的导入记录，按用户现在的时区从 `at` 重新算日期和钟点（`at at time zone coalesce(tz, $2)`），不要直接信 `local_day`。
- 生产的 compose 文件没有传 `IMPORT_TZ`，线上就用默认的 UTC。线上的旧历史只有大约一天（`jason` 被清空后的使用记录，演示账号升级时会整份换掉），影响很小，所以没有为它改 compose 文件。

### 怎么证明

- 重建一份本机库的副本，用改好的代码启动，日志是“按 UTC 分天：进展记录 7 条、事项创建 22 条、完成 2 条”，导入的 31 条 `tz` 都是空的。
- 浏览器里新产生的记录带着 `America/Toronto`、`-300`。多伦多 12-21 晚上 20:16 的操作记在 `2026-12-21`；如果按北京时间算，会是 12-22。
- `npm run test:db` 里导入测试显式设了 `IMPORT_TZ=Asia/Shanghai`，验证的是换天规则本身，仍然通过。

### 经验

- **不要从界面语言推断时区。** 需要时区就从设备上取；取不到就明说不知道，把假设做成可配置的，并让数据看得出这是猜的（这里是 `tz` 为空）。
- **在真实环境里跑一遍，比单元测试更容易暴露假设。** 单元测试里的时区是我自己设的，测不出“设成什么才对”。
- **问用户的选项里藏着的假设，也会漏进代码。** 选项里写了“按北京时间”，导入代码就跟着写了北京时间。

---

## 案例 10：每点开一次“卡住了”，就多记一次“开始做”

- 日期：2026-12-21
- 分支：`feat/data-fields`（同一个提交）
- 相关代码：`src/state/store.tsx` 的 `startNow` / `setStuckFor`、`src/state/activityRules.ts` 的 `start_work` 规则

### 现象

浏览器里的操作是：点“我来做” → 勾一步 → 点“卡住了”选“太累了” → 再点“卡住了”选“容易分心” → 在简洁视图里做完。`activity` 里，这件事 20 秒内有 4 条 `work_started`：`self`、`stuck`、`stuck`、`focus`。按设计，“开始做”应该是开始一段工作；点开“卡住了”面板不算。照这样记，以后统计“每天开始了几次”“几点开始做事”都会被虚增。

### 怎么查的

1. **对照操作和记录的时间。** 两条 `via: stuck` 的时间正好是两次点开“卡住了”面板的时刻（09:16:32、09:16:42），不是选原因的时刻。
2. **顺着代码找是谁派发的。** `setStuckFor(id)` 调 `startNow(id, 'stuck')`，`startNow` 派发 `start_work`。`startNow` 原来的用途是“开始做了，之前约的时间作废”，它把点开卡住面板也算“现在在做”（代码注释：“卡住了也是现在在做”）。我给它加记录时直接复用了它，于是每次点开都记一条。
3. **为什么测试没发现。** `test/fields.test.ts` 对每个操作只派发一次，测的是“记了没有、字段对不对”，没有测“同一个操作重复做”。

### 根因

复用了一个语义更宽的钩子。`startNow` 表示“约定该作废了”，触发的场合比“开始一段工作”多。

### 怎么修

`activityRules.ts` 里，`via` 是 `stuck`、并且这件事已经开始过时，不记 `work_started`。第一次接触这件事时仍然记一条，`startedAt` 照常设。卡住本身由 `stuck` 记录。

### 怎么证明

- 新增测试：已经开始过的事，再来一次 `start_work`（`via: 'stuck'`）不产生记录；从没开始过的事，记一条 `first: true`。`npm test` 22 项通过。
- 同一段操作的其他记录（`stuck`、`focus_start`、`focus_end`、`task_done`）和修之前一致。

### 经验

- **把统计事件挂到已有的钩子上之前，先列出这个钩子的所有触发路径**，看每一条是不是都符合这个事件的定义。
- **用真实的点击流程看一遍原始记录**，重复和缺漏一眼就能看出来。单元测试只覆盖了我想到的那一次调用。

## 案例 11：上线 v0.4.0 后“密码失效了”，其实是外层密码前一晚连改了两次

- 日期：2026-12-22
- 分支：`fix/caddy-password-backup`（同一个提交里修了脚本）
- 相关：`deploy/set-password.sh`；服务器上的 `/etc/caddy/Caddyfile`、Caddy 访问日志 `/var/log/caddy/nextstep.access.log`、`/var/log/auth.log`

### 现象

v0.4.0 上线（12-22 04:44 UTC）以后，用户说“密码失效了”：打开网站时浏览器弹出登录框，填完一直被拒。

### 怎么查的

“密码”可能指四样东西：外层 Caddy 的共用密码、应用里的账号密码、`.env` 里的数据库密码、`AI_MASTER_KEY`。整个排查只读，比较时只输出“相同 / 不同”，不打印密码，也不打印哈希。

1. **假设：部署改了密码。**
   - 比较 v0.3.1 和 v0.4.0 的代码：登录、账号、compose 文件都没改。
   - 比较部署前的数据库备份和现在的库：每个账号的 `password_hash` 都一样。
   - 比较 `.env` 和切换前的备份：除了 `IMAGE_TAG` 那一行，其他行完全一样。
   - 结论：部署没动任何密码，假设不成立。
2. **是哪一层拒绝的？** 看 Caddy 的访问日志。通过了外层认证的请求会记下 `user_id`；被外层拒绝的请求是 401，没有 `user_id`。最近几次带 `Authorization` 头的请求（05:53、06:01）都是外层回的 401，根本没到应用。所以出问题的是外层密码，不是应用账号。
3. **假设：服务器上的外层密码最近变过。**
   - 把带认证头的请求按时间排：
     - 22:12 旧密码能进。
     - 22:27 连续三次 401，22:28 进去了，一直用到 00:30。
     - 01:42 起又全是 401。**第一次失败在部署前三个小时**，和部署无关。
   - Caddy 正在用的配置（admin API `localhost:2019/config/`）里的哈希和 Caddyfile 里的一样（只比了摘要）。
   - Caddyfile 最后一次修改是 12-21 22:21:10，之后 Caddy 没有重载过。
   - 结论：从 22:21 到现在，服务器只认一个密码，就是 22:28 能进去的那个。假设不成立。
4. **假设：换了设备或浏览器。** 看访问日志里的 User-Agent：成功的 51 次和失败的 11 次全是同一台电脑上的同一个 Chrome，假设不成立。05:53 起换过网络，但网络和认证无关。
5. **22:21 那次密码是怎么改的？** 查 `auth.log`：
   - 改密码脚本在 22:20:50 和 22:21:10 **跑了两次**。每次之前都有一次新的 SSH 登录，`TTY=pts/0`，是在终端里手动输入的。20 秒内设了两次密码，生效的是第二次。
   - 两次都把旧文件备份成同一个名字 `Caddyfile.bak.2026-12-21-2220-passwd`。第二次把第一次的备份盖掉了：这份备份里现在是第一次设的密码的哈希，22:20 之前的那个密码的哈希已经不在任何一份备份里。
6. **为什么 22:21:10 的那次也叫 `2220`？** 我起初以为是“时间戳只到分钟”，可是 22:20:50 和 22:21:10 不在同一分钟。做个实验：在沙盒里跑旧脚本（假的 Caddyfile，`caddy`、`sudo`、`systemctl`、`install` 换成替身，`date` 固定在写入时刻），两次的备份分别叫 `2220` 和 `2221`，**没有覆盖**，和服务器上的事实对不上，说明我的模型错了。再读脚本：`STAMP=$(date …)` 在脚本**一开始**就取了，那时还没输密码。第二次的 SSH 登录在 22:20:59，开始时刻还在 22:20 这一分钟里，输完密码写入时已经是 22:21:10。把替身时钟改成“输完密码之前是开始时刻、之后是写入时刻”，按服务器上的真实时间（22:20:40 开始、22:20:50 写入；22:20:59 开始、22:21:10 写入）再跑，两次都写进 `…2220-passwd`，剩下的备份里是第一次的密码，和服务器上一模一样。

### 根因

服务器这一侧没有变。22:21 以后只认第二次设的密码。22:28 到 00:30 之间 Chrome 记住了这组凭据，所以没有再弹框；01:42 再弹框时，送上去的用户名或密码和第二次设的不一样。可能是第一次设的那个密码，或者更早的那个，或者用户名填成了应用的账号名（外层的用户名和应用账号名不是同一个）。Caddy 的日志会隐去 `Authorization` 头，服务器不知道输入了什么，所以查不出是哪一种。这也是应该的。

顺带发现脚本的一个缺陷：备份名用的是脚本**开始**时的时间，而且只到分钟。两次运行在同一分钟里开始，第二次就会覆盖第一次的备份，改之前的配置找不回来。

### 怎么修

- 密码只能用户自己重设：在终端里运行 `ssh -t $SERVER /opt/myapp/nextstep/set-password.sh`，新密码输两遍，**只跑一次**。然后在浏览器的登录框里填外层的用户名（忘了就按 `deploy/README.md` 说的去 Caddyfile 里看）和新密码。如果 Chrome 自动填旧密码，先在它的密码管理里删掉这个网站的旧记录。
- 脚本（`deploy/set-password.sh`）：
  - 备份名改在**写入前一刻**取时间，精确到秒（`Caddyfile.bak.年-月-日-时分秒-passwd`），和文件修改时间、`auth.log` 对得上。
  - 同名备份已经存在时（同一秒里写了两次）不覆盖，直接停下，什么都不改。
- `deploy/README.md` 的“改 Caddy 的共用密码”写上备份在哪、只跑一次。

### 怎么证明

- 诊断的证据就是上面那条时间线：部署前后所有密码都一样，服务器只认一个外层密码，最后一次成功和第一次失败都在部署之前，而且来自同一个浏览器。
- 脚本：用第 6 步的沙盒，按服务器上的真实时间各跑一遍。
  - 旧版：两次都写进 `…2220-passwd`，剩下的备份里是第一次的密码，原来的密码没了。复现了服务器上的情况。
  - 新版：留下 `…222050-passwd`（原来的密码）和 `…222110-passwd`（第一次的密码），两份都在。再跑第三次、和第二次在同一秒写入：报“备份已经存在”，退出码 1，Caddyfile 和两份备份都没变。
  - 新脚本 `bash -n` 语法检查通过。沙盒里没碰服务器，也没碰真的 Caddy。服务器上的那份脚本要等合并后再换成新的。
- 判断密码修好了的标准：重设以后，访问日志里出现带 `user_id` 的 200。

### 经验

- **用户说“密码失效”，先分清是哪一层的密码。** 有两层认证时，看访问日志里有没有认证用户名，就能分开是哪一层拒绝的。
- **先找“最后一次成功”和“第一次失败”的时间，再和怀疑的变更对时间。** 这次第一次失败比部署早三个小时，“是部署改的”这个怀疑一下就排除了。
- **比密码只比“相同 / 不同”**（比哈希或整行的摘要），不打印内容。
- **改配置的脚本，备份名用写入那一刻的时间、精确到秒，并且拒绝覆盖已有的备份。** 否则连跑两次，最初的配置就没了。
- **实验结果和事实对不上，就是模型错了。** 我先认定“只到分钟”就能解释，沙盒一跑却没有覆盖；回头再读代码，才发现时间是在输密码之前取的。复现的时候要把人的操作时间（这里是输密码那十几秒）也模拟进去。

---

## 案例 12：手机上，新账号写近期方向的输入框被压成 25px 高

- 日期：2026-12-23
- 分支：`feat/ui-ux-polish`（同一个提交）
- 相关代码：`src/pages/NowPage.tsx` 的 `DirectionSetup`（输入框那一行）

### 现象

新账号登录后，首页第一件事是写近期方向。手机宽度（375）下，这个输入框看起来很扁，占位文字“比如：找到一份合适的前端开发工作”几乎贴着上下边框。桌面宽度下正常。输入框的 class 写的是 `h-12`（48px），这是新用户在手机上做的第一件事。

### 怎么查的

1. **先量，不靠眼睛。** 在浏览器里对这个输入框读 `getBoundingClientRect().height`：`24.67`。class 里确实有 `h-12`，所以不是“没写高度”。
2. **假设 1：字号或行高把它撑歪了。** 读计算后的样式：`font-size: 16px`、`line-height: 25.6px`、上下 `padding: 0`。实际高度正好约等于一行字的高度，说明高度是由内容决定的，`height: 48px` 没起作用。字号行高只是决定了“内容有多高”，不是原因。
3. **假设 2：外面的弹性布局改了它的主轴尺寸。** 看父元素：`flex flex-col gap-2 sm:flex-row`。手机上是**竖排**，主轴是竖直方向；输入框带着 `flex-1`，也就是 `flex: 1 1 0%`。桌面上是横排，主轴是水平方向，`flex-1` 管的是宽度，高度照常是 48px。这正好解释了“只有手机上扁”。
4. **做实验确认。** 在页面上临时放一个 300px 宽的竖排弹性盒，里面一个 `height: 48px` 的输入框，只改 `flex` 一项：
   - `flex: 1 1 0%`（就是 `flex-1`）：**26px**（含边框）
   - `flex: 1 1 auto`：48px
   - 不设 `flex`：48px

   只要 `flex-basis` 不是 `auto`，竖排时 `height` 就不再决定它的高度。

### 根因

弹性布局里，主轴方向的尺寸先看 `flex-basis`，只有 `flex-basis: auto` 时才去读 `height`（或 `width`）。`flex-1` 把 `flex-basis` 设成 `0%`；父元素竖排、高度又是 auto，这个百分比没有参照，按内容高度算，于是输入框只剩一行字那么高，也没有多余空间让它“长”回去。横排时 `flex-1` 作用在宽度上，所以桌面上看不出问题。

### 怎么修

`flex-1` 改成 `sm:flex-1`：手机上竖排时不参与伸缩，按 `h-12` 是 48px，宽度靠竖排默认的 `stretch` 撑满；`sm` 以上横排时照旧占满剩下的宽度。

### 怎么证明

- 改后在 375 宽度下再量：高度 48、宽度 302（和按钮一样宽）。桌面宽度下输入框和按钮仍在一行。
- 顺手搜了其他“固定高度 + `flex-1`”的输入框（助手、简洁视图、全部事项的搜索、待整理的输入框、抽屉里的标题和步骤）：它们的父元素在手机上都是横排，不受影响。

### 经验

- **“高度写了却不对”，先量计算值，再看它在谁的主轴上。** 弹性盒子里，主轴方向的尺寸由 `flex-basis` 说了算，`height`/`width` 只在 `flex-basis: auto` 时才算数。
- **响应式布局切换方向（`flex-col sm:flex-row`）时，伸缩类也要跟着加前缀**（`sm:flex-1`），否则在另一个方向上它管的是另一个尺寸。
- **用一个最小的对照实验定案**：只改一个属性，三种写法三个数，比读规范快，也更有说服力。

---

## 案例 13：体检时，引导气泡是半透明的、截图一片空白，其实是浏览器面板在后台

- 日期：2026-12-23
- 分支：`feat/ui-ux-polish`（没有改代码，只是测试方法）
- 相关：Claude 桌面应用的内置浏览器面板；`src/lib/hooks.ts` 的 `focusPrimary`（用 `requestAnimationFrame`）

### 现象

在内置浏览器里体检 NextStep 时，看到三件怪事：

1. 待整理页往下滚一点再截图，**整屏一片空白**，连侧栏都没有；再截一次就正常了。
2. 手机宽度下走演示引导，**引导气泡是半透明的**，下面卡片上的字从气泡里透出来，像是文字叠在文字上。
3. 一段检查脚本在 `await new Promise(r => requestAnimationFrame(r))` 这一行**卡住不动**，45 秒超时。

### 怎么查的

1. **假设：气泡的样式有 bug（不透明度写错了）。** 读气泡的计算样式：`background-color` 是不透明的白，但 `opacity: 0.641197`。再看它身上的动画：`animate-fade-in`，时长 400ms，`playState: running`，`currentTime: 148.9`。隔 0.5 秒读一次、连读 6 次，`opacity` 一直是 `0.641197`，`currentTime` 一直不动。气泡本身没写错，是**淡入动画停在了中间**。
2. **为什么动画不往前走？** `document.visibilityState` 是 `visible`，`document.hidden` 是 `false`，页面自己以为自己在前台。但打开浏览器面板的工具提示过：面板“关着、最小化、被挡住”。想把面板拿到前面，工具回答“这个会话现在没在任何窗口里打开”。也就是说，页面在跑脚本，但**没有被画到屏幕上**，合成器不推进 CSS 动画，`requestAnimationFrame` 也不触发。
3. **把三件事都对上。**
   - 空白截图：滚动后的那一帧还没画出来就被截了。
   - 半透明气泡：淡入停在 64%。
   - 脚本卡住：`requestAnimationFrame` 的回调永远不来。
4. **确认是环境，不是应用。** 截图前对页面执行 `document.getAnimations().forEach(a => a.finish())`，让所有动画直接跳到结尾：气泡完全不透明，后面几步截图都正常。脚本里的等待全部改用 `setTimeout`，不再卡住。

### 根因

内置浏览器面板没显示在屏幕上时，页面照常执行 JavaScript，但不渲染：CSS 动画停在当前帧，`requestAnimationFrame` 不触发。体检时看到的半透明、空白、卡住，都是这个测试环境造成的，真实用户在前台使用时不会出现。

### 怎么修

应用代码不用改。测试方法改了三处：

- 截图前先让动画跳到结尾：`document.getAnimations().forEach(a => a.finish())`。
- 检查脚本里的等待用 `setTimeout`，不用 `requestAnimationFrame`。
- 依赖 `requestAnimationFrame` 的行为不在后台面板里验收，例如 `focusPrimary` 把焦点交给主按钮。这类行为要看代码路径和改之前是否一致，或者等面板在前台时再测。

### 怎么证明

- 同一个引导气泡：动画跳到结尾后，`opacity` 是 1，截图里不再透字。
- 同一段切页检查：改用 `setTimeout` 后几毫秒就返回，能读到 `page-in-next` 等结果。

### 经验

- **截图里看到“半透明、空白、闪一下”，先排除测试环境。** 读元素的计算样式和 `getAnimations()`：如果是一段动画卡在中间，就看 `currentTime` 会不会变。
- **`visibilityState: visible` 不等于“正在渲染”。** 嵌在别的窗口里、没显示出来的页面，可能照样执行脚本，但不出帧。
- **验收动效时，分开验“状态对不对”和“看起来顺不顺”。** 状态可以在后台验：加了哪个 class、动画叫什么名字、播完以后元素有没有删掉。顺不顺只能在前台用眼睛看。
