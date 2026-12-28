#!/bin/sh
# 上线班次的本地测试（不连服务器）：真的 deploy.sh / window.sh / deploy-remote.sh，DEPLOY_LOCAL=1 把临时目录当服务器。
#   sh deploy/test-window.sh
# 测：平时只排队；到点把几个事项攒的改动合成一次部署；没有新改动不部署；一班只上一次；急事随时上、要写原因、有记录；能查提交上了没有
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-window-test.XXXXXX")
OK=0
BAD=0
check() { name=$1; shift; if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; tail -8 "$T/out"; fi; }

git init -q --bare "$T/origin.git"
mkdir -p "$T/state"
git clone -q "$TOP" "$T/state/repo" 2>/dev/null
cd "$T/state/repo" || exit 1
for f in deploy.sh deploy-remote.sh slots.mjs window.sh; do cp "$TOP/deploy/$f" "deploy/$f"; done
git config user.name tester; git config user.email t@example.com
git add -A; git commit -qm base || true
git remote set-url origin "$T/origin.git"
git push -q origin HEAD:refs/heads/main 2>/dev/null; git fetch -q origin
BASE=$(git rev-parse HEAD)

ROOT="$T/root"
mkdir -p "$ROOT/relay/data" "$ROOT/android" "$T/bin" "$T/tmp"
echo '[]' >"$ROOT/relay/data/sessions.json"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$BASE" >"$ROOT/VERSION"
printf '{"versionCode":1,"file":"errand-android-1.apk","src":"%s","commit":"x"}\n' "$(sh android-app/build-apk.sh --fingerprint HEAD)" >"$ROOT/android/android.json"
# 每次停服务记一笔：数一共断了几次；有 broken 文件时当成服务起不来
cat >"$T/bin/systemctl" <<EOF
#!/bin/sh
[ "\$1" = stop ] && echo x >>"$T/stops"
[ "\$1" = is-active ] && [ -f "$T/broken" ] && exit 1
exit 0
EOF
printf '#!/bin/sh\nmkdir -p "$1/agent" && echo "{}" >"$1/agent/latest.json"\n' >"$T/bin/pack"
chmod +x "$T/bin/systemctl" "$T/bin/pack"
: >"$T/stops"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e 'const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version")r.end(JSON.stringify({commit:JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8")).commit}));else r.end("ok")}).listen(+process.argv[1])' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM
export TMPDIR="$T/tmp" DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
  DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" DEPLOY_DESKTOP_BUILD="$T/bin/pack" \
  DEPLOY_STATE_DIR="$T/state" DEPLOY_WINDOWS=05:00,13:00 DEPLOY_WINDOW_RETRY=0 \
  ERRAND_IOS_CONFIG="$T/none" ERRAND_VOLC_TTS_CONFIG="$T/none"
deploy() { SLOTS_NOW=$1; export SLOTS_NOW; shift; sh deploy/deploy.sh "$@" >"$T/out" 2>&1 </dev/null; RC=$?; }
window() { SLOTS_NOW=$1; export SLOTS_NOW; sh deploy/window.sh run >"$T/out" 2>&1 </dev/null; RC=$?; }
stops() { wc -l <"$T/stops" | tr -d ' '; }
live() { sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' "$ROOT/VERSION"; }
push() { echo "$1" >>relay/src/zz-test.txt; git add relay/src/zz-test.txt; git commit -qm "$1"; git push -q origin HEAD:refs/heads/main 2>/dev/null; git rev-parse HEAD; }

A=$(push a)
deploy 2026-12-25T09:00+08:00
check '平时：只排队，不部署（退出码 13）' [ "$RC $(stops) $(live)" = "13 0 $BASE" ]
check '告诉执行 AI 怎么等：提交 + 最晚时间' grep -q "等上线 $(printf '%.12s' "$A") 最晚 2026-12-25T06:30Z" "$T/out"
deploy 2026-12-25T09:00+08:00 --live
check '--live：还没上（13）' [ "$RC" = 13 ]
B=$(push b)
C=$(push c)
window 2026-12-25T12:59+08:00
check '没到点：不部署' [ "$(stops) $(live)" = "0 $BASE" ]
window 2026-12-25T13:00:02+08:00
check '到点：三个改动合成一次部署' [ "$RC $(stops) $(live)" = "0 1 $C" ]
check '带上了包含的提交清单' [ "$(grep -cE "$A|$B|$C" "$ROOT/relay/COMMITS")" = 3 ]
deploy 2026-12-25T13:05+08:00 --live "$A"
check '--live：攒着的也算上线了（0）' [ "$RC" = 0 ]
D=$(push d)
window 2026-12-25T13:20+08:00
check '同一班不上第二次' [ "$(stops) $(live)" = "1 $C" ]
deploy 2026-12-25T15:00+08:00 --urgent
check '急事不写原因：拒绝' [ "$RC $(stops)" = "1 1" ]
deploy 2026-12-25T15:00+08:00 --urgent "   "
check '急事原因全是空格：拒绝' [ "$RC $(stops)" = "1 1" ]
deploy 2026-12-25T15:00+08:00 --urgent "成员登录不上"
check '急事：马上上' [ "$RC $(stops) $(live)" = "0 2 $D" ]
deploy 2026-12-25T15:01+08:00 --status
check '急事的原因查得到' grep -q '急事上线：.*成员登录不上' "$T/out"
window 2026-12-26T05:00:01+08:00
check '没有新改动：不部署' [ "$RC $(stops)" = "0 2" ]
E1=$(push e)
touch "$T/broken"
export DEPLOY_HEALTH_TIMEOUT=2
window 2026-12-26T13:00:01+08:00
check '起不来：回滚，这一班没上成' [ "$RC $(live)" = "1 $D" ]
check '回滚后提交清单也是旧的' [ "$(grep -c "$E1" "$ROOT/relay/COMMITS")" = 0 ]
check '记下了没上成' grep -q '没上成（退出码 6）' "$T/state/last"
rm "$T/broken"
window 2026-12-26T13:30+08:00
check '同一班里修好了：还能再上' [ "$RC $(live)" = "0 $E1" ]
unset DEPLOY_WINDOWS
F=$(push f)
deploy 2026-12-26T09:00+08:00
check '没配班次（别人自己搭的）：照旧随时部署' [ "$(live)" = "$F" ]

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
