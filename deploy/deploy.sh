#!/bin/sh
# Awen 中转服务器（relay）唯一的部署方式。说明见 deploy/DEPLOY.md。
#
#   deploy/deploy.sh            部署当前 HEAD（必须是 origin/main 上的提交）。配了上线班次（DEPLOY_WINDOWS）时只排队、不部署，退出码 13：
#                               到点由 deploy/window.sh 把 main 上攒的一起部署
#   deploy/deploy.sh --urgent "原因"  急事（很多人用不了、丢数据、安全问题）：不等班次，马上部署，原因记在服务器上
#   deploy/deploy.sh --window   班次部署（window.sh 用）：只在班次开始后 DEPLOY_WINDOW_GRACE 分钟内有效，每班最多一次；没有新改动就不部署
#   deploy/deploy.sh --live [提交]  这个提交（默认 HEAD）上线了没有：上了退出码 0，没上 13
#   deploy/deploy.sh --status   只看线上版本和部署锁，不部署
#   deploy/deploy.sh --force    线上版本不在 HEAD 的历史里（会冲掉别人更新的部署）时也部署，要再输入 overwrite 确认
#   deploy/deploy.sh --skip-apk 安卓 App 的原生部分改了，但这次只部署服务器、不发新安装包（手机上的 App 不会提示更新）
#   deploy/deploy.sh --skip-desktop  这次不打电脑端（Mac / Windows App、接活程序）的更新包
#   deploy/deploy.sh --oss      部署成功后把这个提交同步到公开仓（scripts/oss-sync.mjs，开 PR，提交说明带这次的版本号 YYYY.MM.DD.N）；
#                               DEPLOY_OSS_ARGS="--merge" 同时直接合并并打 v<版本号> 标签触发公开仓的 GitHub Release，版本号和线上一致
#   --status 会顺带显示公开仓同步到哪个提交、落后几个（DEPLOY_OSS_STATUS=0 不看）
#
# 它做的事：检查工作区干净、HEAD 已经在 origin/main 上 → 在服务器上拿部署锁 → 线上版本必须是 HEAD 的祖先 →
# 备份代码和数据 → 上传这个提交的 git archive（relay/src、relay/public、shared、relay 的 package 文件）→
# 依赖变了才 npm ci → 写 VERSION（提交号 + 版本号 YYYY.MM.DD.N，北京时间当天第几次部署）→ 重启 → 健康检查（服务在跑、/api/version 是这个提交、首页 200）→ 失败自动回滚。
# 安卓 App：android-app 里会打进安装包的文件和服务器上那个安装包打包时不一样，就要求 versionCode 已经加过、在本机打包（android-app/build-apk.sh），
# 部署成功后把安装包放到服务器的 $DEPLOY_ROOT/android/，App 里会提示“有新版本”。这台电脑打不了包（没有 SDK / 签名密钥）就不部署，说明原因。
# iPhone App：本机有 ~/.config/errand/ios.json（APNs 推送密钥、TestFlight 链接；ERRAND_IOS_CONFIG 可换路径）且和服务器上的不一样，就一起带上去，
# 部署成功后放到服务器的 $DEPLOY_ROOT/ios/ios.json（只有 relay 能读）。iPhone App 本身走 TestFlight（ios-app/build-ipa.sh），不经服务器。
# 电脑端（安装包版）：接活程序（agent/src、shared…）或桌面 App（desktop-app）和服务器上那份更新包打包时不一样，就在本机打包
# （desktop-app/scripts/release.mjs，版本号就是这次的 YYYY.MM.DD.N），部署成功后放到服务器的 $DEPLOY_ROOT/desktop/，装了 App 的电脑会自己更新。
# 电脑端打包失败（缺依赖等）不拦服务器部署：服务器照常部署，最后提示电脑端没发布、退出码 12，下次部署会再试。git 方式接入的电脑不受影响。
# 服务器端的部署在后台跑（脱离 ssh），这里只是跟着打印日志：ssh 断了部署照样做完或者回滚，用 --status 看结果。
#
# 服务器在哪：写在 deploy/instance.env（这台实例的私有配置，不进公开仓库；格式见 deploy/instance.example.env），
# 也可以用 DEPLOY_INSTANCE=<文件> 指定别的文件；环境变量优先于文件。
# 环境变量（一般不用改）：
#   DEPLOY_HOST=root@<服务器>  DEPLOY_SSH_KEY=~/.ssh/id_ed25519  DEPLOY_ROOT=/opt/remote-claude
#   DEPLOY_SERVICE=remote-claude    DEPLOY_REMOTE=origin              DEPLOY_BRANCH=main
#   DEPLOY_BACKUP_KEEP=2（部署备份各留几份；数据备份不含 relay 存的图片 / 附件副本）  DEPLOY_DESKTOP_KEEP=1（电脑端安装包留几个版本；自动更新、下载页只用最新版）
#   DEPLOY_JOURNAL_MAX=200M（系统日志 journald 总量上限）
# 只给测试用（不连服务器，把本机的 DEPLOY_ROOT 当成服务器）：
#   DEPLOY_LOCAL=1  DEPLOY_SYSTEMCTL=<假 systemctl>  DEPLOY_NPM=<假 npm>  DEPLOY_RUNAS=  DEPLOY_HEALTH_URL=http://127.0.0.1:<端口>
#   DEPLOY_HEALTH_TIMEOUT=<秒>  DEPLOY_BACKUP_DIR=<目录>  DEPLOY_APK_BUILD=<假打包脚本，参数同 build-apk.sh 的输出目录>
#   DEPLOY_DESKTOP_BUILD=<假打包脚本，参数同 release.mjs>
set -eu

