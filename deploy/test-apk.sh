#!/bin/sh
# deploy.sh 带安卓安装包的本地测试（不连服务器、不真打包）：DEPLOY_LOCAL=1 把临时目录当服务器，DEPLOY_APK_BUILD 用假打包脚本。
#   sh deploy/test-apk.sh
# 测：服务器上还没有安装包时打包并放上去；原生部分没改不打包；改了没加 versionCode 拒绝部署；--skip-apk 只部署服务器；
#     打包失败时不部署并说明原因；加了 versionCode 打新包、旧包保留；--status 显示安装包；
#     版本号 YYYY.MM.DD.N：每次部署成功加 1、没部署成的不占号、写进 VERSION 和 VERSIONS、安装包的 versionName 就是它
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-apk-test.XXXXXX")
OK=0
BAD=0
check() { # check <描述> <命令…>
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; fi
}
has() { grep -q -- "$1" "$T/out"; }

# 电脑端更新包另有 deploy/test-desktop.sh 测，这里都加 --skip-desktop
# 仓库：克隆当前提交，盖上工作区里这次改的文件，推到一个本地 bare 仓库当 origin
git init -q --bare "$T/origin.git"
git clone -q "$TOP" "$T/repo" 2>/dev/null
for f in deploy/deploy.sh deploy/deploy-remote.sh android-app/build-apk.sh android-app/signing-cert.sha256 android-app/android/app/build.gradle; do
  cp "$TOP/$f" "$T/repo/$f"
done
cd "$T/repo"
git config user.name tester
git config user.email t@example.com
git add -A
git commit -qm 'test base' || true
git remote set-url origin "$T/origin.git"
git push -q origin HEAD:main 2>/dev/null
git fetch -q origin
git checkout -q -B main origin/main

# 假服务器
ROOT="$T/root"
mkdir -p "$ROOT/relay/data" "$T/bin"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$(git rev-parse HEAD)" >"$ROOT/VERSION"
cat >"$T/bin/systemctl" <<'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$T/bin/systemctl"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM

# 假打包：按 build-apk.sh 的约定写 errand-android-<vc>.apk 和 android.json；BUILD_FAIL=1 时失败
cat >"$T/bin/build" <<'EOF'
#!/bin/sh
[ -n "${BUILD_FAIL:-}" ] && { echo '打包失败：找不到 Android SDK（假的）' >&2; exit 1; }
mkdir -p "$1"
VC=$(sh android-app/build-apk.sh --version-code HEAD)
SRC=$(sh android-app/build-apk.sh --fingerprint HEAD)
echo "apk $VC $SRC" >"$1/errand-android-$VC.apk"
SIZE=$(wc -c <"$1/errand-android-$VC.apk" | tr -d ' ')
printf '{"versionCode":%s,"versionName":"%s","file":"errand-android-%s.apk","size":%s,"sha256":"%s","src":"%s","commit":"%s"}\n' "$VC" "${ERRAND_VERSION_NAME:-1.$VC}" "$VC" "$SIZE" "$(shasum -a 256 "$1/errand-android-$VC.apk" | cut -d' ' -f1)" "$SRC" "$(git rev-parse HEAD)" >"$1/android.json"
echo "假打包 versionCode $VC"
EOF
chmod +x "$T/bin/build"

deploy() {
  DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_APK_BUILD="$T/bin/build" sh deploy/deploy.sh --skip-desktop "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
}
commit_push() { # commit_push <说明>
  git add -A && git commit -qm "$1" && git push -q origin HEAD:main 2>/dev/null && git fetch -q origin
}
set_vc() { sed -i.bak "s/^\([[:space:]]*versionCode[[:space:]]*\)[0-9]*/\1$1/" android-app/android/app/build.gradle && rm -f android-app/android/app/build.gradle.bak; }

