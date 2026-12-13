#!/bin/sh
# deploy.sh 更新 Caddy 配置的本地测试（不连服务器）：DEPLOY_LOCAL=1 把临时目录当服务器，caddy、systemctl 用假的。
#   sh deploy/test-caddy.sh
# 测：服务器上的 Caddyfile 和提交里的不一样时校验、换上、reload、留备份；一样时不动；校验不过不换；
#     reload 失败换回原来的；Caddy 没换成只是警告，部署照样成功
set -u
TOP=$(git rev-parse --show-toplevel)
T=$(mktemp -d "${TMPDIR:-/tmp}/errand-caddy-test.XXXXXX")
OK=0
BAD=0
check() { # check <描述> <命令…>
  name=$1
  shift
  if "$@"; then OK=$((OK + 1)); echo "✔ $name"; else BAD=$((BAD + 1)); echo "✘ $name"; fi
}
has() { grep -q -- "$1" "$T/out"; }

# 仓库：克隆当前提交（在临时目录里），盖上工作区里这次改的文件，推到一个本地 bare 仓库当 origin
git init -q --bare "$T/origin.git"
git clone -q "$TOP" "$T/repo" 2>/dev/null
for f in deploy/deploy.sh deploy/deploy-remote.sh deploy/Caddyfile; do cp "$TOP/$f" "$T/repo/$f"; done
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
mkdir -p "$ROOT/relay/data" "$T/bin" "$T/etc"
printf '{"commit":"%s","at":"x","by":"x"}\n' "$(git rev-parse HEAD)" >"$ROOT/VERSION"
# 假 systemctl：记下每次 reload；RELOAD_FAIL 文件在时 reload 失败（只失败一次）
cat >"$T/bin/systemctl" <<EOF
#!/bin/sh
[ "\$1" = reload ] || exit 0
echo "reload \$2" >>'$T/reloads'
[ -f '$T/RELOAD_FAIL' ] && { rm -f '$T/RELOAD_FAIL'; exit 1; }
exit 0
EOF
# 假 caddy：VALIDATE_FAIL 文件在时校验失败
cat >"$T/bin/caddy" <<EOF
#!/bin/sh
[ "\$1" = validate ] || exit 0
[ -f '$T/VALIDATE_FAIL' ] && { echo 'Error: adapting config: bad'; exit 1; }
exit 0
EOF
chmod +x "$T/bin/systemctl" "$T/bin/caddy"
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')
ROOT="$ROOT" node -e '
const fs=require("fs");require("http").createServer((q,r)=>{
  if(q.url==="/api/version"){const v=JSON.parse(fs.readFileSync(process.env.ROOT+"/VERSION","utf8"));r.end(JSON.stringify({commit:v.commit}));}
  else r.end("ok");}).listen(+process.argv[1]);' "$PORT" &
SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$T"' EXIT INT TERM

deploy() {
  DEPLOY_LOCAL=1 DEPLOY_ROOT="$ROOT" DEPLOY_SYSTEMCTL="$T/bin/systemctl" DEPLOY_NPM=true DEPLOY_RUNAS='' \
    DEPLOY_HEALTH_URL="http://127.0.0.1:$PORT" DEPLOY_HEALTH_TIMEOUT=10 DEPLOY_BACKUP_DIR="$T/backups" \
    DEPLOY_CADDYFILE="$T/etc/Caddyfile" DEPLOY_CADDY="$T/bin/caddy" sh deploy/deploy.sh --skip-apk --skip-desktop >"$T/out" 2>&1 </dev/null
  RC=$?
}
reloads() { if [ -f "$T/reloads" ]; then wc -l <"$T/reloads" | tr -d ' '; else echo 0; fi; }
same() { cmp -s deploy/Caddyfile "$T/etc/Caddyfile"; }

# 1. 服务器上是旧配置：校验、换上、reload、留备份
echo 'old config' >"$T/etc/Caddyfile"
deploy
check '不一样：部署成功' [ "$RC" = 0 ]
check '不一样：换成了提交里的 Caddyfile' same
check '不一样：reload 了一次' [ "$(reloads)" = 1 ]
check '不一样：旧配置留了备份' sh -c "grep -qx 'old config' '$T'/etc/Caddyfile.bak-*"
check '不一样：输出说明已更新' has 'Caddy 配置已更新并重载'

# 2. 一样：不动、不 reload
deploy
check '一样：部署成功' [ "$RC" = 0 ]
check '一样：没 reload' [ "$(reloads)" = 1 ]
check '一样：没提 Caddy' sh -c "! grep -q 'Caddy' '$T/out'"

# 3. 校验不过：不换、不 reload，只警告
echo 'old config' >"$T/etc/Caddyfile"
touch "$T/VALIDATE_FAIL"
deploy
rm -f "$T/VALIDATE_FAIL"
check '校验不过：部署照样成功' [ "$RC" = 0 ]
check '校验不过：配置没动' grep -qx 'old config' "$T/etc/Caddyfile"
check '校验不过：没 reload' [ "$(reloads)" = 1 ]
check '校验不过：有警告' has 'Caddyfile 校验没通过'

# 4. reload 失败：换回原来的再 reload
touch "$T/RELOAD_FAIL"
deploy
check 'reload 失败：部署照样成功' [ "$RC" = 0 ]
check 'reload 失败：换回了原来的配置' grep -qx 'old config' "$T/etc/Caddyfile"
check 'reload 失败：换回后又 reload 了一次' [ "$(reloads)" = 3 ]
check 'reload 失败：有警告' has 'Caddy 配置没更新'

echo "通过 ${OK}，失败 $BAD"
[ "$BAD" = 0 ]