say() { printf '%s\n' "$*"; }
die() {
  code=$1
  shift
  printf '部署没有进行：%s\n' "$*" >&2
  exit "$code"
}

FORCE=0
STATUS_ONLY=0
URGENT=''
WINDOW=0
LIVE_OF=''
SKIP_APK=0
SKIP_DESKTOP=0
OSS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --status) STATUS_ONLY=1 ;;
    --skip-apk) SKIP_APK=1 ;;
    --skip-desktop) SKIP_DESKTOP=1 ;;
    --oss) OSS=1 ;;
    --window) WINDOW=1 ;;
    --urgent)
      shift
      URGENT=$(printf '%s' "${1:-}" | tr '\n\r' '  ' | tr -d "'" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
      case "$URGENT" in '' | --*) die 1 '--urgent 后面要写原因，例如：deploy/deploy.sh --urgent "成员登录不上"' ;; esac
      ;;
    --live)
      LIVE_OF=HEAD
      case "${2:-}" in '' | --*) ;; *) LIVE_OF=$2; shift ;; esac
      STATUS_ONLY=1
      ;;
    -h | --help)
      sed -n '2,38p' "$0"
      exit 0
      ;;
    *) die 1 "不认识的参数：$1（只有 --status、--force、--skip-apk、--skip-desktop、--oss、--urgent、--window、--live）" ;;
  esac
  shift
done

# 读实例配置：只认 DEPLOY_* 这几个键；环境变量里已经有的不覆盖
INSTANCE=${DEPLOY_INSTANCE:-$(dirname "$0")/instance.env}
if [ -f "$INSTANCE" ]; then
  while IFS='=' read -r k v; do
    case "$k" in
      DEPLOY_WINDOWS | DEPLOY_WINDOW_TZ | DEPLOY_WINDOW_GRACE)
        # 本机测试（DEPLOY_LOCAL=1）不受班次限制，要测就用环境变量
        eval "cur=\${$k:-}"
        [ -n "$cur" ] || [ -n "${DEPLOY_LOCAL:-}" ] || eval "$k=\$v"
        ;;
      DEPLOY_HOST | DEPLOY_ROOT | DEPLOY_SERVICE | DEPLOY_SSH_KEY)
        eval "cur=\${$k:-}"
        [ -n "$cur" ] || eval "$k=\$v"
        ;;
    esac
  done <<EOF_INSTANCE
$(grep -E '^[A-Z_]+=' "$INSTANCE" | tr -d '\r' | sed -e "s/^\([A-Z_]*\)=['\"]\{0,1\}\([^'\"]*\)['\"]\{0,1\}\$/\1=\2/")
EOF_INSTANCE
fi
HOST=${DEPLOY_HOST:-}
[ -n "$HOST" ] || [ -n "${DEPLOY_LOCAL:-}" ] || die 1 "不知道部署到哪台服务器：复制 deploy/instance.example.env 为 deploy/instance.env 填好（或设 DEPLOY_HOST）"
KEY=${DEPLOY_SSH_KEY:-$HOME/.ssh/id_ed25519}
ROOT=${DEPLOY_ROOT:-/opt/remote-claude}
SERVICE=${DEPLOY_SERVICE:-remote-claude}
REMOTE=${DEPLOY_REMOTE:-origin}
BRANCH=${DEPLOY_BRANCH:-main}
LOCAL=${DEPLOY_LOCAL:-}

# 传给服务器端脚本的值不能带单引号（写进 params.sh 时用单引号包起来）
for v in "$ROOT" "$SERVICE"; do
  case "$v" in *\'*) die 1 "配置里不能有单引号：$v" ;; esac
done

# ---------- 上线班次（DEPLOY_WINDOWS，例如 "05:00,13:00"；没配就随时能部署） ----------
WINDOWS=${DEPLOY_WINDOWS:-}
STATE_DIR=${DEPLOY_STATE_DIR:-$HOME/.errand/deploy}
if [ -n "$WINDOWS" ]; then
  # 输出：这一班的编号（不在班次里是 -）、下一班怎么说、最晚什么时候该上完（ISO）
  SLOTS=$(WINDOWS="$WINDOWS" WTZ="${DEPLOY_WINDOW_TZ:-Asia/Taipei}" GRACE="${DEPLOY_WINDOW_GRACE:-90}" node "$(dirname "$0")/slots.mjs") || die 1 "DEPLOY_WINDOWS 写得不对：$WINDOWS"
  SLOT=$(printf '%s\n' "$SLOTS" | sed -n 's/^SLOT=//p')
  NEXT_SLOT=$(printf '%s\n' "$SLOTS" | sed -n 's/^NEXT=//p')
  NEXT_BY=$(printf '%s\n' "$SLOTS" | sed -n 's/^BY=//p')
