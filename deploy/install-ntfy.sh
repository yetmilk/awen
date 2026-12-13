#!/usr/bin/env bash
# 在 VPS 上安装 ntfy，并更新 relay 和 Caddy。
# 用法：把 relay/src、relay/public、shared、deploy 打包上传到 /tmp/rc 后，以 root 运行：
#   bash /tmp/rc/deploy/install-ntfy.sh
set -euo pipefail

SRC=/tmp/rc
APP=/opt/remote-claude
TOPIC=remote-claude
PUBLIC_URL=https://awen.example.com:8443
STAMP=$(date +%Y%m%d-%H%M%S)

echo "== 1. 安装 ntfy"
if ! command -v ntfy >/dev/null; then
  install -d /etc/apt/keyrings
  curl -fsSL -o /etc/apt/keyrings/ntfy.gpg https://archive.ntfy.sh/apt/keyring.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/ntfy.gpg] https://archive.ntfy.sh/apt stable main" \
    > /etc/apt/sources.list.d/ntfy.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ntfy
fi
ntfy --help | head -n 3 | tail -n 1 || true

echo "== 2. 写入 ntfy 配置"
[ -f /etc/ntfy/server.yml ] && cp /etc/ntfy/server.yml "/etc/ntfy/server.yml.bak-$STAMP"
install -m 644 "$SRC/deploy/ntfy-server.yml" /etc/ntfy/server.yml
install -d -o ntfy -g ntfy /var/lib/ntfy /var/cache/ntfy
systemctl enable ntfy >/dev/null 2>&1
systemctl restart ntfy
sleep 2
systemctl is-active ntfy

echo "== 3. 创建 ntfy 用户"
# phone：手机 App 订阅用，只读；relay：中转服务器发布用，只写
if ! ntfy user list 2>&1 | grep -q '^user phone'; then
  PHONE_PASS=$(openssl rand -base64 24 | tr -dc 'a-zA-Z0-9' | cut -c1-20)
  NTFY_PASSWORD="$PHONE_PASS" ntfy user add phone >/dev/null
  umask 077; echo "$PHONE_PASS" > /root/ntfy-phone-password.txt
fi
ntfy access phone "$TOPIC" read-only >/dev/null
if ! ntfy user list 2>&1 | grep -q '^user relay'; then
  NTFY_PASSWORD="$(openssl rand -hex 24)" ntfy user add relay >/dev/null
fi
ntfy access relay "$TOPIC" write-only >/dev/null
if ! grep -q '^NTFY_TOKEN=tk_' "$APP/relay/.env"; then
  TOKEN=$(ntfy token add relay 2>&1 | grep -oE 'tk_[A-Za-z0-9]+' | head -n 1)
  [ -n "$TOKEN" ] || { echo "生成 ntfy token 失败"; exit 1; }
else
  TOKEN=$(grep '^NTFY_TOKEN=' "$APP/relay/.env" | cut -d= -f2-)
fi

echo "== 4. 更新 relay 的 .env"
ENV="$APP/relay/.env"
cp -p "$ENV" "$ENV.bak-$STAMP"
set_env() {
  if grep -q "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else echo "$1=$2" >> "$ENV"; fi
}
set_env HOST 127.0.0.1
set_env PUBLIC_URL "$PUBLIC_URL"
set_env NTFY_URL http://127.0.0.1:2586
set_env NTFY_TOPIC "$TOPIC"
set_env NTFY_TOKEN "$TOKEN"

echo "== 5. 更新 relay 程序"
OWNER=$(stat -c %U:%G "$APP/relay/src")
tar -C "$APP" -czf "/root/remote-claude-code-bak-$STAMP.tgz" relay/src relay/public shared
rm -rf "$APP/relay/src" "$APP/relay/public" "$APP/shared"
cp -r "$SRC/relay/src" "$SRC/relay/public" "$APP/relay/"
cp -r "$SRC/shared" "$APP/"
chown -R "$OWNER" "$APP/relay/src" "$APP/relay/public" "$APP/shared"
systemctl restart remote-claude
sleep 3
systemctl is-active remote-claude
journalctl -u remote-claude -n 5 --no-pager -o cat

echo "== 6. 更新 Caddy"
cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$STAMP"
install -m 644 "$SRC/deploy/Caddyfile" /etc/caddy/Caddyfile
if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  systemctl reload caddy
  echo "Caddy 已重载"
else
  echo "Caddy 配置校验失败，已恢复原配置"
  cp "/etc/caddy/Caddyfile.bak-$STAMP" /etc/caddy/Caddyfile
  exit 1
fi

echo "== 7. 测试：relay 账号通过 ntfy 发一条消息"
sleep 2
curl -fsS -H "Authorization: Bearer $TOKEN" -d "ntfy 部署成功 🎉" "http://127.0.0.1:2586/$TOPIC" >/dev/null && echo "本机发布 OK"

echo "== 完成"
echo "手机订阅账号：phone"
echo "手机订阅密码保存在：/root/ntfy-phone-password.txt"