VC0=$(sh android-app/build-apk.sh --version-code HEAD)
DAY=$(TZ=Asia/Shanghai date +%Y.%m.%d)
ver_is() { grep -q "\"version\":\"$DAY.$1\"" "$ROOT/VERSION"; }

# 1. 服务器上还没有安装包：打包并放上去
deploy
check '第一次：部署成功' [ "$RC" = 0 ]
check '第一次：打了包' has '假打包'
check '第一次：安装包放到了 $ROOT/android' [ -f "$ROOT/android/errand-android-$VC0.apk" ]
check '第一次：android.json 在' grep -q "\"versionCode\":$VC0" "$ROOT/android/android.json"
check '第一次：版本号是当天第 1 个' ver_is 1
check '第一次：VERSIONS 记了一行' [ "$(grep -c "^$DAY.1 $(git rev-parse HEAD) " "$ROOT/VERSIONS")" = 1 ]
check '第一次：安装包 versionName 是版本号' grep -q "\"versionName\":\"$DAY.1\"" "$ROOT/android/android.json"
check '第一次：输出里有版本号' has "部署成功：版本 $DAY.1"

# 2. 只改服务器代码：不打包
echo '// x' >>relay/src/server.ts
commit_push 'server only'
deploy
check '只改服务器：部署成功' [ "$RC" = 0 ]
check '只改服务器：没打包' sh -c "! grep -q '假打包' '$T/out'"
check '只改服务器：说明原生部分没改' has '原生部分没改'
check '只改服务器：版本号加 1' ver_is 2

# 3. 改了原生代码、没加 versionCode：拒绝
echo '<!-- x -->' >>android-app/www/offline.html
commit_push 'native without bump'
BEFORE=$(cat "$ROOT/VERSION")
deploy
check '原生改了没加版本号：退出码 10' [ "$RC" = 10 ]
check '原生改了没加版本号：说清楚要改成几' has "versionCode 改成 $((VC0 + 1))"
check '原生改了没加版本号：线上没动' [ "$(cat "$ROOT/VERSION")" = "$BEFORE" ]

# 4. --skip-apk：只部署服务器
deploy --skip-apk
check '--skip-apk：部署成功' [ "$RC" = 0 ]
check '--skip-apk：提示不发新安装包' has '这次不发新安装包'
check '--skip-apk：安装包还是旧的' grep -q "\"versionCode\":$VC0" "$ROOT/android/android.json"
check '--skip-apk：被拒的那次不占号，这次是 3' ver_is 3

# 5. 加了 versionCode，但这台电脑打不了包：不部署，说明原因
set_vc $((VC0 + 1))
commit_push 'bump'
BEFORE=$(cat "$ROOT/VERSION")
export BUILD_FAIL=1
deploy
unset BUILD_FAIL
check '打包失败：退出码 10' [ "$RC" = 10 ]
check '打包失败：说明原因和 --skip-apk' has '安卓安装包没打出来'
check '打包失败：线上没动' [ "$(cat "$ROOT/VERSION")" = "$BEFORE" ]

# 6. 能打包：新包放上去，旧包保留
deploy
check '加了版本号：部署成功' [ "$RC" = 0 ]
check '加了版本号：新安装包' grep -q "\"versionCode\":$((VC0 + 1))" "$ROOT/android/android.json"
check '加了版本号：旧安装包保留' [ -f "$ROOT/android/errand-android-$VC0.apk" ]
check '加了版本号：服务器端说放好了' has 'App 里会提示更新'
check '加了版本号：打包失败那次不占号，这次是 4' ver_is 4
check '加了版本号：新安装包 versionName 是 4' grep -q "\"versionName\":\"$DAY.4\"" "$ROOT/android/android.json"
check 'VERSIONS 一共 4 行' [ "$(wc -l <"$ROOT/VERSIONS" | tr -d ' ')" = 4 ]

# 7. --status
deploy --status
check '--status 显示安装包' has "errand-android-$((VC0 + 1)).apk"
check '--status 显示线上版本号' has "版本 $DAY.4"

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