elif [ "$WINDOW" = 1 ]; then
  die 1 '没配上线班次（DEPLOY_WINDOWS），直接跑 deploy/deploy.sh 就行'
fi
slot_done() { mkdir -p "$STATE_DIR" && printf '%s\n' "$SLOT" >"$STATE_DIR/slot"; }

# 在“服务器”上执行一段 shell：正常是 ssh；测试时（DEPLOY_LOCAL=1）就在本机执行
on_server() {
  if [ -n "$LOCAL" ]; then
    sh -c "$1"
  else
    ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 "$HOST" "$1"
  fi
}

# 只读的网络操作（git fetch、读线上状态）遇到瞬时失败（连接被断、代理抖动）自动重试：共 RETRY_TRIES 次，退避 2s、6s
RETRY_TRIES=${DEPLOY_RETRY_TRIES:-3}
retry() {
  n=1
  while :; do
    "$@" && return 0
    [ "$n" -ge "$RETRY_TRIES" ] && return 1
    w=$([ "$n" = 1 ] && echo 2 || echo 6)
    say "（第 $n 次失败，${w} 秒后重试）" >&2
    sleep "$w"
    n=$((n + 1))
  done
}

TOP=$(git rev-parse --show-toplevel 2>/dev/null) || die 1 '要在 Awen 的 git 仓库里运行'
cd "$TOP"
[ -f deploy/deploy-remote.sh ] && [ -f relay/src/server.ts ] || die 1 "$TOP 不是 Awen 仓库"

# --oss：把 HEAD 同步到公开仓（版本号 $1 写进提交说明）。同步失败只提示，不改部署的结果
oss_sync() {
  [ "$OSS" = 1 ] || return 0
  say "== 同步到公开仓${1:+（版本 $1）}"
  # shellcheck disable=SC2086
  ${DEPLOY_OSS_SYNC:-node scripts/oss-sync.mjs} --ref "$HEAD" ${1:+--version "$1"} ${DEPLOY_OSS_ARGS:-} ||
    say "警告：同步到公开仓没成功（原因见上面），线上部署不受影响。修好后手动跑：node scripts/oss-sync.mjs --ref $SHORT${1:+ --version $1}"
}

# ---------- 1. 本地检查：干净、已推送 ----------
say "== 拉取 $REMOTE/$BRANCH"
retry git fetch --quiet "$REMOTE" "$BRANCH" || die 1 "git fetch $REMOTE $BRANCH 失败（已重试 $RETRY_TRIES 次，网络/代理问题？过一会儿再来）"
MAIN=$(git rev-parse "$REMOTE/$BRANCH")
HEAD=$(git rev-parse HEAD)
SHORT=$(git rev-parse --short HEAD)

if [ "$STATUS_ONLY" = 0 ]; then
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    git status --short --untracked-files=no >&2
    die 2 '工作区有没提交的改动。部署的是提交过的代码：先提交并推送到 origin/main，或者 git stash。'
  fi
  if [ -n "$(git status --porcelain -- relay shared deploy | grep '^??' || true)" ]; then
    git status --short -- relay shared deploy | grep '^??' >&2 || true
    die 2 'relay / shared / deploy 下有没加进 git 的新文件（不会被部署）。先提交或删掉。'
  fi
  if ! git merge-base --is-ancestor HEAD "$MAIN"; then
    die 3 "HEAD $SHORT 还不在 $REMOTE/$BRANCH 上（没推送，或者是试用分支）。只能部署已经合进 $BRANCH 并推送的提交：先 git push，或者切到 $REMOTE/${BRANCH}。"
  fi
  if [ "$HEAD" != "$MAIN" ]; then
    say "注意：HEAD $SHORT 不是 $REMOTE/$BRANCH 的最新（落后 $(git rev-list --count HEAD.."$MAIN") 个提交）。"
  fi
fi

# ---------- 2. 线上现在是什么版本、锁有没有人拿着 ----------
say "== 读取线上版本（$([ -n "$LOCAL" ] && echo "本机 $ROOT" || echo "$HOST:$ROOT")）"
# 每次重试都要重新把脚本喂给 stdin，所以重定向写在函数里
status_once() { on_server "sh -s -- status '$ROOT'" <deploy/deploy-remote.sh; }
read_status() {
  STATUS=$(retry status_once) || die 1 "连不上服务器（ssh 失败，已重试 $RETRY_TRIES 次）。过一会儿再来；本机开着代理 TUN 时可能要直连"
  LOCKED=$(printf '%s\n' "$STATUS" | sed -n 's/^LOCKED=//p')
}
read_status
# 部署锁被占：服务器上锁用 flock，部署进程结束锁就自动释放。正常一次部署一两分钟，所以先等它（最多 DEPLOY_LOCK_WAIT 秒，默认 300），不直接失败
LOCK_WAIT=${DEPLOY_LOCK_WAIT:-300}
if [ -n "$LOCKED" ] && [ "$STATUS_ONLY" = 0 ] && [ "$LOCK_WAIT" -gt 0 ]; then
  say "部署锁：被占用 —— ${LOCKED}。另一个部署在跑，最多等 $LOCK_WAIT 秒……"
  waited=0
  while [ -n "$LOCKED" ] && [ "$waited" -lt "$LOCK_WAIT" ]; do
    sleep 15
    waited=$((waited + 15))
    read_status
  done
  [ -z "$LOCKED" ] && say "部署锁已释放（等了 $waited 秒），重新读取线上版本。"
