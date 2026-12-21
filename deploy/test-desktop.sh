#!/bin/sh
# deploy.sh 带电脑端更新包的本地测试（不连服务器、不真打包）：DEPLOY_LOCAL=1 把临时目录当服务器，DEPLOY_DESKTOP_BUILD 用假打包脚本。
#   sh deploy/test-desktop.sh
# 测：服务器上还没有更新包时打包并放上去（版本号 = 这次的 YYYY.MM.DD.N 换成 YYYY.MMDD.N）；只改服务器不打包；只改接活程序只打接活程序；
#     打包失败不拦服务器部署（服务器照常更新、退出码 12、更新包不动），下次部署再打；--skip-desktop；放的时候出错不回滚服务器（退出码 12）；
#     旧版本文件默认只留最新 1 个版本（DEPLOY_DESKTOP_KEEP 可改回多留）；--status 显示电脑端版本；安卓安装包的流程不受影响（没改原生部分不打包）
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-desk-test.XXXXXX")
OK=0
BAD=0
check() { # check <描述> <命令…>
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; fi
}
has() { grep -q -- "$1" "$T/out"; }
hasnt() { ! grep -q -- "$1" "$T/out"; }

# 仓库：克隆当前提交，盖上工作区里这次改的文件，推到一个本地 bare 仓库当 origin
git init -q --bare "$T/origin.git"
git clone -q "$TOP" "$T/repo" 2>/dev/null
for f in deploy/deploy.sh deploy/deploy-remote.sh; do cp "$TOP/$f" "$T/repo/$f"; done
mkdir -p "$T/repo/desktop-app/scripts" && cp "$TOP/desktop-app/scripts/release.mjs" "$T/repo/desktop-app/scripts/release.mjs"
cd "$T/repo"
git config user.name tester
git config user.email t@example.com
git add -A
git commit -qm 'test base' || true
git remote set-url origin "$T/origin.git"
git push -q origin HEAD:main 2>/dev/null
git fetch -q origin
git checkout -q -B main origin/main

# 假服务器（安卓安装包先放好“和当前一样”的，这样安卓那边不打包）
ROOT="$T/root"
mkdir -p "$ROOT/relay/data" "$ROOT/android" "$T/bin"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$(git rev-parse HEAD)" >"$ROOT/VERSION"
printf '{"versionCode":%s,"file":"errand-android-%s.apk","src":"%s","commit":"x"}\n' "$(sh android-app/build-apk.sh --version-code HEAD)" "$(sh android-app/build-apk.sh --version-code HEAD)" "$(sh android-app/build-apk.sh --fingerprint HEAD)" >"$ROOT/android/android.json"
printf '#!/bin/sh\nexit 0\n' >"$T/bin/systemctl"
chmod +x "$T/bin/systemctl"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM

# 假打包：参数同 release.mjs；版本换算用真的 release.mjs 里的 semverOf。BUILD_FAIL=1 失败；BAD_NAME=1 生成一个不认识的文件名
cat >"$T/bin/build" <<'EOF'
#!/bin/sh
[ -n "${BUILD_FAIL:-}" ] && { echo '打包失败：没有 desktop-app/node_modules（假的）' >&2; exit 1; }
out=$1; shift; ver=''; agent=''; app=''; asrc=''; psrc=''
while [ $# -gt 0 ]; do
  case "$1" in --version) ver=$2; shift ;; --agent) agent=1 ;; --app) app=1 ;; --agent-src) asrc=$2; shift ;; --app-src) psrc=$2; shift ;; esac
  shift
done
v=$(node -e 'const m=/^(\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d+)$/.exec(process.argv[1]);console.log(`${+m[1]}.${m[2]*100+ +m[3]}.${+m[4]}`)' "$ver")
if [ -n "$agent" ]; then
  mkdir -p "$out/agent"
  for t in darwin-arm64 darwin-x64 win32-x64; do echo "agent $v $t" >"$out/agent/errand-agent-$v-$t.tgz"; done
  [ -n "${BAD_NAME:-}" ] && echo x >"$out/agent/evil.sh"
  printf '{\n  "version": "%s",\n  "commit": "%s",\n  "src": "%s",\n  "files": {\n    "darwin-arm64": { "file": "errand-agent-%s-darwin-arm64.tgz" },\n    "win32-x64": { "file": "errand-agent-%s-win32-x64.tgz" }\n  }\n}\n' "$v" "$(git rev-parse HEAD)" "$asrc" "$v" "$v" >"$out/agent/latest.json"
