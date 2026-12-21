#!/bin/sh
# deploy.sh 保留期限部分的本地测试（不连服务器）：DEPLOY_LOCAL=1 把临时目录当服务器。
#   sh deploy/test-retention.sh
# 测：部署备份默认只留最近 2 份（code / data / data-failed 各算各的）；数据备份不打包 relay 存的图片 / 附件副本（交互稿照样备份）；
#     回滚时数据换回备份、副本目录不丢；系统日志上限写进 journald 的 drop-in、重启 journald（内容没变不重复重启）；
#     电脑端安装包按版本默认只留最新 1 个（latest.json 指着的留着）
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-ret-test.XXXXXX")
OK=0
BAD=0
check() { # check <描述> <命令…>
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; fi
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
D="$ROOT/relay/data"
mkdir -p "$D/uploads/files" "$D/deliverables/files" "$D/artifacts/files" "$D/events" "$ROOT/android" "$T/bin" "$T/backups"
echo '[]' >"$D/sessions.json"
echo blob >"$D/uploads/files/u1"
echo blob >"$D/deliverables/files/d1-file"
echo '<p>稿</p>' >"$D/artifacts/files/a1-v1.html"
echo '{}' >"$D/events/s1.jsonl"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$(git rev-parse HEAD)" >"$ROOT/VERSION"
printf '{"versionCode":%s,"file":"errand-android-%s.apk","src":"%s","commit":"x"}\n' "$(sh android-app/build-apk.sh --version-code HEAD)" "$(sh android-app/build-apk.sh --version-code HEAD)" "$(sh android-app/build-apk.sh --fingerprint HEAD)" >"$ROOT/android/android.json"
# 假 systemctl：记下调用
printf '#!/bin/sh\necho "$*" >>"%s/systemctl.log"\nexit 0\n' "$T" >"$T/bin/systemctl"
chmod +x "$T/bin/systemctl"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
DEAD=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM

# 电脑端：5 个版本的安装包（v1 最旧），latest.json 指着最旧的 v1（比如新版本打包有问题又换回了 v1）
A="$ROOT/desktop/app"
mkdir -p "$A"
i=0
for v in 2026.101.1 2026.101.2 2026.101.3 2026.101.4 2026.101.5; do
  i=$((i + 1))
  for f in "Awen-$v-arm64-mac.zip" "Awen-$v-arm64.dmg" "Awen-Setup-$v-x64.exe"; do echo x >"$A/$f"; touch -t "20260101000$i" "$A/$f"; done
done
printf '{\n  "version": "2026.101.1",\n  "files": {\n    "darwin-arm64": { "file": "Awen-2026.101.1-arm64-mac.zip" },\n    "win32-x64": { "file": "Awen-Setup-2026.101.1-x64.exe" }\n  }\n}\n' >"$A/latest.json"

deploy() {
  DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:${HP:-$PORT}" DEPLOY_HEALTH_TIMEOUT="${HT:-10}" DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_JOURNALD_CONF="$T/journald/errand.conf" DEPLOY_JOURNAL_MAX="${JM:-200M}" \
    sh deploy/deploy.sh --skip-desktop "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
  [ -n "${KEEP:-}" ] && cp "$T/out" "$KEEP/out.$(date +%s)" 2>/dev/null
}
commit_push() { echo "// $1" >>relay/src/server.ts && git add -A && git commit -qm "$1" && git push -q origin HEAD:main 2>/dev/null && git fetch -q origin; }

# 1. 第一次部署
deploy
check '部署成功' [ "$RC" = 0 ]
[ "$RC" = 0 ] || cat "$T/out"
DATA=$(ls -1t "$T/backups"/data-2*.tgz | head -1)
tar -tzf "$DATA" >"$T/list"
check '数据备份里有会话、交互稿' grep -q 'data/artifacts/files/a1-v1.html' "$T/list"
check '数据备份里有 events' grep -q 'data/events/s1.jsonl' "$T/list"
check '数据备份不打包附件副本' sh -c "! grep -q 'data/uploads/files' '$T/list'"
check '数据备份不打包成品副本' sh -c "! grep -q 'data/deliverables/files' '$T/list'"
check 'journald 上限写进 drop-in' grep -q '^SystemMaxUse=200M$' "$T/journald/errand.conf"
check '重启了 journald' grep -q 'restart systemd-journald' "$T/systemctl.log"
check '日志里说了' has '系统日志上限设为 200M'
N=$(ls "$A" | grep -c '^Awen-')
check "电脑端只留最新 1 个版本 + latest 指着的（$N 个文件）" [ "$N" = 5 ]
check '电脑端：最新的版本在' [ -f "$A/Awen-2026.101.5-arm64.dmg" ] && [ -f "$A/Awen-2026.101.5-arm64-mac.zip" ]
check '电脑端：v4、v3 删了' [ ! -f "$A/Awen-2026.101.4-arm64-mac.zip" ] && [ ! -f "$A/Awen-2026.101.3-arm64-mac.zip" ]
check '电脑端：latest 没指着的 v1 dmg 删了' [ ! -f "$A/Awen-2026.101.1-arm64.dmg" ]
check '电脑端：latest 指着的 v1 在' [ -f "$A/Awen-2026.101.1-arm64-mac.zip" ] && [ -f "$A/Awen-Setup-2026.101.1-x64.exe" ]
check '电脑端：v2 删了' [ ! -f "$A/Awen-2026.101.2-arm64.dmg" ]

# 2. 再部署 4 次：备份只留 2 份；journald 内容没变不再重启
: >"$T/systemctl.log"
for i in 1 2 3 4; do commit_push "r$i"; sleep 1; deploy; done
check '多次部署都成功' [ "$RC" = 0 ]
check "code 备份留 2 份（$(ls "$T/backups" | grep -c '^code-')）" [ "$(ls "$T/backups" | grep -c '^code-')" = 2 ]
check "data 备份留 2 份（$(ls "$T/backups" | grep -c '^data-2')）" [ "$(ls "$T/backups" | grep -c '^data-2')" = 2 ]
check '日志里说了删旧备份' has '删掉旧备份'
check 'journald 没变就不重启' sh -c "! grep -q journald '$T/systemctl.log'"
JM=150M deploy
check '改了上限：重新写、重启' grep -q '^SystemMaxUse=150M$' "$T/journald/errand.conf"

# 3. 回滚：健康检查失败，数据换回备份，附件 / 成品副本目录不丢
echo 新数据 >"$D/new-file"
echo blob2 >"$D/uploads/files/u2"
commit_push 'bad'
sleep 1
HP=$DEAD HT=2 deploy
check '健康检查失败：回滚（退出码 6）' [ "$RC" = 6 ]
check '数据换回了部署前的备份' [ -f "$D/sessions.json" ] && [ -f "$D/artifacts/files/a1-v1.html" ]
check '附件副本目录还在（备份里没有它，从现在的数据挪回来）' [ -f "$D/uploads/files/u1" ] && [ -f "$D/uploads/files/u2" ]
check '成品副本目录还在' [ -f "$D/deliverables/files/d1-file" ]
check '没留下临时目录' [ ! -e "$ROOT/relay/.data-restore" ]
check 'data-failed 备份另算，不挤掉 data 备份' [ "$(ls "$T/backups" | grep -c '^data-2')" = 2 ] && [ "$(ls "$T/backups" | grep -c '^data-failed-')" = 1 ]

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