fi
LIVE=$(printf '%s\n' "$STATUS" | sed -n 's/^LIVE_COMMIT=//p')
LIVE_AT=$(printf '%s\n' "$STATUS" | sed -n 's/^LIVE_AT=//p')
LIVE_VERSION=$(printf '%s\n' "$STATUS" | sed -n 's/^LIVE_VERSION=//p')
# 这次的版本号（YYYY.MM.DD.N，服务器按已部署过的算；安卓安装包的 versionName 也用它）。只留数字和点，防止写进 params.sh 出问题
NEXT_VERSION=$(printf '%s\n' "$STATUS" | sed -n 's/^NEXT_VERSION=//p' | tr -cd '0-9.')
LIVE_BY=$(printf '%s\n' "$STATUS" | sed -n 's/^LIVE_BY=//p')
LEFTOVER=$(printf '%s\n' "$STATUS" | sed -n 's/^LEFTOVER=//p')
APK_LIVE_VC=$(printf '%s\n' "$STATUS" | sed -n 's/^APK_VC=//p')
APK_LIVE_NAME=$(printf '%s\n' "$STATUS" | sed -n 's/^APK_NAME=//p')
APK_LIVE_SRC=$(printf '%s\n' "$STATUS" | sed -n 's/^APK_SRC=//p')
DESK_LIVE_AGENT_SRC=$(printf '%s\n' "$STATUS" | sed -n 's/^DESK_AGENT_SRC=//p')
IOS_LIVE_SHA=$(printf '%s\n' "$STATUS" | sed -n 's/^IOS_SHA=//p')
VOLC_TTS_LIVE_SHA=$(printf '%s\n' "$STATUS" | sed -n 's/^VOLC_TTS_SHA=//p')
DESK_LIVE_APP_SRC=$(printf '%s\n' "$STATUS" | sed -n 's/^DESK_APP_SRC=//p')
DESK_LIVE_AGENT_VER=$(printf '%s\n' "$STATUS" | sed -n 's/^DESK_AGENT_VER=//p')
DESK_LIVE_APP_VER=$(printf '%s\n' "$STATUS" | sed -n 's/^DESK_APP_VER=//p')

if [ -n "$LIVE" ]; then
  say "线上：${LIVE_VERSION:+版本 ${LIVE_VERSION}，}$(printf '%.12s' "$LIVE")（${LIVE_AT}，$LIVE_BY 部署）"
else
  say '线上：没有 VERSION 文件（还没用 deploy.sh 部署过）'
fi
if [ -n "$APK_LIVE_VC" ]; then
  say "安卓安装包：${APK_LIVE_NAME}（versionCode ${APK_LIVE_VC}，$(printf '%.12s' "$(printf '%s\n' "$STATUS" | sed -n 's/^APK_COMMIT=//p')") 打包）"
else
  say '安卓安装包：服务器上还没有'
fi
say "电脑端更新包：接活程序 ${DESK_LIVE_AGENT_VER:-还没有}，桌面 App ${DESK_LIVE_APP_VER:-还没有}"
say "iPhone App 配置（APNs、TestFlight）：$([ -n "$IOS_LIVE_SHA" ] && echo "服务器上有（$(printf '%.8s' "$IOS_LIVE_SHA")）" || echo '服务器上还没有')"
say "云端语音配置（火山豆包 TTS）：$([ -n "$VOLC_TTS_LIVE_SHA" ] && echo "服务器上有（$(printf '%.8s' "$VOLC_TTS_LIVE_SHA")）" || echo '服务器上还没有')"
[ -n "$LOCKED" ] && say "部署锁：被占用 —— $LOCKED"
[ -n "$LEFTOVER" ] && say "上次部署被打断，服务器上留下了：$LEFTOVER"
if [ -n "$LIVE_OF" ]; then
  C=$(git rev-parse --verify --quiet "$LIVE_OF^{commit}") || die 1 "没有这个提交：$LIVE_OF"
  if [ -n "$LIVE" ] && git cat-file -e "$LIVE^{commit}" 2>/dev/null && git merge-base --is-ancestor "$C" "$LIVE"; then
    say "已上线：$(printf '%.12s' "$C") 包含在线上版本 ${LIVE_VERSION} 里"
    exit 0
  fi
  say "还没上线：$(printf '%.12s' "$C")${WINDOWS:+。下一班 ${NEXT_SLOT}}"
  exit 13
