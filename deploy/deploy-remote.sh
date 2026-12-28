#!/bin/sh
# 服务器端的部署步骤，由 deploy/deploy.sh 经 ssh 调用。不要手动运行，也不要单独拷到服务器上。
#   sh deploy-remote.sh status <ROOT>     打印线上版本、部署锁、上次部署被打断留下的 .prev
#   sh deploy-remote.sh deploy <目录>     目录里有 params.sh、payload.tgz（deploy.sh 打的包）
#   sh deploy-remote.sh start <目录>      在后台（脱离 ssh）跑 deploy，日志写到 <目录>/log，退出码写到 <目录>/rc
#   sh deploy-remote.sh follow <目录>     跟着打印 <目录>/log，deploy 结束后按它的退出码退出（ssh 断了不影响后台的 deploy）
# 退出码：0 成功；3 部署锁被占用；4 线上版本和检查时不一样了（期间有人部署）；6 健康检查失败 / 被打断，已回滚；
#         8 上次部署被打断、留下了 .prev（要人看一下）；11 服务器部署成功，但安卓安装包没放上去；其他 出错
set -u
# ssh 断了往已经关掉的管道里写不能把脚本杀掉（换到一半）
trap '' PIPE

MODE=${1:-}

# ---------- 部署锁：有 flock 用 flock（进程没了锁自动释放），没有（本机测试的 macOS）用 mkdir ----------
LOCK_KIND=''
lock_holder() {
  cat "$ROOT/.deploy.lock.holder" 2>/dev/null | head -1
}
lock_held() {
  if command -v flock >/dev/null 2>&1; then
    [ -e "$ROOT/.deploy.lock" ] || return 1
    flock -n "$ROOT/.deploy.lock" true 2>/dev/null && return 1
    return 0
  fi
  [ -d "$ROOT/.deploy.lock.d" ]
}
lock_take() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>>"$ROOT/.deploy.lock"
    flock -n 9 || return 1
    LOCK_KIND=flock
  else
    mkdir "$ROOT/.deploy.lock.d" 2>/dev/null || return 1
    LOCK_KIND=dir
  fi
  printf '%s，%s 开始\n' "$BY" "$(date '+%Y-%m-%d %H:%M:%S %Z')" >"$ROOT/.deploy.lock.holder"
}
lock_release() {
  [ -n "$LOCK_KIND" ] || return 0
  rm -f "$ROOT/.deploy.lock.holder"
  [ "$LOCK_KIND" = dir ] && rmdir "$ROOT/.deploy.lock.d" 2>/dev/null
  LOCK_KIND=''
  return 0
}

json_field() { # json_field <文件> <字段>：VERSION 是一行一个字段的简单 JSON
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" 2>/dev/null | head -1
}

json_num() { # json_num <文件> <字段>：数字字段
  sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p" "$1" 2>/dev/null | head -1
}

# ---------- 产品版本号 YYYY.MM.DD.N：北京时间当天第几次部署（网页、手机、电脑端共用）----------
# VERSION 里写这次的 version；部署成功后在 VERSIONS 末尾记一行“版本 提交 时间”（relay 用它把电脑端的提交换算成版本号）。
# 失败回滚的那次不记，号下次接着用。
VERSION_RE='^[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+$'
used_versions() {
  { cut -d' ' -f1 "$ROOT/VERSIONS" 2>/dev/null; json_field "$ROOT/VERSION" version; } | grep -E "$VERSION_RE"
}
next_version() {
  day=$(TZ=Asia/Shanghai date +%Y.%m.%d)
  n=$(used_versions | sed -n "s/^$(printf '%s' "$day" | sed 's/\./\\./g')\.\([0-9]*\)$/\1/p" | sort -n | tail -1)
  echo "$day.$((${n:-0} + 1))"
}

