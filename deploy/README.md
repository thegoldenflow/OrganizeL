# 部署记录与更新方法

线上地址：`https://nextstep.jasonyao.dev`。2026-12-22 起只有一道门：应用自己的账号（v0.2.0 起）。之前外面还有一层 Caddy 的基本认证（一个共用密码），已经去掉，见下面“外层基本认证（2026-12-22 已去掉）”。用户名和密码都不在仓库里。

下面的命令里 `$SERVER` 指服务器的 SSH 地址（`用户@IP`）。这个仓库是公开的，源站地址不写在这里；域名在 Cloudflare 后面，源站 IP 不外露是故意的。先在终端里设一下：`SERVER=用户@IP`。

## 现在的样子（2026-12-21 首次部署）

- 服务器目录 `/opt/myapp/nextstep/`：
  - `docker-compose.prod.yml`：就是本目录下的 `docker-compose.prod.yml`
  - `.env`（权限 600，不进 git）：`POSTGRES_PASSWORD`（随机十六进制）和 `IMAGE_TAG`
- 两个容器：`nextstep_app`（Node，只绑 `127.0.0.1:8787`，页面和 API 同一个进程）、`nextstep_db`（`postgres:17-alpine`，不对外开端口）。内存上限 256 MiB / 384 MiB，不允许用 swap。
- 数据在 Docker 卷 `nextstep_pgdata`。`docker compose down` 不会删它，`down -v` 会：不要用。
- 域名：Cloudflare 上 `nextstep` 一条 A 记录指向服务器；Caddy 的站点块在 `/etc/caddy/Caddyfile` 末尾（`reverse_proxy 127.0.0.1:8787` 加访问日志；2026-12-22 之前还有 `basicauth`）。服务器上的 Caddy 是 2.6.2，基本认证的指令叫 `basicauth`，不是新版的 `basic_auth`。
- v0.1.x 的应用本身没有登录，全靠 Caddy 的基本认证挡着。v0.2.0 起应用有了账号（用户名密码，凭邀请码注册，另有公开的演示账号：用户名和密码都是 `guest`，登录页也能免密进入），Caddy 的共用密码当时保留作为外层，**2026-12-22 去掉了**。去掉后的风险和 v0.4.1 加的限制见“外层基本认证（2026-12-22 已去掉）”。

## 发新版本

镜像在本机构建，不经过 Docker Hub：

```bash
# 本机，仓库根目录。把 v0.1.1 换成新版本号
docker build -t wsyjh8/nextstep:v0.1.1 .
docker save wsyjh8/nextstep:v0.1.1 | gzip -1 | ssh $SERVER 'gunzip | docker load'

# 服务器：改 .env 里的 IMAGE_TAG，再重建应用容器（数据库不动）
ssh $SERVER
cd /opt/myapp/nextstep
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.1.1/' .env
docker compose -f docker-compose.prod.yml up -d app
curl -s http://127.0.0.1:8787/api/health      # 应该返回 {"ok":true}
```

回滚：把 `IMAGE_TAG` 改回旧版本再 `up -d app`。所以发新版之前别急着删旧镜像（服务器磁盘比较紧，旧的留一两个版本就够）。**例外**：从 v0.2.0 回到 v0.1.x 要先退回表结构，见下面“升级到多账号版本”。

`server/schema.sql` 全是 `create table if not exists` 和 `add column if not exists`，应用启动时会执行（`server/migrate.ts`）。**只加表或加列可以直接发；改列、删列要自己写迁移**，启动时不会替你做。一次性的数据迁移（比如 v0.4.0 导入旧历史）写在 `migrate.ts` 里，做过的记在表 `schema_migrations`，不会重复做。单用户到多账号的那次迁移已经写在 `migrate.ts` 里，启动时自动做。

## AI 模型的 API Key（feat/ai-keys 起）

登录后页面左侧的“AI 模型”（手机上在右上角的账号菜单里）可以添加各家模型的 API Key。Key 加密后存在数据库表 `ai_connections` 里，加密用的主密钥放在服务器 `.env` 的 `AI_MASTER_KEY`：

```bash
ssh $SERVER
cd /opt/myapp/nextstep
grep -q '^AI_MASTER_KEY=' .env || echo "AI_MASTER_KEY=$(openssl rand -base64 32)" >> .env   # 只在第一次执行；已经有了就不动
docker compose -f docker-compose.prod.yml up -d app
docker logs nextstep_app 2>&1 | grep '\[ai\]'   # 没有“还没有设置主密钥”的警告就对了
```