fi
if [ "$STATUS_ONLY" = 1 ]; then
  if [ -n "$WINDOWS" ]; then
    say "上线班次：每天 ${WINDOWS}，下一班 ${NEXT_SLOT}；main 上还有 $(git rev-list --count "${LIVE:-$MAIN}..$MAIN" 2>/dev/null || echo '?') 个提交没上线"
    [ -f "$STATE_DIR/last" ] && say "这台电脑上一班：$(cat "$STATE_DIR/last")"
  fi
  printf '%s\n' "$STATUS" | sed -n 's/^URGENT=/急事上线：/p'
  # 公开仓同步到哪了（读不到只提示一句，不影响 --status）；本机测试（DEPLOY_LOCAL）默认不看
  if [ "${DEPLOY_OSS_STATUS:-$([ -n "$LOCAL" ] && echo 0 || echo 1)}" != 0 ] && { [ -n "${DEPLOY_OSS_SYNC:-}" ] || [ -f scripts/oss-sync.mjs ]; }; then
    ${DEPLOY_OSS_SYNC:-node scripts/oss-sync.mjs} --status --brief 2>/dev/null || say '公开仓：读不到同步状态（node scripts/oss-sync.mjs --status 看原因）'
  fi
  exit 0
fi
[ -n "$LOCKED" ] && die 4 "部署锁被占用：$LOCKED 的部署还在跑（等了 $LOCK_WAIT 秒还没结束）。这是正常的互斥，不是出错：过几分钟用 deploy/deploy.sh --status 看锁放了没有、线上是不是已经包含你的提交（包含就不用再部署），再重新运行。锁是 flock，部署进程没了会自动释放，一般不要手动删锁文件（真卡住的处理见 deploy/DEPLOY.md「部署锁卡住了」）。"
[ -n "$LEFTOVER" ] && die 8 "上次部署被打断，$ROOT 下留下了 ${LEFTOVER}，不知道线上现在是新代码还是旧代码。到服务器上看一下：服务正常就删掉这些 .prev；不正常就把 X.prev 换回 X 再 systemctl restart ${SERVICE}。处理好再部署。"

# ---------- 3. 不能冲掉别人更新的部署 ----------
NEED_FORCE=''
# 别人（比如刚才等的那个部署）已经部署了包含 HEAD 的更新版本：HEAD 已经在线上，不用再部署
if [ "$FORCE" != 1 ] && [ -n "$LIVE" ] && [ "$LIVE" != "$HEAD" ] && git cat-file -e "$LIVE^{commit}" 2>/dev/null && git merge-base --is-ancestor HEAD "$LIVE"; then
  say "== 线上版本 $(printf '%.12s' "$LIVE") 已经包含 HEAD ${SHORT}，不用再部署。"
  # 线上比 HEAD 新：不拿旧的 HEAD 同步公开仓（会把公开仓倒回去），让部署了新版本的那次去同步
  [ "$OSS" = 1 ] && say "（--oss：HEAD 不是线上最新，这次不同步公开仓；要同步就在 $REMOTE/$BRANCH 最新的提交上跑 node scripts/oss-sync.mjs）"
  exit 0
fi
# ---------- 不是急事：等班次 ----------
if [ -n "$WINDOWS" ] && [ -z "$URGENT" ]; then
  if [ "$WINDOW" = 0 ]; then
    [ "$LIVE" != "$HEAD" ] || { say "== 线上已经是 ${SHORT}，不用再部署。"; exit 0; }
    say "== 没有部署，排上队了：$SHORT 已经在 $REMOTE/$BRANCH 上，$NEXT_SLOT 和别的改动一起上线，不用再跑部署。"
    say "   等上线用 report_status 的 waiting，waiting_for 原样写：等上线 $(printf '%.12s' "$HEAD") 最晚 $NEXT_BY"
    say "   然后结束这一轮，不要轮询：上线后系统会叫醒你做线上核对。"
    say "   很多人用不了、丢数据、安全问题才不等：deploy/deploy.sh --urgent \"原因\""
    exit 13
  fi
  [ "$SLOT" != - ] || die 13 "现在不在上线班次里（每天 ${WINDOWS}），下一班 $NEXT_SLOT"
  [ "$(cat "$STATE_DIR/slot" 2>/dev/null)" != "$SLOT" ] || die 13 "$SLOT 这一班已经上过了，下一班 $NEXT_SLOT"
  if [ "$LIVE" = "$HEAD" ]; then
    say "== 没有新改动，这一班不部署。"
    slot_done
    exit 0
  fi
fi
if [ -z "$LIVE" ]; then
  NEED_FORCE='服务器上没有 VERSION，不知道线上是哪个版本（第一次用 deploy.sh 时会这样）'
elif ! git cat-file -e "$LIVE^{commit}" 2>/dev/null; then
  NEED_FORCE="线上版本 $(printf '%.12s' "$LIVE") 在你这里找不到（不在 $REMOTE 上：可能是别人从没推送的分支部署的）"
elif ! git merge-base --is-ancestor "$LIVE" HEAD; then
  NEED_FORCE="线上版本 $(printf '%.12s' "$LIVE") 不在 HEAD $SHORT 的历史里：部署会冲掉它比你多的改动"
