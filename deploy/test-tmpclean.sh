#!/bin/sh
# deploy.sh 部署临时目录清理的本地测试（不连服务器）：DEPLOY_LOCAL=1 把临时目录当服务器，TMPDIR 指到测试目录里。
#   sh deploy/test-tmpclean.sh
# 测：部署成功后本次的上传目录、打包目录都删掉；以前留下的 errand-deploy.*（超过 2 小时没动过）清掉；
#     新的（可能另一个部署正在上传）不动；部署锁被占时没写 rc 的（可能正在跑）不动；不是 errand-deploy.* 的不动
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-tmpclean-test.XXXXXX")
OK=0
BAD=0
check() { # check <描述> <命令…>
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; fi
}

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
TD="$T/tmp"
mkdir -p "$ROOT/relay/data" "$ROOT/android" "$T/bin" "$T/backups" "$TD"
echo '[]' >"$ROOT/relay/data/sessions.json"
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

deploy() {
  TMPDIR="$TD" DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_JOURNALD_CONF="$T/journald/errand.conf" \
    sh deploy/deploy.sh --skip-desktop --skip-apk "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
}
# 3 小时前：超过服务器端的 2 小时，但不到本机打包目录的 1 天（DEPLOY_LOCAL 时两边是同一个 TMPDIR）
OLD_T=$(node -e 'const d=new Date(Date.now()-3*3600e3),p=n=>String(n).padStart(2,"0");console.log(`${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`)')
old() { touch -t "$OLD_T" "$1"/* 2>/dev/null; touch -t "$OLD_T" "$1"; }
take_lock() {
  if command -v flock >/dev/null 2>&1; then
    (exec 9>>"$ROOT/.deploy.lock"; flock -n 9; sleep 6) &
    HOLD=$!
    sleep 1
  else
    mkdir "$ROOT/.deploy.lock.d"
    HOLD=''
  fi
}
drop_lock() {
  [ -n "$HOLD" ] && { kill "$HOLD" 2>/dev/null; wait "$HOLD" 2>/dev/null; }
  rmdir "$ROOT/.deploy.lock.d" 2>/dev/null
  return 0
}

# 以前留下的：上传断了的（只有半个包）、follow 断了的（有 log 和 rc）、跑着没写 rc 的（log 也旧）
mk_leftovers() { # mk_leftovers <目录>
  mkdir -p "$1/errand-deploy.upload" "$1/errand-deploy.done" "$1/errand-deploy.norc" "$1/errand-deploy.fresh" "$1/other-dir"
  echo half >"$1/errand-deploy.upload/payload.tgz"
  echo log >"$1/errand-deploy.done/log"
  echo 0 >"$1/errand-deploy.done/rc"
  echo log >"$1/errand-deploy.norc/log"
  echo x >"$1/errand-deploy.fresh/payload.tgz"
  for d in upload done norc; do old "$1/errand-deploy.$d"; done
  old "$1/other-dir"
}

# 1. 部署锁被占时（start 直接调）：没写 rc 的不动，有 rc 的 / 上传断了的照样清，本次的不动
T2="$T/tmp2"
mkdir -p "$T2"
mk_leftovers "$T2"
mkdir -p "$T2/errand-deploy.cur"
printf "ROOT='%s'\nBY='t'\n" "$ROOT" >"$T2/errand-deploy.cur/params.sh"
take_lock
sh "$T/repo/deploy/deploy-remote.sh" start "$T2/errand-deploy.cur" >/dev/null
# 后台的 deploy 会因为锁被占直接退出（退出码 3），等它写完 rc
for _ in 1 2 3 4 5; do [ -f "$T2/errand-deploy.cur/rc" ] && break; sleep 1; done
check '锁被占：没 rc 的旧目录不动' [ -d "$T2/errand-deploy.norc" ]
check '锁被占：follow 断了的（有 rc）照样清' [ ! -d "$T2/errand-deploy.done" ]
check '锁被占：上传断了的照样清' [ ! -d "$T2/errand-deploy.upload" ]
check '本次目录不动' [ -f "$T2/errand-deploy.cur/params.sh" ]
check '新的不动' [ -d "$T2/errand-deploy.fresh" ]
drop_lock

# 2. 正常部署：旧的都清掉，新的不动，本次的不留
mk_leftovers "$TD"
deploy
check '部署成功' [ "$RC" = 0 ]
[ "$RC" = 0 ] || cat "$T/out"
check '上传断了的旧目录清掉了' [ ! -d "$TD/errand-deploy.upload" ]
check 'follow 断了的旧目录清掉了' [ ! -d "$TD/errand-deploy.done" ]
check '锁没被占：没 rc 的旧目录也清掉了' [ ! -d "$TD/errand-deploy.norc" ]
check '新的（可能正在上传）不动' [ -f "$TD/errand-deploy.fresh/payload.tgz" ]
check '不是 errand-deploy.* 的不动' [ -d "$TD/other-dir" ]
check "本次的打包、上传目录都没留下（剩 $(ls "$TD" | grep -c '^errand-deploy\.') 个）" [ "$(ls "$TD" | grep -c '^errand-deploy\.')" = 1 ]
check '日志里说了' grep -q '清掉了 3 个以前留下的部署临时目录' "$T/out"

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