# 安卓安装包放在 $ROOT/android（不在代码目录里，部署换代码、回滚都不动它；relay 的 appupdate.ts 从这里读）：
# android.json 说明当前版本，安装包保留最近 3 个。部署成功之后才放，放的时候先写临时文件再改名，relay 不会读到半个文件。
install_apk() {
  src="$1/android"
  dst="$ROOT/android"
  name=$(json_field "$src/android.json" file)
  case "$name" in errand-android-*.apk) ;; *) echo "android.json 里的文件名不对：$name"; return 1 ;; esac
  [ -f "$src/$name" ] || { echo "没有 $name"; return 1; }
  mkdir -p "$dst" && chmod 755 "$dst" &&
    cp "$src/$name" "$dst/.$name.tmp" && chmod 644 "$dst/.$name.tmp" && mv "$dst/.$name.tmp" "$dst/$name" &&
    cp "$src/android.json" "$dst/.android.json.tmp" && chmod 644 "$dst/.android.json.tmp" && mv "$dst/.android.json.tmp" "$dst/android.json" || return 1
  ls -1t "$dst"/errand-android-*.apk 2>/dev/null | tail -n +4 | while read -r f; do rm -f "$f"; done
  echo "安卓安装包：${name}（versionCode $(json_num "$dst/android.json" versionCode)）已放到 ${dst}，App 里会提示更新"
}

# iPhone App 的服务器配置（APNs 推送密钥、TestFlight 链接，见 ios-app/README.md）：$ROOT/ios/ios.json，含密钥，只给 relay 读（640，组 remote-claude）。
# deploy.sh 发现本机 ~/.config/errand/ios.json 和服务器上的不一样才带上来；部署成功之后放，relay 按修改时间自己重读，不用重启。
file_sha() { { sha256sum "$1" 2>/dev/null || shasum -a 256 "$1"; } | cut -c1-64; }
install_ios() {
  src="$1/ios/ios.json"
  dst="$ROOT/ios"
  mkdir -p "$dst" && chmod 750 "$dst" && cp "$src" "$dst/.ios.json.tmp" && chmod 640 "$dst/.ios.json.tmp" || return 1
  rm -f "$src"
  if id -g remote-claude >/dev/null 2>&1; then chgrp remote-claude "$dst" "$dst/.ios.json.tmp" || return 1; fi
  mv "$dst/.ios.json.tmp" "$dst/ios.json" || return 1
  echo "iPhone App 配置（APNs 密钥、TestFlight 链接）已更新：$dst/ios.json"
}

# 火山豆包云端语音配置：$ROOT/tts/volc.json，含凭证，只给 relay 读（640，组 remote-claude）。
# deploy.sh 发现本机 ~/.config/errand/volc-tts.json 和服务器上的不一样才带上来；部署成功之后放，relay 按修改时间热重载。
install_volc_tts() {
  src="$1/tts/volc.json"
  dst="$ROOT/tts"
  mkdir -p "$dst" && chmod 750 "$dst" && cp "$src" "$dst/.volc.json.tmp" && chmod 640 "$dst/.volc.json.tmp" || return 1
  rm -f "$src"
  if id -g remote-claude >/dev/null 2>&1; then chgrp remote-claude "$dst" "$dst/.volc.json.tmp" || return 1; fi
  mv "$dst/.volc.json.tmp" "$dst/volc.json" || return 1
  echo "云端语音配置（火山豆包 TTS）已更新：$dst/volc.json"
}