fi
if [ -n "$NEED_FORCE" ]; then
  if [ "$FORCE" != 1 ]; then
    die 5 "${NEED_FORCE}。先 git pull 合上线上的改动再部署；确实要覆盖就加 --force。"
  fi
  say "警告：${NEED_FORCE}。"
  printf '确定要覆盖就输入 overwrite：'
  ANS=''
  read -r ANS || true
  [ "$ANS" = overwrite ] || die 5 '没有确认，取消。'
elif [ "$LIVE" = "$HEAD" ]; then
  say '线上已经是这个版本，重新部署一次。'
fi

# ---------- 4. 打包上传，在服务器上部署 ----------
BY=$( (git config user.name || whoami) 2>/dev/null | tr -d '"\\' | tr -d '\000-\037')@$(hostname 2>/dev/null | tr -d '"\\' | tr -d '\000-\037')
case "$BY" in *\'*) BY=$(printf '%s' "$BY" | tr -d "'") ;; esac
# 本机以前被 kill -9 之类留下的打包目录（一天以上没动过的）顺手清掉
find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'errand-deploy.*' -type d -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
TMP=$(mktemp -d "${TMPDIR:-/tmp}/errand-deploy.XXXXXX")
# Ctrl-C / 被杀：先退出，退出时删掉本次的打包目录（只在 INT 里删不退出的话脚本会接着往下跑）
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT HUP
trap 'exit 143' TERM
git archive --format=tar.gz -o "$TMP/payload.tgz" HEAD -- relay/src relay/public relay/package.json relay/package-lock.json relay/tsconfig.json shared
cp deploy/deploy-remote.sh "$TMP/deploy-remote.sh"
if [ -n "${DEPLOY_SLIDES_SAMPLE:-}" ]; then
  cp "$DEPLOY_SLIDES_SAMPLE" "$TMP/sample.pptx"
  cp deploy/test-slides.mjs "$TMP/test-slides.mjs"
fi
# Caddy 配置（服务器上 /etc/caddy/Caddyfile）：和这个提交里的不一样才换，换之前先校验，reload 失败换回原来的
git show HEAD:deploy/Caddyfile >"$TMP/Caddyfile"
# 这个版本包含哪些提交：relay 靠它告诉等上线的事项“你的提交上了”（relay/src/deploywait.ts）
git rev-list -n 3000 HEAD >"$TMP/COMMITS"

# ---------- 安卓安装包：原生部分改了才打包，一起传上去 ----------
APK_SRC=$(sh android-app/build-apk.sh --fingerprint HEAD)
APK_VC=$(sh android-app/build-apk.sh --version-code HEAD)
if [ -n "$APK_LIVE_SRC" ] && [ "$APK_LIVE_SRC" = "$APK_SRC" ]; then
  say "安卓 App 的原生部分没改，服务器上的安装包不动。"
elif [ "$SKIP_APK" = 1 ]; then
  say "注意：安卓 App 的原生部分改了（或者服务器上还没有安装包），但加了 --skip-apk：这次不发新安装包，手机上的 App 不会提示更新。"
else
  if [ -n "$APK_LIVE_VC" ] && [ "${APK_VC:-0}" -le "$APK_LIVE_VC" ]; then
    die 10 "安卓 App 的原生部分（android-app）改了，但 android-app/android/app/build.gradle 里的 versionCode 还是 ${APK_VC:-?}，服务器上的安装包已经是 ${APK_LIVE_VC}：手机上没法覆盖安装。把 versionCode 改成 $((APK_LIVE_VC + 1))（versionName 也可以改），提交推送后再部署；这次只想部署服务器就加 --skip-apk。"
  fi
  say "== 安卓 App 的原生部分改了：打包 versionCode $APK_VC${NEXT_VERSION:+（versionName ${NEXT_VERSION}）}"
  if ! ERRAND_APK_STRICT=1 ERRAND_VERSION_NAME="$NEXT_VERSION" ${DEPLOY_APK_BUILD:-sh android-app/build-apk.sh} "$TMP/android"; then
    die 10 "安卓安装包没打出来（原因见上面）。在装了 Android SDK、有签名密钥的那台 Mac 上部署；这次只想部署服务器就加 --skip-apk（手机上的 App 不会提示更新）。"
  fi
  [ -f "$TMP/android/android.json" ] || die 10 '打包脚本没有生成 android.json'
fi

# ---------- iPhone App 配置：本机的 ios.json 和服务器上的不一样才带上去 ----------
IOS_CFG=${ERRAND_IOS_CONFIG:-$HOME/.config/errand/ios.json}
if [ -f "$IOS_CFG" ]; then
  IOS_SHA=$({ sha256sum "$IOS_CFG" 2>/dev/null || shasum -a 256 "$IOS_CFG"; } | cut -c1-64)
  if [ "$IOS_SHA" != "$IOS_LIVE_SHA" ]; then
    node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(typeof j!=="object"||!j)process.exit(1)' "$IOS_CFG" 2>/dev/null ||
      die 1 "$IOS_CFG 不是合法的 JSON（格式见 ios-app/README.md“服务器配置”）"
    mkdir -p "$TMP/ios" && cp "$IOS_CFG" "$TMP/ios/ios.json" && chmod 600 "$TMP/ios/ios.json"
    say "iPhone App 配置（${IOS_CFG}）和服务器上的不一样：这次一起带上去"
  fi
