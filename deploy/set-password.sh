#!/bin/bash
# 改 nextstep.jasonyao.dev 的基本认证密码。在服务器上运行，需要 sudo。
#
#   ssh -t $SERVER /opt/myapp/nextstep/set-password.sh
#
# 密码在终端里输入（不回显，输两遍），不会出现在命令行、历史记录或聊天里。
# 做的事：生成 bcrypt 哈希 → 只替换 Caddyfile 里 nextstep 站点块中 basicauth 下那一行的哈希 →
#         备份 → 校验 → 平滑重载 Caddy。校验或重载失败会自动换回备份。
# 只改哈希，用户名、站点块的其他内容、其他站点都不动。
#
# 试运行（只生成并校验新配置，不写入、不重载）：
#   echo 一个测试密码 | DRYRUN=1 ./set-password.sh

set -euo pipefail

CF=/etc/caddy/Caddyfile

# 读密码：有终端时不回显、输两遍；没有终端（试运行）时从标准输入读一行
if [ -t 0 ]; then
  read -r -s -p "新密码: " P1; echo
  read -r -s -p "再输一遍: " P2; echo
  [ "$P1" = "$P2" ] || { echo "两次输入不一样，没改。"; exit 1; }
else
  read -r P1
fi
[ "${#P1}" -ge 8 ] || { echo "密码至少 8 个字符，没改。"; exit 1; }

umask 077
OUT=$(mktemp /tmp/Caddyfile.XXXXXX)
trap 'shred -u "$OUT" 2>/dev/null || rm -f "$OUT"' EXIT

HASH=$(printf '%s\n' "$P1" | caddy hash-password)
unset P1 P2

# 只替换 nextstep 站点块里 basicauth 下那一行（"用户名 哈希"）的哈希，用户名原样保留
NEWHASH="$HASH" CF="$CF" OUT="$OUT" python3 - <<'PY'
import os, re, sys
src = open(os.environ["CF"], encoding="utf-8").read()
pat = re.compile(r"(nextstep\.jasonyao\.dev \{\n\tbasicauth \{\n\t\t\S+ )\S+")
new, n = pat.subn(lambda m: m.group(1) + os.environ["NEWHASH"], src)
if n != 1:
    sys.exit("没有在 Caddyfile 里找到 nextstep 站点块的 basicauth 行（找到 %d 处），没改。" % n)
open(os.environ["OUT"], "w", encoding="utf-8").write(new)
PY

CHANGED=$(diff <(cat "$CF") "$OUT" | grep -c '^>' || true)
[ "$CHANGED" = "1" ] || { echo "新旧配置相差 $CHANGED 行，应该只有 1 行，没改。"; exit 1; }

caddy validate --config "$OUT" --adapter caddyfile >/dev/null 2>&1 \
  || { echo "新配置没通过校验，没改。"; exit 1; }

if [ "${DRYRUN:-}" = "1" ]; then
  echo "试运行：新配置只改了 1 行、校验通过。没有写入，也没有重载。"
  exit 0
fi

# 备份名用写入这一刻的时间，精确到秒。以前在脚本一开始（输密码之前）就取时间，而且只到分钟：
# 两次运行在同一分钟里开始，第二次就把第一次的备份盖掉了，改之前的配置再也找不回来。
STAMP=$(date +%Y-%m-%d-%H%M%S)
BAK="$CF.bak.$STAMP-passwd"
if [ -e "$BAK" ]; then
  echo "备份 $BAK 已经存在（同一秒里跑了两次？）。为了不盖掉它，没改。"
  exit 1
fi
sudo cp -p "$CF" "$BAK"
sudo install -m 644 -o root -g root "$OUT" "$CF"

if ! caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1 || ! sudo systemctl reload caddy; then
  echo "校验或重载失败，换回备份。"
  sudo cp -p "$BAK" "$CF"
  sudo systemctl reload caddy || true
  exit 1
fi

echo "已改好。备份在 $BAK"
echo "旧密码马上失效；用新密码访问 https://nextstep.jasonyao.dev 试一下。"
