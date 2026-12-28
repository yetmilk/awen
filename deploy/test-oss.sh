#!/bin/sh
# deploy.sh 和公开仓同步（scripts/oss-sync.mjs）联动的本地测试（不连服务器、不连 GitHub）：DEPLOY_LOCAL=1，DEPLOY_OSS_SYNC 换成假脚本记参数。
#   sh deploy/test-oss.sh
# 测：--status 顺带显示公开仓同步状态（读不到只提示、不失败；本机测试默认不看）；
#     --oss 部署成功后带着这次的提交和版本号同步，DEPLOY_OSS_ARGS 原样带上；同步失败不改部署结果；不加 --oss 不同步
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-oss-test.XXXXXX")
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
HEAD_SHA=$(git rev-parse HEAD)

ROOT="$T/root"
mkdir -p "$ROOT/relay/data" "$ROOT/android" "$T/bin" "$T/backups"
echo '[]' >"$ROOT/relay/data/sessions.json"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$HEAD_SHA" >"$ROOT/VERSION"
printf '#!/bin/sh\nexit 0\n' >"$T/bin/systemctl"
# 假的同步脚本：把参数记下来；FAKE_OSS_FAIL=1 时失败
cat >"$T/bin/oss" <<'EOS'
#!/bin/sh
echo "$*" >>"$FAKE_OSS_LOG"
[ "$*" = "--status --brief" ] && echo "公开仓 示例：落后私有仓 main 3 个提交"
[ "${FAKE_OSS_FAIL:-}" = 1 ] && { echo "假的同步失败" >&2; exit 1; }
exit 0
EOS
chmod +x "$T/bin/systemctl" "$T/bin/oss"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM
export FAKE_OSS_LOG="$T/oss.log"

deploy() {
  : >"$FAKE_OSS_LOG"
  DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_JOURNALD_CONF="$T/journald/errand.conf" DEPLOY_OSS_SYNC="$T/bin/oss" \
    sh deploy/deploy.sh --skip-desktop --skip-apk "$@" >"$T/out" 2>&1 </dev/null
  RC=$?
}

# 1. --status：本机测试默认不看公开仓
deploy --status
check '--status 成功' [ "$RC" = 0 ]
check '本机测试默认不调同步脚本' [ ! -s "$FAKE_OSS_LOG" ]
# 2. --status + DEPLOY_OSS_STATUS=1：显示同步状态
DEPLOY_OSS_STATUS=1 deploy --status
check '--status 显示公开仓落后几个提交' grep -q '公开仓 示例：落后私有仓 main 3 个提交' "$T/out"
check '调的是 --status --brief' grep -qx -- '--status --brief' "$FAKE_OSS_LOG"
# 3. 读不到：只提示一句，--status 照样成功
DEPLOY_OSS_STATUS=1 FAKE_OSS_FAIL=1 deploy --status
check '读不到时 --status 还是成功' [ "$RC" = 0 ]
check '读不到时提示一句' grep -q '公开仓：读不到同步状态' "$T/out"

# 4. 不加 --oss：部署成功、不同步
deploy
check '部署成功' [ "$RC" = 0 ]
[ "$RC" = 0 ] || cat "$T/out"
check '不加 --oss 不同步' [ ! -s "$FAKE_OSS_LOG" ]

# 5. --oss：带提交号和这次的版本号，DEPLOY_OSS_ARGS 原样带上
DEPLOY_OSS_ARGS='--merge' deploy --oss
VER=$(sed -n 's/^.*部署成功.*版本 \([0-9.]*\).*$/\1/p' "$T/out" | head -n 1)
[ -n "$VER" ] || VER=$(sed -n 's/^.*（版本 \([0-9.]*\)）.*$/\1/p' "$T/out" | head -n 1)
check '--oss 部署成功' [ "$RC" = 0 ]
check "--oss 带上提交号和版本号（${VER}）" grep -qx -- "--ref $HEAD_SHA --version $VER --merge" "$FAKE_OSS_LOG"
check '版本号是 YYYY.MM.DD.N' sh -c "printf '%s' '$VER' | grep -qE '^[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+\$'"
[ "$BAD" = 0 ] || { cat "$T/out"; cat "$FAKE_OSS_LOG"; }

# 6. 同步失败：部署结果不变，提示怎么补
FAKE_OSS_FAIL=1 deploy --oss
check '同步失败时部署还是成功' [ "$RC" = 0 ]
check '同步失败有提示' grep -q '同步到公开仓没成功' "$T/out"

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
