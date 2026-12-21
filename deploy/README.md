# 部署记录与更新方法

线上地址：`https://nextstep.jasonyao.dev`。两道门：外面是 Caddy 的基本认证（一个共用密码），里面是应用自己的账号（v0.2.0 起）。用户名和密码都不在仓库里。

下面的命令里 `$SERVER` 指服务器的 SSH 地址（`用户@IP`）。这个仓库是公开的，源站地址不写在这里；域名在 Cloudflare 后面，源站 IP 不外露是故意的。先在终端里设一下：`SERVER=用户@IP`。

## 现在的样子（2026-12-21 首次部署）

- 服务器目录 `/opt/myapp/nextstep/`：
  - `docker-compose.prod.yml`：就是本目录下的 `docker-compose.prod.yml`
  - `.env`（权限 600，不进 git）：`POSTGRES_PASSWORD`（随机十六进制）和 `IMAGE_TAG`
- 两个容器：`nextstep_app`（Node，只绑 `127.0.0.1:8787`，页面和 API 同一个进程）、`nextstep_db`（`postgres:17-alpine`，不对外开端口）。内存上限 256 MiB / 384 MiB，不允许用 swap。
- 数据在 Docker 卷 `nextstep_pgdata`。`docker compose down` 不会删它，`down -v` 会：不要用。
- 域名：Cloudflare 上 `nextstep` 一条 A 记录指向服务器；Caddy 的站点块在 `/etc/caddy/Caddyfile` 末尾（`basicauth` + `reverse_proxy 127.0.0.1:8787`）。服务器上的 Caddy 是 2.6.2，指令叫 `basicauth`，不是新版的 `basic_auth`。
- v0.1.x 的应用本身没有登录，**全靠 Caddy 的基本认证挡着**。v0.2.0 起应用有了账号（用户名密码，凭邀请码注册，另有公开的演示账号：用户名和密码都是 `guest`，登录页也能免密进入），Caddy 的共用密码暂时保留作为外层。要去掉 Caddy 认证之前想清楚：演示账号谁都能进、能改；其他账号靠密码和登录失败次数限制挡着。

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

`server/schema.sql` 全是 `create table if not exists`，应用启动时会执行（`server/migrate.ts`）。**只加表或加列可以直接发；改列、删列要自己写迁移**，启动时不会替你做。单用户到多账号的那次迁移已经写在 `migrate.ts` 里，启动时自动做。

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

## 改 Caddy 的共用密码

这是外层基本认证的密码，不是应用账号的密码（账号密码见上面“账号和邀请码”）。

```bash
ssh -t $SERVER /opt/myapp/nextstep/set-password.sh
```

密码在终端里输入（不回显，输两遍，至少 8 个字符）。脚本只替换 Caddyfile 里 `nextstep` 站点块中那一行哈希，先备份、再校验、再平滑重载，失败会自动换回备份。脚本是 `deploy/set-password.sh`，服务器上的那份要和它保持一致（改了脚本要重新 `scp`）。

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