fi

# ---------- 火山豆包云端语音配置：本机的 volc-tts.json 和服务器上的不一样才带上去 ----------
VOLC_TTS_CFG=${ERRAND_VOLC_TTS_CONFIG:-$HOME/.config/errand/volc-tts.json}
if [ -f "$VOLC_TTS_CFG" ]; then
  VOLC_TTS_SHA=$({ sha256sum "$VOLC_TTS_CFG" 2>/dev/null || shasum -a 256 "$VOLC_TTS_CFG"; } | cut -c1-64)
  if [ "$VOLC_TTS_SHA" != "$VOLC_TTS_LIVE_SHA" ]; then
    node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(typeof j!=="object"||!j||Array.isArray(j))process.exit(1)' "$VOLC_TTS_CFG" 2>/dev/null ||
      die 1 "$VOLC_TTS_CFG 不是合法的 JSON（格式见 docs/voice-plan.md）"
    mkdir -p "$TMP/tts" && cp "$VOLC_TTS_CFG" "$TMP/tts/volc.json" && chmod 600 "$TMP/tts/volc.json"
    say "云端语音配置（${VOLC_TTS_CFG}）和服务器上的不一样：这次一起带上去"
  fi
fi

# ---------- 电脑端更新包：打包用到的文件变了才打，打不出来只警告（服务器照常部署） ----------
# 指纹 = 这些路径在 HEAD 里的 git 树哈希合起来再哈希一次（路径不存在就当空）
fp() { for p in "$@"; do git rev-parse "HEAD:$p" 2>/dev/null || echo "-"; done | git hash-object --stdin; }
DESK_AGENT_FP=$(fp agent/src shared agent/package.json agent/package-lock.json agent/scripts/build-package.mjs desktop-app/src/appupdate-core.js)
DESK_APP_FP=$(fp desktop-app/src desktop-app/package.json desktop-app/package-lock.json desktop-app/scripts desktop-app/build desktop-app/assets agent/scripts/build-package.mjs)
DESK_WHAT=''
[ "$DESK_LIVE_AGENT_SRC" = "$DESK_AGENT_FP" ] || DESK_WHAT="--agent"
[ "$DESK_LIVE_APP_SRC" = "$DESK_APP_FP" ] || DESK_WHAT="$DESK_WHAT --app"
DESK_WARN=''
if [ -z "$DESK_WHAT" ]; then
  say "电脑端（接活程序、桌面 App）没改，服务器上的更新包不动。"
elif [ "$SKIP_DESKTOP" = 1 ]; then
  say "注意：电脑端改了，但加了 --skip-desktop：这次不发电脑端更新包，装了 App 的电脑不会更新。"
elif [ -z "$NEXT_VERSION" ]; then
  DESK_WARN='服务器没给出这次的版本号'
else
  DESK_NAMES=''
  case "$DESK_WHAT" in *agent*) DESK_NAMES=' 接活程序' ;; esac
  case "$DESK_WHAT" in *app*) DESK_NAMES="$DESK_NAMES 桌面 App（要几分钟）" ;; esac
  say "== 电脑端改了：打包${DESK_NAMES}，版本 $NEXT_VERSION"
  # shellcheck disable=SC2086
  if ${DEPLOY_DESKTOP_BUILD:-node desktop-app/scripts/release.mjs} "$TMP/desktop" --version "$NEXT_VERSION" $DESK_WHAT --agent-src "$DESK_AGENT_FP" --app-src "$DESK_APP_FP" >"$TMP/desktop-build.log" 2>&1; then
    if ls "$TMP"/desktop/*/latest.json >/dev/null 2>&1; then
      tail -n 3 "$TMP/desktop-build.log"
      say "电脑端更新包打好了：$(cd "$TMP/desktop" && ls */latest.json | tr '\n' ' ')"
    else
      DESK_WARN='打包脚本没有生成 latest.json'
    fi
  else
    tail -n 15 "$TMP/desktop-build.log"
    DESK_WARN='打包失败（原因见上面几行）'
  fi
fi
rm -f "$TMP/desktop-build.log"
if [ -n "$DESK_WARN" ]; then
  rm -rf "$TMP/desktop"
  say "警告：电脑端更新包没打出来：${DESK_WARN}。服务器照常部署；装了 App 的电脑这次不会更新，下次部署会再打。"