# 电脑端更新包放在 $ROOT/desktop/{agent,app}（relay 的 desktoprelease.ts 从这里读，不登录就能下载）：
# 部署包里有 desktop/<类>/latest.json 才放：先放文件（临时名再改名），最后换 latest.json，客户端不会读到指向半个文件的清单。
# 每类默认只留最新 1 个版本的文件（DESK_KEEP；latest.json 指着的一定保留）。部署成功之后才放。
install_desktop() {
  for kind in agent app; do
    src="$1/desktop/$kind"
    [ -f "$src/latest.json" ] || continue
    dst="$ROOT/desktop/$kind"
    mkdir -p "$dst" && chmod 755 "$ROOT/desktop" "$dst" || return 1
    for f in "$src"/*; do
      name=$(basename "$f")
      [ "$name" = latest.json ] && continue
      case "$name" in errand-agent-*.tgz | awen-agent-*.tgz | Errand-*.zip | Errand-*.dmg | Errand-Setup-*.exe | Awen-*.zip | Awen-*.dmg | Awen-Setup-*.exe) ;; *) echo "电脑端更新包里有不认识的文件：$name"; return 1 ;; esac
      cp "$f" "$dst/.$name.tmp" && chmod 644 "$dst/.$name.tmp" && mv "$dst/.$name.tmp" "$dst/$name" || return 1
    done
    cp "$src/latest.json" "$dst/.latest.json.tmp" && chmod 644 "$dst/.latest.json.tmp" && mv "$dst/.latest.json.tmp" "$dst/latest.json" || return 1
    prune_desktop "$dst"
    echo "电脑端 $kind 更新包：版本 $(json_field "$dst/latest.json" version) 已放到 $dst"
  done
}

# 电脑端安装包 / 更新包按版本只留最近 DESK_KEEP 个（默认 1；一个版本有好几个平台的文件，按版本算不按文件数算）。
# latest.json 指着的文件一定留着。
DESK_FILES='^((errand|awen)-agent-.*\.tgz|(Errand|Awen)-.*\.(zip|dmg|exe))$'
desk_ver() { sed -n 's/^.*-\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)-.*$/\1/p'; }
prune_desktop() {
  dst=$1
  keep=$(sed -n 's/.*"file"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$dst/latest.json" 2>/dev/null)
  keepv=$(ls -1t "$dst" | grep -E "$DESK_FILES" | desk_ver | awk '!seen[$0]++' | head -n "${DESK_KEEP:-1}")
  ls -1t "$dst" | grep -E "$DESK_FILES" | while read -r f; do
    printf '%s\n' "$keep" | grep -qxF "$f" && continue
    v=$(printf '%s\n' "$f" | desk_ver)
    [ -n "$v" ] && printf '%s\n' "$keepv" | grep -qxF "$v" && continue
    rm -f "$dst/$f" && echo "删掉旧的电脑端文件：$f"
  done
}

# 系统日志（journald）总量上限：写一个 drop-in（JOURNALD_CONF，本机测试时为空就不动），变了就重启 journald，再按上限清一次旧日志。
install_journald() {
  [ -n "${JOURNALD_CONF:-}" ] || return 0
  max=${JOURNAL_MAX:-200M}
  want=$(printf '# 由 Awen 的 deploy-remote.sh 写入：系统日志总量上限\n[Journal]\nSystemMaxUse=%s\nRuntimeMaxUse=50M\n' "$max")
  if [ "$(cat "$JOURNALD_CONF" 2>/dev/null)" != "$want" ]; then
    mkdir -p "$(dirname "$JOURNALD_CONF")" && printf '%s\n' "$want" >"$JOURNALD_CONF.tmp" && chmod 644 "$JOURNALD_CONF.tmp" && mv "$JOURNALD_CONF.tmp" "$JOURNALD_CONF" || return 1
    $SYSTEMCTL restart systemd-journald || return 1
    echo "系统日志上限设为 ${max}（${JOURNALD_CONF}）"
  fi
  command -v journalctl >/dev/null 2>&1 && journalctl --vacuum-size="$max" >/dev/null 2>&1
  return 0
}

# 数据备份里不打包的目录：relay 存的图片 / 附件副本，丢了能从电脑上重新取（交互稿只存在 relay，照样备份）
DATA_SKIP='data/uploads/files data/deliverables/files data/slides-cache'
data_tar() { # data_tar <输出文件>
  # shellcheck disable=SC2046
  tar -czf "$1" -C "$ROOT/relay" $(for x in $DATA_SKIP; do printf -- '--exclude=%s ' "$x"; done) data
}
# 回滚时把数据换回备份：备份里没有的副本目录从现在的数据里挪过去（不丢）
restore_data() {
  rt="$ROOT/relay/.data-restore"
  rm -rf "$rt" && mkdir -p "$rt" && tar -xf "$1" -C "$rt" || return 1
  for x in $DATA_SKIP; do
    [ -d "$ROOT/relay/$x" ] || continue
    rm -rf "${rt:?}/$x" && mkdir -p "$(dirname "$rt/$x")" && mv "$ROOT/relay/$x" "$rt/$x" || return 1
  done
  rm -rf "$ROOT/relay/data" && mv "$rt/data" "$ROOT/relay/data" && rm -rf "$rt"
}

# Caddy 配置：部署包里的 Caddyfile 和 $CADDYFILE 不一样才换。先校验新的，备份旧的，reload 失败就换回旧的再 reload。
# 换不成功只是警告（服务器部署本身已经成功），返回 1。
install_caddy() {
  new="$1/Caddyfile"
  [ -n "${CADDYFILE:-}" ] && [ -f "$new" ] || return 0
  cmp -s "$new" "$CADDYFILE" && return 0
  caddy=${CADDY:-$(command -v caddy)}
  [ -n "$caddy" ] || { echo '没有 caddy 命令'; return 1; }
  "$caddy" validate --config "$new" --adapter caddyfile >"$1/caddy-validate.log" 2>&1 || { tail -5 "$1/caddy-validate.log"; echo 'Caddyfile 校验没通过，没换'; return 1; }
  bak="$CADDYFILE.bak-$(date +%Y%m%d-%H%M%S)"
  [ -f "$CADDYFILE" ] && { cp -p "$CADDYFILE" "$bak" || return 1; }
  cp "$new" "$CADDYFILE.tmp" && chmod 644 "$CADDYFILE.tmp" && mv "$CADDYFILE.tmp" "$CADDYFILE" || return 1
  if $SYSTEMCTL reload caddy; then
    echo "Caddy 配置已更新并重载（旧的备份在 ${bak}）"
    return 0
  fi
  echo 'Caddy reload 失败：换回原来的配置'
  [ -f "$bak" ] && cp -p "$bak" "$CADDYFILE" && $SYSTEMCTL reload caddy
  return 1
}

# 部署的文件（和 deploy.sh 里 git archive 的范围一致）
PATHS='relay/src relay/public shared relay/package.json relay/package-lock.json relay/tsconfig.json relay/COMMITS'

# 上次部署被打断留下的 .prev（换代码换到一半、或者回滚没做完）
leftovers() {
  out=''
  for p in $PATHS VERSION relay/node_modules; do [ -e "$ROOT/$p.prev" ] && out="$out $p.prev"; done
  printf '%s' "${out# }"
}

# 以前留下的上传临时目录（errand-deploy.*）：上传到一半断了、或者 follow 时 ssh 断了没人删，/tmp 不重启不会自己清
# 只删：不是这次的、目录和 log 都超过 TMP_MAX_AGE 分钟（默认 120）没动过的；部署锁被占时，还没写 rc 的（可能正在跑）一律不动
prune_tmp() { # prune_tmp <这次的目录>
  base=$(dirname "$1")
  age=$(printf '%s' "${TMP_MAX_AGE:-120}" | tr -cd '0-9')
  [ -n "$age" ] || age=120
  busy=0
  [ -n "${ROOT:-}" ] && lock_held && busy=1
  n=0
  for d in "$base"/errand-deploy.*; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    [ "$d" = "$1" ] && continue
    [ -n "$(find "$d" -maxdepth 0 -mmin +"$age" 2>/dev/null)" ] || continue
    [ -f "$d/log" ] && [ -z "$(find "$d/log" -maxdepth 0 -mmin +"$age" 2>/dev/null)" ] && continue
    [ "$busy" = 1 ] && [ -f "$d/log" ] && [ ! -f "$d/rc" ] && continue
    rm -rf "$d" && n=$((n + 1))
  done
  [ "$n" = 0 ] || echo "清掉了 $n 个以前留下的部署临时目录（$base/errand-deploy.*）"
}

if [ "$MODE" = start ]; then
  # 脱离 ssh 在后台跑：ssh 断了（网络、合上电脑）部署照样做完或者回滚
  DIR=$2
  ROOT=$(sed -n "s/^ROOT='\(.*\)'\$/\1/p" "$DIR/params.sh" 2>/dev/null)
  : >"$DIR/log"
  prune_tmp "$DIR" >>"$DIR/log" 2>&1
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup sh -c 'sh "$1/deploy-remote.sh" deploy "$1" >>"$1/log" 2>&1 </dev/null; echo $? >"$1/rc.tmp"; mv "$1/rc.tmp" "$1/rc"' sh "$DIR" >/dev/null 2>&1 </dev/null &
  else
    nohup sh -c 'sh "$1/deploy-remote.sh" deploy "$1" >>"$1/log" 2>&1 </dev/null; echo $? >"$1/rc.tmp"; mv "$1/rc.tmp" "$1/rc"' sh "$DIR" >/dev/null 2>&1 </dev/null &
  fi
  echo "RUN_DIR=$DIR"
  exit 0
fi

if [ "$MODE" = follow ]; then
  DIR=$2
  n=0
  while :; do
    done_=0
    [ -f "$DIR/rc" ] && done_=1
    sz=$(wc -c <"$DIR/log" 2>/dev/null || echo 0)
    sz=$((sz + 0))
    if [ "$sz" -gt "$n" ]; then
      tail -c +$((n + 1)) "$DIR/log" | head -c $((sz - n))
      n=$sz
    fi
    if [ "$done_" = 1 ]; then
      rc=$(cat "$DIR/rc")
      rm -rf "$DIR"
      exit "$rc"
    fi
    sleep 1
  done
fi

if [ "$MODE" = status ]; then
  ROOT=$2
  if [ -f "$ROOT/VERSION" ]; then
    echo "LIVE_COMMIT=$(json_field "$ROOT/VERSION" commit)"
    echo "LIVE_VERSION=$(json_field "$ROOT/VERSION" version)"
    echo "LIVE_AT=$(json_field "$ROOT/VERSION" at)"
    echo "LIVE_BY=$(json_field "$ROOT/VERSION" by)"
  fi
  echo "NEXT_VERSION=$(next_version)"
  if lock_held; then echo "LOCKED=$(lock_holder || echo '不知道是谁')"; fi
  LEFT=$(leftovers)
  [ -n "$LEFT" ] && echo "LEFTOVER=$LEFT"
  tail -n 3 "$ROOT/URGENT" 2>/dev/null | sed 's/^/URGENT=/'
  if [ -f "$ROOT/android/android.json" ]; then
    echo "APK_VC=$(json_num "$ROOT/android/android.json" versionCode)"
    echo "APK_NAME=$(json_field "$ROOT/android/android.json" file)"
    echo "APK_SRC=$(json_field "$ROOT/android/android.json" src)"
    echo "APK_COMMIT=$(json_field "$ROOT/android/android.json" commit)"
  fi
  [ -f "$ROOT/ios/ios.json" ] && echo "IOS_SHA=$(file_sha "$ROOT/ios/ios.json")"
  [ -f "$ROOT/tts/volc.json" ] && echo "VOLC_TTS_SHA=$(file_sha "$ROOT/tts/volc.json")"
  if [ -f "$ROOT/desktop/agent/latest.json" ]; then
    echo "DESK_AGENT_VER=$(json_field "$ROOT/desktop/agent/latest.json" version)"
    echo "DESK_AGENT_SRC=$(json_field "$ROOT/desktop/agent/latest.json" src)"
  fi
  if [ -f "$ROOT/desktop/app/latest.json" ]; then
    echo "DESK_APP_VER=$(json_field "$ROOT/desktop/app/latest.json" version)"
    echo "DESK_APP_SRC=$(json_field "$ROOT/desktop/app/latest.json" src)"
  fi
  exit 0
fi

[ "$MODE" = deploy ] || { echo "用法：deploy-remote.sh status <ROOT> | deploy|start|follow <目录>" >&2; exit 1; }
DIR=$2
. "$DIR/params.sh"
SYSTEMCTL=${SYSTEMCTL:-systemctl}
NPM=${NPM:-/usr/local/bin/npm}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:8787}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-40}
BACKUP_DIR=${BACKUP_DIR:-$ROOT/backups}
NODE=$(command -v node || echo /usr/local/bin/node)

if ! lock_take; then
  echo "部署锁被占用：$(lock_holder || echo '不知道是谁')"
  exit 3
fi
# 换代码开始后（SWAPPED / ADDED 不空）被打断：回滚；之前被打断：放锁退出；健康检查通过后（DONE=1）：不回滚
SWAPPED=''
ADDED=''
DONE=0
STOPPED=0
on_signal() {
  trap '' INT TERM HUP
  if [ "$DONE" != 1 ] && [ -n "$SWAPPED$ADDED" ]; then rollback '部署被打断'; fi
  # 停了服务、还没换代码：把旧版本起回来
  [ "$STOPPED" = 1 ] && [ "$DONE" != 1 ] && $SYSTEMCTL restart "$SERVICE"
  if [ "$DONE" = 1 ]; then echo "部署已经成功（${RELEASE}，${COMMIT}），清理 .prev 时被打断：到服务器上删掉 $ROOT 下的 *.prev"; else echo '部署被打断（还没开始换代码，线上没动）'; fi
  exit 1
}
trap 'lock_release' EXIT
trap 'on_signal' INT TERM HUP

# 上次部署被打断、留下了 .prev：不知道线上现在是新代码还是旧代码，要人看一下再部署
LEFT=$(leftovers)
if [ -n "$LEFT" ]; then
  echo "上次部署被打断，服务器上留下了：${LEFT}（在 $ROOT 下）。"
  echo "先看一下线上是不是正常（systemctl status ${SERVICE}；curl -s $HEALTH_URL/api/version；VERSION 里写的是 $(json_field "$ROOT/VERSION" commit 2>/dev/null)）："
  echo "  - 正常：删掉这些 .prev（cd $ROOT && rm -rf$(for x in $LEFT; do printf ' %s' "$x"; done)）再部署；"
  echo "  - 不正常：把每个 X.prev 换回 X（rm -rf X && mv X.prev X），systemctl restart ${SERVICE}，确认好了再部署。"
  exit 8
fi

CUR=none
[ -f "$ROOT/VERSION" ] && CUR=$(json_field "$ROOT/VERSION" commit)
[ -n "$CUR" ] || CUR=none
if [ "$CUR" != "$EXPECT_LIVE" ]; then
  echo "线上版本变了：检查时是 ${EXPECT_LIVE}，现在是 ${CUR}（$(json_field "$ROOT/VERSION" by) 刚部署的）"
  exit 4
fi

# 版本号：用 deploy.sh 检查时算的（安卓安装包的 versionName 就是它）；没给、格式不对或者已经用过了就重新算
if [ -z "${RELEASE:-}" ] || ! printf '%s\n' "$RELEASE" | grep -qE "$VERSION_RE" || used_versions | grep -qxF "$RELEASE"; then
  RELEASE=$(next_version)
fi
echo "== 版本号 $RELEASE"

STAMP=$(date +%Y%m%d-%H%M%S)
NEW="$ROOT/.deploy-new"
rm -rf "$NEW" && mkdir -p "$NEW" || exit 1
tar -xzf "$DIR/payload.tgz" -C "$NEW" || { echo '解包失败'; exit 1; }
[ -f "$DIR/COMMITS" ] && cp "$DIR/COMMITS" "$NEW/relay/COMMITS"

# ---------- 备份代码（数据在停了服务之后备份，见下面）----------
mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
EXIST=''
for p in $PATHS VERSION; do [ -e "$ROOT/$p" ] && EXIST="$EXIST $p"; done
if [ -n "$EXIST" ]; then
  # shellcheck disable=SC2086
  tar -czf "$BACKUP_DIR/code-$STAMP.tgz" -C "$ROOT" $EXIST || { echo '备份代码失败'; exit 1; }
fi

# ---------- 健康检查 ----------
# 服务在跑、/api/version 是这个提交（relay 启动时读 VERSION：旧进程没退出就对不上）、首页 200
health() {
  want=$1
  end=$(($(date +%s) + HEALTH_TIMEOUT))
  while [ "$(date +%s)" -lt "$end" ]; do
    if $SYSTEMCTL is-active --quiet "$SERVICE" &&
      "$NODE" -e 'const [u,c]=process.argv.slice(1);(async()=>{const v=await (await fetch(u+"/api/version")).json();if(v.commit!==c)process.exit(2);const r=await fetch(u+"/");process.exit(r.status===200?0:3)})().catch(()=>process.exit(1))' "$HEALTH_URL" "$want"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# ---------- 换代码（旧的先改名成 .prev，失败时换回来）----------
OWNER=$(stat -c %U:%G "$ROOT/relay" 2>/dev/null || true)
if [ -n "$OWNER" ]; then chown -R "$OWNER" "$NEW/relay" "$NEW/shared" || exit 1; fi
# Explicit opt-in on Debian hosts only, before touching the running service.
if [ "${INSTALL_SLIDES:-}" = 1 ]; then
  echo '== 准备 PPT 预览工具与中文字体'
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
  apt-get -o Acquire::Retries=2 -o Dir::Etc::sourceparts=- update -qq || exit 1
  apt-get install -y --no-install-recommends libreoffice-impress poppler-utils bubblewrap fonts-wqy-zenhei fonts-liberation2 || exit 1
fi
if [ -f "$DIR/sample.pptx" ]; then
  cp "$DIR/test-slides.mjs" "$NEW/relay/test-slides.mjs" || exit 1
  (cd "$NEW/relay" && $RUNAS env SLIDES_DIAGNOSTICS=1 "$NODE" --experimental-strip-types test-slides.mjs) <"$DIR/sample.pptx" || exit 1
  rm -f "$NEW/relay/test-slides.mjs" "$DIR/sample.pptx"
fi
if ! cmp -s "$NEW/relay/package-lock.json" "$ROOT/relay/package-lock.json" || [ ! -d "$ROOT/relay/node_modules" ]; then
  echo "== 停服前准备依赖：npm ci"
  (cd "$NEW/relay" && $RUNAS $NPM ci --omit=dev --no-audit --no-fund) || { echo 'npm ci 失败，线上未动'; exit 1; }
fi
stage() { echo "== $(date -u +%H:%M:%S) UTC $1"; }
archive_snapshot() {
  [ -f "$DATA_BAK" ] || return 0
  target="$BACKUP_DIR/data-$STAMP.tgz"
  if gzip -1c "$DATA_BAK" >"$target.tmp" && mv "$target.tmp" "$target"; then
    rm -f "$DATA_BAK"
    DATA_BAK="$target"
  else
    rm -f "$target.tmp"
    echo "压缩失败，保留独立快照 $DATA_BAK"
  fi
}
prune_backups() {
  KEEP_N=${BACKUP_KEEP:-2}
  case "$KEEP_N" in '' | *[!0-9]* | 0) KEEP_N=2 ;; esac
  # code-<时间>、data-<时间>、data-failed-<时间> 各算各的（data-* 不能把 data-failed-* 算进去）
  for kind in code-2 data-2 data-failed-; do
    ls -1t "$BACKUP_DIR"/$kind*.tgz 2>/dev/null | tail -n +$((KEEP_N + 1)) | while read -r f; do rm -f "$f" && echo "删掉旧备份：$(basename "$f")"; done
  done
}
rollback() {
  trap '' INT TERM HUP
  echo "== 回滚：$1"
  # SWAPPED：原来有的（只在 .prev 真的在时换回来，改名前被打断的原样不动）；ADDED：原来没有、新加的（删掉）
  for p in $SWAPPED; do
    if [ -e "$ROOT/$p.prev" ]; then
      rm -rf "$ROOT/$p"
      mv "$ROOT/$p.prev" "$ROOT/$p"
    fi
  done
  for p in $ADDED; do rm -rf "$ROOT/$p"; done
  if [ -d "$ROOT/relay/node_modules.prev" ]; then
    rm -rf "$ROOT/relay/node_modules"
    mv "$ROOT/relay/node_modules.prev" "$ROOT/relay/node_modules"
  fi
  if [ -f "$ROOT/VERSION.prev" ]; then mv "$ROOT/VERSION.prev" "$ROOT/VERSION"; else rm -f "$ROOT/VERSION"; fi
  # 数据也换回部署前（停服务时）的备份：新版本在这次失败的尝试里写的数据另存一份 data-failed-<时间>.tgz
  if [ -n "$DATA_BAK" ]; then
    $SYSTEMCTL stop "$SERVICE" 2>/dev/null
    data_tar "$BACKUP_DIR/data-failed-$STAMP.tgz" 2>/dev/null
    archive_snapshot
    if restore_data "$DATA_BAK"; then
      echo "数据换回了部署前的备份（新版本这次写的数据另存在 $BACKUP_DIR/data-failed-$STAMP.tgz）"
    else
      echo "数据没能换回（备份在 ${DATA_BAK}）：请到服务器上看看"
    fi
  fi
  $SYSTEMCTL restart "$SERVICE"
  if [ "$CUR" != none ] && health "$CUR"; then
    echo "已回滚，线上恢复为 $CUR"
  else
    echo "已回滚代码并重启（旧版本的健康检查没通过，或者旧版本没有 /api/version：请到服务器上看看）"
  fi
  command -v journalctl >/dev/null 2>&1 && journalctl -u "$SERVICE" -n 40 --no-pager 2>/dev/null | tail -40
  prune_backups
  rm -rf "$NEW"
  exit 6
}

# ---------- 停服务、备份数据（停了才是一致的快照；各留最近 BACKUP_KEEP 份，默认 2（回滚只用这次刚打的）；图片 / 附件副本不打包，见 DATA_SKIP）----------
DATA_BAK=''
stage "停 ${SERVICE}，备份数据"
$SYSTEMCTL stop "$SERVICE" || { echo '停服务失败'; exit 1; }
STOPPED=1
stage 生成独立快照
if [ -d "$ROOT/relay/data" ]; then
  DATA_BAK="$BACKUP_DIR/data-$STAMP.tar"
  if ! tar -cf "$DATA_BAK" -C "$ROOT/relay" $(for x in $DATA_SKIP; do printf -- '--exclude=%s ' "$x"; done) data; then
    echo '备份数据失败，没部署，把服务起回来'
    rm -f "$DATA_BAK"
    $SYSTEMCTL restart "$SERVICE"
    exit 1
  fi
fi
stage 切换版本

cp -p "$ROOT/VERSION" "$ROOT/VERSION.prev" 2>/dev/null || rm -f "$ROOT/VERSION.prev"
for p in $PATHS; do
  rm -rf "$ROOT/$p.prev"
  if [ -e "$ROOT/$p" ]; then
    SWAPPED="$SWAPPED $p"
    mv "$ROOT/$p" "$ROOT/$p.prev" || rollback "备份 $p 失败"
  else
    ADDED="$ADDED $p"
  fi
  mkdir -p "$(dirname "$ROOT/$p")"
  if [ -e "$NEW/$p" ]; then
    mv "$NEW/$p" "$ROOT/$p" || rollback "切换 $p 失败"
  fi
done

if [ -d "$NEW/relay/node_modules" ]; then
  if [ -d "$ROOT/relay/node_modules" ]; then mv "$ROOT/relay/node_modules" "$ROOT/relay/node_modules.prev" || rollback '备份依赖失败'; fi
  mv "$NEW/relay/node_modules" "$ROOT/relay/node_modules" || rollback '切换依赖失败'
fi

printf '{"commit":"%s","version":"%s","at":"%s","by":"%s"}\n' "$COMMIT" "$RELEASE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$BY" >"$ROOT/VERSION.tmp" && mv "$ROOT/VERSION.tmp" "$ROOT/VERSION"
chmod 644 "$ROOT/VERSION"

# ---------- 重启 ----------
stage "重启 $SERVICE"
$SYSTEMCTL restart "$SERVICE" || rollback '重启失败'
health "$COMMIT" || rollback "健康检查没通过（${HEALTH_TIMEOUT} 秒内服务没在跑、/api/version 不是 ${COMMIT}，或者首页不是 200）"
DONE=1
stage 健康检查通过
archive_snapshot
prune_backups
echo "备份：$BACKUP_DIR/code-$STAMP.tgz、$DATA_BAK"

for p in $SWAPPED; do rm -rf "$ROOT/$p.prev"; done
rm -rf "$ROOT/relay/node_modules.prev" "$ROOT/VERSION.prev" "$NEW"
printf '%s %s %s\n' "$RELEASE" "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$ROOT/VERSIONS" && chmod 644 "$ROOT/VERSIONS"
echo "部署成功：版本 ${RELEASE}（${COMMIT}）"
[ -n "${URGENT:-}" ] && printf '%s %s %s %s：%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$RELEASE" "$(printf '%.12s' "$COMMIT")" "$BY" "$URGENT" >>"$ROOT/URGENT"
install_caddy "$DIR" || echo '警告：Caddy 配置没更新（服务器部署已经成功；线上还是原来的 Caddy 配置）'
install_journald || echo '警告：系统日志上限没设上（服务器部署已经成功）'
DESK_RC=0
if [ -d "$DIR/desktop" ]; then
  install_desktop "$DIR" || { echo '警告：电脑端更新包没放上去（服务器部署已经成功）'; DESK_RC=12; }
fi
# 这次没发新更新包也按版本清一次旧的电脑端文件
for kind in agent app; do [ -f "$ROOT/desktop/$kind/latest.json" ] && prune_desktop "$ROOT/desktop/$kind"; done
if [ -f "$DIR/ios/ios.json" ]; then
  install_ios "$DIR" || echo '警告：iPhone App 配置（ios.json）没放上去（服务器部署已经成功），下次部署会再带'
fi
if [ -f "$DIR/tts/volc.json" ]; then
  install_volc_tts "$DIR" || echo '警告：云端语音配置（volc.json）没放上去（服务器部署已经成功），下次部署会再带'
fi
if [ -f "$DIR/android/android.json" ]; then
  install_apk "$DIR" || { echo '警告：安卓安装包没放上去（服务器部署已经成功）'; exit 11; }
fi
exit $DESK_RC
