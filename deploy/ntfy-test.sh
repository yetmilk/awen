#!/usr/bin/env bash
# 在 VPS 上用 relay 的令牌给手机发一条 ntfy 测试通知：bash ntfy-test.sh
set -euo pipefail
TOKEN=$(grep '^NTFY_TOKEN=' /opt/remote-claude/relay/.env | cut -d= -f2-)
curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"topic":"remote-claude","title":"Remote Claude 测试","message":"手机能收到这条，通知就配好了 🎉","click":"https://awen.example.com:8443/"}' \
  http://127.0.0.1:2586/ >/dev/null
echo PUBLISHED
