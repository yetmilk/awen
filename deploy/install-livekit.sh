#!/usr/bin/env bash
# 在 VPS 上一次性安装并启用正式 livekit-server（systemd 服务）+ Silero VAD v5 ONNX 模型，
# 并在 /opt/remote-claude/relay/.env 中写入本机 LiveKit 凭据（与 install-ntfy.sh 风格一致）。
set -euo pipefail

APP=/opt/remote-claude
LK_VERSION=1.14.1
NODE_IP=${LIVEKIT_NODE_IP:-203.0.113.10}
ENV="$APP/relay/.env"
STAMP=$(date +%Y%m%d-%H%M%S)

echo "== 1. 安装 livekit-server v${LK_VERSION}"
if [ ! -x /usr/local/bin/livekit-server ]; then
  if [ -x /opt/livekit-proto/bin/livekit-server ]; then
    install -m 755 /opt/livekit-proto/bin/livekit-server /usr/local/bin/livekit-server
  else
    curl -fsSL "https://github.com/livekit/livekit/releases/download/v${LK_VERSION}/livekit_${LK_VERSION}_linux_amd64.tar.gz" \
      | tar -xz -C /usr/local/bin livekit-server
    chmod 755 /usr/local/bin/livekit-server
  fi
fi
/usr/local/bin/livekit-server --version

echo "== 2. 准备 Silero VAD v5 ONNX 模型"
install -d -m 755 "$APP/livekit"
if [ ! -s "$APP/livekit/silero_vad.onnx" ]; then
  if [ -s /opt/livekit-proto/models/silero_vad.onnx ]; then
    install -m 644 /opt/livekit-proto/models/silero_vad.onnx "$APP/livekit/silero_vad.onnx"
  else
    curl -fsSL -o "$APP/livekit/silero_vad.onnx" \
      https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx
    chmod 644 "$APP/livekit/silero_vad.onnx"
  fi
fi

echo "== 3. 写入 /etc/livekit/livekit.yaml 与 relay/.env"
install -d -m 750 -o root -g remote-claude /etc/livekit
if [ -f "$ENV" ] && grep -q '^LIVEKIT_API_KEY=' "$ENV" && grep -q '^LIVEKIT_API_SECRET=' "$ENV"; then
  LK_KEY=$(grep '^LIVEKIT_API_KEY=' "$ENV" | tail -n 1 | cut -d= -f2-)
  LK_SECRET=$(grep '^LIVEKIT_API_SECRET=' "$ENV" | tail -n 1 | cut -d= -f2-)
else
  LK_KEY="lkawen_$(openssl rand -hex 6)"
  LK_SECRET="$(openssl rand -hex 24)"
fi

cat > /etc/livekit/livekit.yaml <<EOF
port: 7880
bind_addresses:
  - 127.0.0.1
rtc:
  tcp_port: 7881
  udp_port: 7882
  node_ip: ${NODE_IP}
  use_external_ip: false
keys:
  ${LK_KEY}: ${LK_SECRET}
logging:
  level: info
EOF
chown root:remote-claude /etc/livekit/livekit.yaml
chmod 640 /etc/livekit/livekit.yaml

if [ -f "$ENV" ]; then
  cp -p "$ENV" "$ENV.bak-$STAMP"
fi
set_env() {
  if [ -f "$ENV" ] && grep -q "^$1=" "$ENV"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV"
  else
    echo "$1=$2" >> "$ENV"
  fi
}
set_env LIVEKIT_URL "ws://127.0.0.1:7880"
set_env LIVEKIT_API_KEY "$LK_KEY"
set_env LIVEKIT_API_SECRET "$LK_SECRET"
set_env LIVEKIT_VAD_MODEL "$APP/livekit/silero_vad.onnx"

echo "== 4. 安装并启动 systemd 服务 livekit-server"
cat > /etc/systemd/system/livekit-server.service <<'EOF'
[Unit]
Description=LiveKit Server (Awen Realtime Voice)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=remote-claude
Group=remote-claude
ExecStart=/usr/local/bin/livekit-server --config /etc/livekit/livekit.yaml
Restart=always
RestartSec=3
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadOnlyPaths=/etc/livekit

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable livekit-server >/dev/null 2>&1
systemctl restart livekit-server
sleep 2
systemctl is-active livekit-server
echo "== LiveKit 服务端安装完成"