- 主密钥**设了就不要再改**。改了或丢了，已经保存的 Key 都解不开，设置页上会提示逐个重新填写。
- 主密钥和数据库要分开备份：只拿到数据库备份的人解不开 Key。手动导出的 `pg_dump` 里只有密文。
- 这套连接全站共用：任何登录的普通账号都能在设置页里用、改、删这些 Key（看不到明文）。演示账号免密就能进，所以不让它用，也不显示入口。还没有“管理员”角色；要限制成只有某些账号能管理，需要另外加。

## 升级到多账号版本（v0.1.x → v0.2.0）

新版本第一次启动时会自动迁移：在一个事务里把旧的 7 张表改名为 `legacy_*`，建新表，新建一个账号（用户名取 `.env` 里的 `LEGACY_OWNER`，不写就是 `owner`），把旧数据原样复制进去并逐表核对行数。出错会整个回滚，库保持原样，旧镜像照样能用。新账号没有密码，要先设一个才能登录。

```bash
# 本机，仓库根目录：构建、传镜像，带上新的 compose 文件（多了 LEGACY_OWNER）和回滚脚本
docker build -t wsyjh8/nextstep:v0.2.0 .
docker save wsyjh8/nextstep:v0.2.0 | gzip -1 | ssh $SERVER 'gunzip | docker load'
scp deploy/docker-compose.prod.yml deploy/rollback-accounts.sql $SERVER:/opt/myapp/nextstep/

# 服务器
ssh -t $SERVER
cd /opt/myapp/nextstep
# 1. 先备份
docker exec nextstep_db pg_dump -U nextstep nextstep > ~/nextstep-before-accounts-$(date +%F-%H%M).sql
# 2. 旧数据归到哪个用户名（换成你想要的；不写就是 owner，以后也能用 rename 改）
printf '\nLEGACY_OWNER=你的用户名\n' >> .env     # 前面加换行，免得 .env 最后一行没换行时接在一起
# 3. 换镜像，启动时自动迁移
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.2.0/' .env
docker compose -f docker-compose.prod.yml up -d app
docker logs nextstep_app 2>&1 | grep '\[db\]'   # 应该看到“已把单用户版本的数据迁移到账号 …”和各表行数
curl -s http://127.0.0.1:8787/api/health          # {"ok":true}
# 4. 给这个账号设密码（终端里输，不回显，输两遍）
docker exec -it nextstep_app node server/admin.ts set-password 你的用户名
```

然后打开网站：先过 Caddy 的共用密码，再用这个账号登录，原来的方向、事项、进展都在；登录页点“看看演示”是演示账号。

**回滚到 v0.1.0**（升级后在任何账号里的改动、新注册的账号都会丢，退回的是迁移那一刻的数据）：

```bash
cd /opt/myapp/nextstep
docker compose -f docker-compose.prod.yml stop app
docker exec -i nextstep_db psql -U nextstep -d nextstep -v ON_ERROR_STOP=1 < rollback-accounts.sql
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.1.0/' .env
docker compose -f docker-compose.prod.yml up -d app
```

**确认没问题以后**，可以删掉迁移前的旧表（删了以后就只能用备份回滚）：

```bash
docker exec nextstep_db psql -U nextstep -d nextstep -c "drop table legacy_app_state, legacy_stages, legacy_tasks, legacy_artifacts, legacy_events, legacy_outcomes, legacy_messages"
```

## 升级到 v0.4.0（统计用的数据）

这一版给以后的统计打基础：事项、阶段、外部反馈多了几个时间字段，另外加了一张只增不减的行为记录表 `activity`（说明见 `docs/data-fields.md`）。数据库的变化都是**只加不改**：

- `tasks` 加 `estimate_mins`、`started_at`、`bucket_at`；`stages` 加 `started_at`、`done_at`；`outcomes` 加 `created_at`；`app_state` 加 `energy_at`。旧行的这些列是空的。
- 新表 `activity`（行为记录）、`schema_migrations`（一次性迁移做过没有）。
- 第一次启动时把已有的历史导入 `activity`：每条进展记录、每件事的创建时间、做完的事的完成时间，标 `source = import`。旧数据没记时区，按 UTC 分天（生产的 compose 文件没有传 `IMPORT_TZ`，用默认值）；统计时对这些记录按用户的时区从 `at` 重新算，见 `docs/data-fields.md`。
- 前端数据格式从 5 升到 6：普通账号的数据在浏览器里升级，下次保存时存回去；演示账号第一次打开时换成新的演示数据和 3 周的模拟历史。

compose 文件和 `.env` 都不用改，只换 `IMAGE_TAG`：