fi
if [ -n "$app" ]; then
  mkdir -p "$out/app"
  echo "zip $v" >"$out/app/Awen-$v-arm64-mac.zip"; echo "dmg $v" >"$out/app/Awen-$v-arm64.dmg"; echo "exe $v" >"$out/app/Awen-Setup-$v-x64.exe"
  printf '{\n  "version": "%s",\n  "commit": "%s",\n  "src": "%s",\n  "files": {\n    "darwin-arm64": { "file": "Awen-%s-arm64-mac.zip" },\n    "darwin-arm64-dmg": { "file": "Awen-%s-arm64.dmg" },\n    "win32-x64": { "file": "Awen-Setup-%s-x64.exe" }\n  }\n}\n' "$v" "$(git rev-parse HEAD)" "$psrc" "$v" "$v" "$v" >"$out/app/latest.json"
fi
echo "假打包 $v${agent:+ agent}${app:+ app}"
EOF
chmod +x "$T/bin/build"

deploy() {
  DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_DESKTOP_BUILD="$T/bin/build" sh deploy/deploy.sh "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
  cat "$T/out" >>"$T/all.log"
  [ -n "${KEEP:-}" ] && cp "$T/out" "$KEEP/out.$(date +%s%N)" 2>/dev/null
}
commit_push() { git add -A && git commit -qm "$1" && git push -q origin HEAD:main 2>/dev/null && git fetch -q origin; }
DAY=$(TZ=Asia/Shanghai date +%Y.%m.%d)
sv() { node -e 'const m=/^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(process.argv[1]);console.log(`${+m[1]}.${m[2]*100+ +m[3]}.${process.argv[2]}`)' "$DAY" "$1"; }
ver_is() { grep -q "\"version\":\"$DAY.$1\"" "$ROOT/VERSION"; }
dver() { sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/desktop/$1/latest.json"; }

# 1. 服务器上还没有更新包：接活程序和桌面 App 都打，部署成功后放上去
deploy
check '第一次：部署成功、退出码 0' [ "$RC" = 0 ]
check '第一次：打了接活程序和桌面 App' has "假打包 $(sv 1) agent app"
check '第一次：接活程序清单放好了' [ "$(dver agent)" = "$(sv 1)" ]
check '第一次：桌面 App 清单放好了' [ "$(dver app)" = "$(sv 1)" ]
check '第一次：安装包文件都在' [ -f "$ROOT/desktop/app/Awen-$(sv 1)-arm64-mac.zip" ] && [ -f "$ROOT/desktop/app/Awen-Setup-$(sv 1)-x64.exe" ] && [ -f "$ROOT/desktop/agent/errand-agent-$(sv 1)-darwin-arm64.tgz" ]
check '第一次：文件权限 644（relay 用户能读）' [ "$(stat -f %Lp "$ROOT/desktop/app/latest.json" 2>/dev/null || stat -c %a "$ROOT/desktop/app/latest.json")" = 644 ]
check '第一次：没留临时文件' [ -z "$(ls -A "$ROOT/desktop/app" | grep '^\.')" ]
check '第一次：安卓没打包' has '原生部分没改'

# 2. 只改服务器：不打电脑端
echo '// x' >>relay/src/server.ts
commit_push 'server only'
deploy
check '只改服务器：部署成功' [ "$RC" = 0 ]
check '只改服务器：说明电脑端没改' has '电脑端（接活程序、桌面 App）没改'
check '只改服务器：没打包' hasnt '假打包'
check '只改服务器：更新包还是第 1 版' [ "$(dver agent)" = "$(sv 1)" ]

# 3. 只改接活程序：只打接活程序，桌面 App 不动
echo '// x' >>agent/src/main.ts
commit_push 'agent only'
deploy
check '只改接活程序：部署成功' [ "$RC" = 0 ]
check '只改接活程序：只打了接活程序' has "假打包 $(sv 3) agent" && hasnt "agent app"
check '只改接活程序：接活程序是第 3 版' [ "$(dver agent)" = "$(sv 3)" ]
check '只改接活程序：桌面 App 还是第 1 版' [ "$(dver app)" = "$(sv 1)" ]
check '只改接活程序：旧版本文件删了（默认只留最新 1 个版本）' [ ! -f "$ROOT/desktop/agent/errand-agent-$(sv 1)-darwin-arm64.tgz" ]
check '只改接活程序：桌面 App 的文件没被误删' [ -f "$ROOT/desktop/app/Awen-$(sv 1)-arm64-mac.zip" ]

# 4. shared 改了（接活程序用到）、打包失败：服务器照常部署，退出码 12，更新包不动
echo '// x' >>shared/protocol.ts
commit_push 'shared'
export BUILD_FAIL=1
deploy
unset BUILD_FAIL
check '打包失败：退出码 12' [ "$RC" = 12 ]
check '打包失败：服务器照常部署（版本号第 4 个）' ver_is 4
check '打包失败：线上是这个提交' grep -q "$(git rev-parse HEAD)" "$ROOT/VERSION"
check '打包失败：说明了原因' has '没有 desktop-app/node_modules（假的）'
check '打包失败：说清楚服务器成功、电脑端没发布' has '服务器部署成功，但电脑端更新包没打出来'
check '打包失败：更新包还是第 3 版' [ "$(dver agent)" = "$(sv 3)" ]

# 5. 下次部署（没改代码，重新部署）再打
deploy
check '再部署：成功' [ "$RC" = 0 ]
[ "$RC" = 0 ] || cat "$T/out"
check '再部署：补打了接活程序' [ "$(dver agent)" = "$(sv 5)" ]

# 6. --skip-desktop
echo '// y' >>agent/src/main.ts
commit_push 'agent 2'
deploy --skip-desktop
check '--skip-desktop：成功' [ "$RC" = 0 ]
check '--skip-desktop：提示不发' has '加了 --skip-desktop'
check '--skip-desktop：没打包' hasnt '假打包'
check '--skip-desktop：更新包没动' [ "$(dver agent)" = "$(sv 5)" ]

# 7. 放的时候出错（不认识的文件）：服务器不回滚，退出码 12，清单不换
export BAD_NAME=1
deploy
unset BAD_NAME
check '放的时候出错：退出码 12' [ "$RC" = 12 ]
check '放的时候出错：服务器部署成功（第 7 个）' ver_is 7
check '放的时候出错：说明了' has '电脑端更新包里有不认识的文件'
check '放的时候出错：清单没换' [ "$(dver agent)" = "$(sv 5)" ]
check '放的时候出错：坏文件没放上去' [ ! -e "$ROOT/desktop/agent/evil.sh" ]

# 8. 再改、部署 3 次：默认只留最新 1 个版本的文件（放失败那次留下的文件也会被清掉）
ALL=0
for i in 1 2; do echo "// $i" >>agent/src/main.ts; commit_push "agent $i"; deploy; [ "$RC" = 0 ] || ALL=1; done
N=$(ls "$ROOT/desktop/agent" | grep -c '\.tgz$')
check "多次部署：接活程序默认只留最新 1 个版本（$N 个文件）" [ "$N" = 3 ]
# DEPLOY_DESKTOP_KEEP 还能改回多留
echo "// 3" >>agent/src/main.ts; commit_push "agent 3"; export DEPLOY_DESKTOP_KEEP=3; deploy; unset DEPLOY_DESKTOP_KEEP; [ "$RC" = 0 ] || ALL=1
check '多次部署：都成功' [ "$ALL" = 0 ]
N=$(ls "$ROOT/desktop/agent" | grep -c '\.tgz$')
check "DEPLOY_DESKTOP_KEEP=3：留 2 个版本（之前的已删，$N 个文件）" [ "$N" = 6 ]
check 'DEPLOY_DESKTOP_KEEP=3：上一版还在' [ -f "$ROOT/desktop/agent/errand-agent-$(sv 9)-win32-x64.tgz" ]
check '多次部署：最新的在' [ -f "$ROOT/desktop/agent/errand-agent-$(sv 10)-win32-x64.tgz" ]
check '多次部署：第 5 版删掉了' [ ! -f "$ROOT/desktop/agent/errand-agent-$(sv 5)-win32-x64.tgz" ]
check '多次部署：桌面 App 第 1 版没被删（它就是最新的）' [ -f "$ROOT/desktop/app/Awen-$(sv 1)-arm64-mac.zip" ]

# 9. --status
deploy --status
check '--status 显示电脑端版本' has "接活程序 $(sv 10)，桌面 App $(sv 1)"

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