fi
{
  printf "ROOT='%s'\n" "$ROOT"
  printf "SERVICE='%s'\n" "$SERVICE"
  printf "COMMIT='%s'\n" "$HEAD"
  printf "EXPECT_LIVE='%s'\n" "${LIVE:-none}"
  printf "RELEASE='%s'\n" "$NEXT_VERSION"
  printf "BY='%s'\n" "$BY"
  case "${DEPLOY_INSTALL_SLIDES:-}" in 1) echo INSTALL_SLIDES=1 ;; esac
  printf "URGENT='%s'\n" "$URGENT"
  # 测试用的替身（正式部署时都是空的，用服务器上的默认值）
  printf "SYSTEMCTL='%s'\n" "${DEPLOY_SYSTEMCTL:-}"
  printf "NPM='%s'\n" "${DEPLOY_NPM:-}"
  printf "RUNAS='%s'\n" "${DEPLOY_RUNAS-runuser -u remote-claude --}"
  printf "HEALTH_URL='%s'\n" "${DEPLOY_HEALTH_URL:-}"
  printf "HEALTH_TIMEOUT='%s'\n" "${DEPLOY_HEALTH_TIMEOUT:-}"
  printf "BACKUP_DIR='%s'\n" "${DEPLOY_BACKUP_DIR:-}"
  # 本机测试（DEPLOY_LOCAL=1）默认不动 Caddy
  printf "CADDYFILE='%s'\n" "${DEPLOY_CADDYFILE-$([ -n "$LOCAL" ] || echo /etc/caddy/Caddyfile)}"
  printf "CADDY='%s'\n" "${DEPLOY_CADDY:-}"
  # 保留期限：部署备份留几份、电脑端安装包留几个版本、系统日志（journald）总量上限（本机测试默认不动 journald）
  printf "BACKUP_KEEP='%s'\n" "$(printf '%s' "${DEPLOY_BACKUP_KEEP:-2}" | tr -cd '0-9')"
  printf "DESK_KEEP='%s'\n" "$(printf '%s' "${DEPLOY_DESKTOP_KEEP:-1}" | tr -cd '0-9')"
  printf "JOURNAL_MAX='%s'\n" "$(printf '%s' "${DEPLOY_JOURNAL_MAX:-200M}" | tr -cd '0-9KMGkmg')"
  printf "JOURNALD_CONF='%s'\n" "${DEPLOY_JOURNALD_CONF-$([ -n "$LOCAL" ] || echo /etc/systemd/journald.conf.d/errand.conf)}"
} >"$TMP/params.sh"
say "== 部署 $SHORT${NEXT_VERSION:+（版本 ${NEXT_VERSION}）}到服务器"
set +e
# 上传到服务器的临时目录，在那里后台启动部署（脱离 ssh），再跟着打印它的日志直到结束
STARTED=$(tar -czf - -C "$TMP" . | on_server 'd=$(mktemp -d "${TMPDIR:-/tmp}/errand-deploy.XXXXXX") || exit 1; trap "rm -rf \"\$d\"; exit 1" HUP INT TERM PIPE; tar -xzf - -C "$d" || { rm -rf "$d"; exit 1; }; trap - HUP INT TERM PIPE; sh "$d/deploy-remote.sh" start "$d"')
RC=$?
RUN_DIR=$(printf '%s\n' "$STARTED" | sed -n 's/^RUN_DIR=//p')
if [ "$RC" != 0 ] || [ -z "$RUN_DIR" ]; then
  set -e
  die 1 '上传或启动部署失败（ssh 断了？），线上没动。重试一次。'
fi
case "$RUN_DIR" in *\'*) die 1 "服务器上的临时目录名不对：$RUN_DIR" ;; esac
on_server "sh '$RUN_DIR/deploy-remote.sh' follow '$RUN_DIR'"
RC=$?
set -e
# --oss：服务器部署成功（含只是安卓 / 电脑端包没放上去的 11、12）就把这个提交同步到公开仓
case $RC in 0 | 11 | 12)
  [ "$WINDOW" = 1 ] && slot_done
  oss_sync "$NEXT_VERSION" ;;
esac
case $RC in
  0)
    say "== 完成：线上现在是 ${SHORT}（版本号见上面“部署成功”那行）"
    if [ -n "$DESK_WARN" ]; then
      printf '服务器部署成功，但电脑端更新包没打出来（%s）：装了 App 的电脑这次不会更新。修好后下次部署会再打；不想打就加 --skip-desktop。\n' "$DESK_WARN" >&2
      exit 12
    fi
    ;;
  3) die 4 '别人刚拿到了部署锁（见上面）。等它结束再来。' ;;
  4) die 7 '检查之后又有人部署了新版本（见上面）。重新运行 deploy.sh（会重新检查）。' ;;
  6) printf '部署失败，已自动回滚到之前的版本（见上面的日志）。\n' >&2 ; exit 6 ;;
  8) die 8 '上次部署被打断、服务器上留下了 .prev（见上面），处理好再部署。' ;;
  11) printf '服务器部署成功（线上是 %s），但安卓安装包没放上去（见上面）：手机上的 App 不会提示更新。处理好后重新运行 deploy.sh。\n' "$SHORT" >&2 ; exit 11 ;;
  12) printf '服务器部署成功（线上是 %s），但电脑端更新包没放上去（见上面）：装了 App 的电脑这次不会更新。下次部署会再试。\n' "$SHORT" >&2 ; exit 12 ;;
  255) printf '和服务器的连接断了。部署在服务器上照样进行（做完或者自动回滚）：过一会儿用 deploy/deploy.sh --status 看线上版本；日志在服务器的 %s/log。\n' "$RUN_DIR" >&2 ; exit 9 ;;
  *) printf '部署失败（服务器端返回 %s，见上面的日志）。\n' "$RC" >&2 ; exit 1 ;;
esac