```bash
# 先备份（必做）
ssh $SERVER 'docker exec nextstep_db pg_dump -U nextstep nextstep' > nextstep-before-v0.4.0-$(date +%F-%H%M).sql

# 本机，仓库根目录
docker build -t wsyjh8/nextstep:v0.4.0 .
docker save wsyjh8/nextstep:v0.4.0 | gzip -1 | ssh $SERVER 'gunzip | docker load'

# 服务器
ssh $SERVER
cd /opt/myapp/nextstep
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.4.0/' .env
docker compose -f docker-compose.prod.yml up -d app
curl -s http://127.0.0.1:8787/api/health                       # {"ok":true}
docker logs nextstep_app 2>&1 | grep '\[db\]'                  # 有一行“已把升级前的历史导入行为记录表……”
docker exec nextstep_db psql -U nextstep -d nextstep -c "select source, type, count(*) from activity group by 1, 2 order by 1, 2"
```

**回滚**：把 `IMAGE_TAG` 改回 `v0.3.1` 再 `up -d app` 就行，表结构不用退。旧版本读写时不看新加的列和表（在本机用 v0.3.1 的代码连升级后的库试过：读、存都正常，新列的值和 `activity` 都不动）。回滚期间的操作不会有行为记录。确定不要这些数据了，才手动删：

```bash
docker exec nextstep_db psql -U nextstep -d nextstep -c "drop table activity, schema_migrations"
```

## 升级到 v0.4.1（去掉外层认证后，给演示账号的写入加上限）

只改了服务器代码，表结构不变：

- 演示账号的行为记录只留最近收到的 3000 条（`server/activity.ts` 的 `DEMO_ACTIVITY_MAX`），超出时最早收到的先删。普通账号不设上限。
- 演示账号的登录状态最多 1000 个（`server/accounts.ts` 的 `DEMO_SESSIONS_MAX`），超出时最久没用的先退出。

步骤和 v0.4.0 一样：先 `pg_dump` 备份，本机 `docker build -t wsyjh8/nextstep:v0.4.1 .`，`docker save … | ssh $SERVER 'gunzip | docker load'`，服务器上 `sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v0.4.1/' .env`，`up -d app`，看 `/api/health`。回滚：`IMAGE_TAG` 改回 `v0.4.0`。

## 升级到 v0.5.0（规划可以先存着、以后再拆）

- 写方向时可以“先存着，以后再拆”：`app_state` 加两列 `saved_direction_title`、`saved_direction_at`（只加不改，启动时自动加）。旧行是空的。
- 加进规划的事先存着不拆，规划页上点“拆解”或成了当前行动时再拆。数据结构不变。
- 前端数据格式从 6 升到 7（只改版本号）；演示账号第一次打开时换成新的演示数据（多了一个先存着的方向和一件没拆的事）。
- 行为记录多了 `direction_saved`、`direction_dropped`，几种已有记录多了字段，见 `docs/data-fields.md`。

步骤和 v0.4.0 一样：先 `pg_dump` 备份，本机 `docker build --label org.opencontainers.image.revision=<提交号> -t wsyjh8/nextstep:v0.5.0 .`，`docker save … | ssh $SERVER 'gunzip | docker load'`，服务器上 `.env` 只改 `IMAGE_TAG=v0.5.0`，`up -d app`，看 `/api/health`，再查一下两列加上了：

```bash
docker exec nextstep_db psql -U nextstep -d nextstep -c "select column_name from information_schema.columns where table_name = 'app_state' and column_name like 'saved_direction%'"
```

**回滚**：`IMAGE_TAG` 改回 `v0.4.1`。旧版本读写时不看这两列（在本机用 v0.4.1 的代码连升级后的库试过：读、存都正常，两列的值不动），所以回滚期间存着的方向看不到，也不会丢，再升级回来还在。

## 升级到 v0.6.0（“做到了”页）

- 主导航多了一页“做到了”（手机底栏从 4 格变 5 格）：做完的事项、周期事项的“这次已做”、走完的阶段、好消息从快照现算；计划外做成的事可以自己记一笔。
- 计划外的事存在新表 `wins`（只加了这张表，启动时自动建）。
- 前端数据格式从 7 升到 8：旧数据补一个空的 `wins`。演示账号第一次打开时换成新的演示数据（多了两件计划外的事）。
- 部署时还开着的旧页面存的快照里没有 `wins`：服务器这时不动 `wins` 表，不会把记下的删掉（`server/stateRepo.ts` 的 `ADDED_LATER`，`npm run test:db` 里有这一条）。
- 行为记录多了 `win_added`、`win_removed`，见 `docs/data-fields.md`。

步骤和 v0.5.0 一样（先 `pg_dump`，镜像带 revision 标签，`.env` 只改 `IMAGE_TAG`），上线后查一下表建好了：

```bash
docker exec nextstep_db psql -U nextstep -d nextstep -c "select count(*) from wins"
```

