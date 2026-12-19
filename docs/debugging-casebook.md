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
