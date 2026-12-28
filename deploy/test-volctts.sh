#!/bin/sh
# deploy.sh 带火山豆包云端语音配置（volc-tts.json）的本地测试（不连服务器）：DEPLOY_LOCAL=1 把临时目录当服务器。
#   sh deploy/test-volctts.sh
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-volctts-test.XXXXXX")
OK=0
BAD=0
check() {
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; sed 's/^/    /' "$T/out" | tail -15; fi
}
has() { grep -q -- "$1" "$T/out"; }

git init -q --bare "$T/origin.git"
git clone -q "$TOP" "$T/repo" 2>/dev/null
for f in deploy/deploy.sh deploy/deploy-remote.sh; do cp "$TOP/$f" "$T/repo/$f"; done
cd "$T/repo"
git config user.name tester
git config user.email t@example.com
git add -A
git commit -qm 'test base' || true
git remote set-url origin "$T/origin.git"
git push -q origin HEAD:main 2>/dev/null
git fetch -q origin
git checkout -q -B main origin/main

ROOT="$T/root"
mkdir -p "$ROOT/relay/data" "$T/bin"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$(git rev-parse HEAD)" >"$ROOT/VERSION"
printf '#!/bin/sh\nexit 0\n' >"$T/bin/systemctl"
chmod +x "$T/bin/systemctl"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM

CFG="$T/volc-tts.json"
deploy() {
  ERRAND_IOS_CONFIG="$T/no-ios.json" ERRAND_VOLC_TTS_CONFIG="$CFG" DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    sh deploy/deploy.sh --skip-desktop --skip-apk "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
}
mode_of() { stat -f %Lp "$1" 2>/dev/null || stat -c %a "$1"; }

# 1. 没有 volc-tts.json：照常部署
deploy
check '没有 volc-tts.json：部署成功' [ "$RC" = 0 ]
check '没有 volc-tts.json：服务器上没有 tts 目录' [ ! -e "$ROOT/tts" ]

# 2. 有了：带上去
printf '{"apiKey":"k-demo-1","resourceId":"seed-tts-2.0","speaker":"zh_female_vv_uranus_bigtts"}\n' >"$CFG"
deploy
check '有 volc-tts.json：部署成功' [ "$RC" = 0 ]
check '有 volc-tts.json：说了带上去' has '这次一起带上去'
check '放到了 $ROOT/tts/volc.json，内容一样' cmp -s "$CFG" "$ROOT/tts/volc.json"
check 'volc.json 权限 640（含密钥）' [ "$(mode_of "$ROOT/tts/volc.json")" = 640 ]
check 'tts 目录权限 750' [ "$(mode_of "$ROOT/tts")" = 750 ]
check '部署日志说已更新' has '云端语音配置（火山豆包 TTS）已更新'

# 3. 没变：不带
deploy
check '没变：部署成功' [ "$RC" = 0 ]
check '没变：不带' sh -c "! grep -q '这次一起带上去' '$T/out'"

# 4. --status 显示服务器上有
deploy --status
check '--status：显示服务器上有配置' has '云端语音配置（火山豆包 TTS）：服务器上有'

# 5. 坏 JSON：不部署
printf '{bad' >"$CFG"
deploy
check '坏 JSON：不部署' [ "$RC" != 0 ]
check '坏 JSON：说明原因' has '不是合法的 JSON'
check '坏 JSON：服务器上还是上一份' grep -q '"k-demo-1"' "$ROOT/tts/volc.json"

echo
echo "$OK 通过，$BAD 失败"
[ "$BAD" = 0 ]