**回滚**：`IMAGE_TAG` 改回上一个版本。旧版本的代码不读也不写 `wins` 表（它的列表里没有这张表），回滚期间计划外的事看不到，但表里的行不动，再升级回来还在。这一点是看代码得出的，没有在本机用旧版本实际试过。

## 账号和邀请码

在服务器上用应用容器里的命令行管理（读容器里的 `DATABASE_URL`，不用另外配置）：

```bash
docker exec nextstep_app node server/admin.ts invite 给谁的备注      # 生成邀请码（14 天有效，只显示这一次）；--days 0 不过期
docker exec nextstep_app node server/admin.ts invites                # 列出邀请码：备注、用没用过
docker exec nextstep_app node server/admin.ts users                  # 列出账号
docker exec -it nextstep_app node server/admin.ts set-password 用户名  # 设置或重置账号密码（要 -it：交互输入，不回显）
docker exec nextstep_app node server/admin.ts rename 旧用户名 新用户名
```

邀请码发给对方，对方在登录页点“注册一个账号”填进去。演示账号是 `guest`，密码固定是 `guest`（公开的），不能改密码也不能改名，不用管。v0.2.0 时它叫 `demo`，v0.2.1 启动时会自动改名。

## 外层基本认证（2026-12-22 已去掉）

以前打开网站要先过 Caddy 的基本认证（一个共用密码），再登录应用账号。2026-12-22 把它从 `nextstep` 站点块里去掉了，现在只有应用账号这一道门。去掉前的配置备份在服务器上的 `/etc/caddy/Caddyfile.bak.2026-12-22-061951-noauth`（里面是当时的密码哈希）。

去掉以后多出来的风险，以及 v0.4.1 做了什么：

- 演示账号谁都能免密进、能写。它的行为记录只留最近收到的 3000 条，登录状态最多 1000 个（最久没用的先退出），免得有人不停地写把磁盘写满。
- 你的账号只靠密码挡：同一个用户名 15 分钟内输错 10 次，锁 15 分钟。
- 应用看到的客户端 IP 多半是 Cloudflare 的（Caddy 没有配置信任 Cloudflare 的地址段），所以按 IP 的限制不可靠，主要靠按用户名的限制。
- 扫描器的请求会直接到应用：只有页面和 `/api`，镜像里没有 `.env`。

**加回来**：把备份拷回去，校验，再平滑重载（只影响 `nextstep` 站点块；备份之后如果 Caddyfile 里别的站点改过，就不要整份拷回，只把 `nextstep` 块里的 `basicauth { … }` 三行加回去）：

```bash
ssh -t $SERVER
sudo cp -p /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak.$(date +%F-%H%M%S)-before-auth
sudo cp -p /etc/caddy/Caddyfile.bak.2026-12-22-061951-noauth /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && sudo systemctl reload caddy
```

加回来以后，密码是去掉前的那个；要换就用下面的脚本。

### 改外层密码（加回来以后才用得上）

这是外层基本认证的密码，不是应用账号的密码（账号密码见上面“账号和邀请码”）。现在 Caddyfile 里没有 `basicauth`，脚本会报“没有找到 basicauth 行”，什么都不改。

```bash
ssh -t $SERVER /opt/myapp/nextstep/set-password.sh
```

密码在终端里输入（不回显，输两遍，至少 8 个字符）。脚本只替换 Caddyfile 里 `nextstep` 站点块中那一行哈希，先备份、再校验、再平滑重载，失败会自动换回备份。

- **只跑一次。** 连着跑两次，生效的是第二次输的密码（12-21 就因为连跑两次，后来用前一个密码进不去，见调试案例 11）。
- 每次改都会在 `/etc/caddy/` 留一份改之前的配置：`Caddyfile.bak.年-月-日-时分秒-passwd`，时间是写入那一刻。同一秒里写两次时，第二次不改，也不覆盖已有的备份。
- 浏览器弹框里填的是**外层的用户名**，不是应用里的账号名。脚本是 `deploy/set-password.sh`，服务器上的那份要和它保持一致（改了脚本要重新 `scp`）。

忘了用户名：看服务器上的 `/etc/caddy/Caddyfile` 里 `nextstep.jasonyao.dev` 站点块的 `basicauth` 下面那一行，第一个词就是。

## 备份

数据只在服务器的卷里，没有自动备份。手动导出一份：

```bash
ssh $SERVER 'docker exec nextstep_db pg_dump -U nextstep nextstep' > nextstep-$(date +%F).sql
```

## 停和起

```bash
cd /opt/myapp/nextstep
docker compose -f docker-compose.prod.yml stop      # 停（数据和容器都保留）
docker compose -f docker-compose.prod.yml start     # 起
```
