#!/bin/sh
# 到点把 main 上攒的改动一起部署（班次见 deploy/instance.env 的 DEPLOY_WINDOWS）。不跑模型。
#   deploy/window.sh install    在这台 Mac 上装定时（launchd，每个班次一次）；用单独的一份代码 ~/.errand/deploy/repo，不碰主目录
#   deploy/window.sh uninstall  去掉定时
#   deploy/window.sh run        launchd 到点跑的：拉最新 main → deploy.sh --window。没有新改动就不部署
# 日志：~/.errand/deploy/log；上一班的结果：~/.errand/deploy/last（deploy.sh --status 会显示）
set -eu
STATE=${DEPLOY_STATE_DIR:-$HOME/.errand/deploy}
LABEL=com.errand.deploy-window
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

install() {
  TOP=$(cd "$(dirname "$0")/.." && pwd)
  mkdir -p "$STATE" "$(dirname "$PLIST")"
  ORIGIN=$(git -C "$TOP" remote get-url origin)
  [ -d "$STATE/repo/.git" ] || git clone -q --branch main "$ORIGIN" "$STATE/repo"
  [ "$(git -C "$STATE/repo" remote get-url origin)" = "$ORIGIN" ] && [ -f "$STATE/repo/deploy/window.sh" ] || { echo '独立部署目录的仓库或脚本不对，未安装'; exit 1; }
  WINDOWS=$(sed -n 's/^DEPLOY_WINDOWS=//p' "$TOP/deploy/instance.env" | tr -d "'\"\r")
  WTZ=$(sed -n 's/^DEPLOY_WINDOW_TZ=//p' "$TOP/deploy/instance.env" | tr -d "'\"\r")
  [ -n "$WINDOWS" ] || { echo 'deploy/instance.env 里没有 DEPLOY_WINDOWS'; exit 1; }
  # launchd 按这台电脑的时区算：和班次的时区对不上就别装错时间
  [ "$(date +%z)" = "$(TZ=${WTZ:-Asia/Taipei} date +%z)" ] || { echo "这台电脑的时区和班次的时区（${WTZ:-Asia/Taipei}）不一样，没装"; exit 1; }
  {
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n'
    printf '<key>Label</key><string>%s</string>\n' "$LABEL"
    printf '<key>ProgramArguments</key><array><string>/bin/sh</string><string>%s/repo/deploy/window.sh</string><string>run</string></array>\n' "$STATE"
    printf '<key>EnvironmentVariables</key><dict><key>PATH</key><string>%s:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>\n' "$(dirname "$(command -v node)")"
    printf '<key>StartCalendarInterval</key><array>\n'
    for t in $(printf '%s' "$WINDOWS" | tr ',' ' '); do
      h=${t%:*}; m=${t#*:}
      printf '<dict><key>Hour</key><integer>%s</integer><key>Minute</key><integer>%s</integer></dict>\n' "$((1$h - 100))" "$((1$m - 100))"
    done
    printf '</array>\n<key>StandardOutPath</key><string>%s/log</string>\n<key>StandardErrorPath</key><string>%s/log</string>\n</dict></plist>\n' "$STATE" "$STATE"
  } >"$PLIST"
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "装好了：每天 ${WINDOWS} 统一上线。日志 $STATE/log"
}

run() {
  cd "$STATE/repo"
  note() { printf '%s %s\n' "$(date '+%m-%d %H:%M')" "$1" >"$STATE/last"; echo "== $(date '+%F %T') $1"; }
  # 日志只留最近的（launchd 一直开着这个文件追加，就地截短）
  if [ -f "$STATE/log" ] && [ "$(wc -c <"$STATE/log" 2>/dev/null || echo 0)" -gt 2000000 ]; then tail -c 500000 "$STATE/log" >"$STATE/log.tmp" && cat "$STATE/log.tmp" >"$STATE/log"; rm -f "$STATE/log.tmp"; fi
  echo "== $(date '+%F %T') 班次开始"
  # 上一次为网络、部署锁失败的过几分钟再来；班次过了 deploy.sh 自己会拒绝
  for try in 1 2 3 4; do
    [ "$try" = 1 ] || sleep "${DEPLOY_WINDOW_RETRY:-300}"
    if ! { git fetch -q origin main && git checkout -q --detach -f origin/main; }; then rc=1; continue; fi
    rc=0
    # 每次用刚拉下来的脚本；电脑端打包要的依赖 release.mjs 自己装
    if [ -z "${DEPLOY_LOCAL:-}" ]; then
      DEPLOY_OSS_STATUS=0 sh deploy/deploy.sh --status </dev/null || { rc=1; continue; }
    fi
    sh deploy/deploy.sh --window </dev/null || rc=$?
    case $rc in
      0) note "上完了，线上是 $(git rev-parse --short HEAD)"; return 0 ;;
      11 | 12) note "服务器上完了（$(git rev-parse --short HEAD)），但安装包没放上去（退出码 ${rc}）"; return 0 ;;
      13) note '这一班不用再上'; return 0 ;;
      1 | 4 | 7 | 9) ;;
      *) break ;;
    esac
  done
  note "这一班没上成（退出码 ${rc}），看 $STATE/log"
  return 1
}

# 整个文件先读完再执行：run 会把自己换成新版本
main() {
  case "${1:-}" in
    install) install ;;
    uninstall) launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; rm -f "$PLIST"; echo '定时去掉了' ;;
    run) run ;;
    *) sed -n '2,6p' "$0"; exit 1 ;;
  esac
}
main "$@"; exit
