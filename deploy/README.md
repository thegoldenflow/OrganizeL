# 部署记录与更新方法

线上地址：`https://nextstep.jasonyao.dev`（Caddy 基本认证；用户名和密码都不在仓库里）。

下面的命令里 `$SERVER` 指服务器的 SSH 地址（`用户@IP`）。这个仓库是公开的，源站地址不写在这里；域名在 Cloudflare 后面，源站 IP 不外露是故意的。先在终端里设一下：`SERVER=用户@IP`。

## 现在的样子（2026-12-21 首次部署）

- 服务器目录 `/opt/myapp/nextstep/`：
  - `docker-compose.prod.yml`：就是本目录下的 `docker-compose.prod.yml`
  - `.env`（权限 600，不进 git）：`POSTGRES_PASSWORD`（随机十六进制）和 `IMAGE_TAG`
- 两个容器：`nextstep_app`（Node，只绑 `127.0.0.1:8787`，页面和 API 同一个进程）、`nextstep_db`（`postgres:17-alpine`，不对外开端口）。内存上限 256 MiB / 384 MiB，不允许用 swap。
- 数据在 Docker 卷 `nextstep_pgdata`。`docker compose down` 不会删它，`down -v` 会：不要用。
- 域名：Cloudflare 上 `nextstep` 一条 A 记录指向服务器；Caddy 的站点块在 `/etc/caddy/Caddyfile` 末尾（`basicauth` + `reverse_proxy 127.0.0.1:8787`）。服务器上的 Caddy 是 2.6.2，指令叫 `basicauth`，不是新版的 `basic_auth`。
- 应用本身没有登录，**全靠 Caddy 的基本认证挡着**。去掉认证，或者让别的东西直接访问 8787，等于所有事项公开可改。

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

回滚：把 `IMAGE_TAG` 改回旧版本再 `up -d app`。所以发新版之前别急着删旧镜像（服务器磁盘比较紧，旧的留一两个版本就够）。

`server/schema.sql` 全是 `create table if not exists`，应用启动时会执行。**只加表或加列可以直接发；改列、删列要自己写迁移**，启动时不会替你做。

## AI 模型的 API Key（feat/ai-keys 起）

页面左侧“AI 模型”（手机上在右上角“演示数据”菜单里）可以添加各家模型的 API Key。Key 加密后存在数据库表 `ai_connections` 里，加密用的主密钥放在服务器 `.env` 的 `AI_MASTER_KEY`：

```bash
ssh $SERVER
cd /opt/myapp/nextstep
grep -q '^AI_MASTER_KEY=' .env || echo "AI_MASTER_KEY=$(openssl rand -base64 32)" >> .env   # 只在第一次执行；已经有了就不动
docker compose -f docker-compose.prod.yml up -d app
docker logs nextstep_app 2>&1 | grep '\[ai\]'   # 没有“还没有设置主密钥”的警告就对了
```

- 主密钥**设了就不要再改**。改了或丢了，已经保存的 Key 都解不开，设置页上会提示逐个重新填写。
- 主密钥和数据库要分开备份：只拿到数据库备份的人解不开 Key。手动导出的 `pg_dump` 里只有密文。
- 现在没有账号，能过 Caddy 认证的人都能在设置页里用、改、删这些 Key（看不到明文）。账号功能合并后应该改成只有管理员能管理。

## 改登录密码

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
