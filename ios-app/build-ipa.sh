#!/bin/sh
# 打 Awen iPhone App 的正式包（App Store / TestFlight 用），可以直接传到 App Store Connect。说明见 ios-app/README.md。
#
#   ios-app/build-ipa.sh --check            只检查这台 Mac 能不能打包、上传（Xcode、开发者账号、签名、上传凭据），列出缺什么
#   ios-app/build-ipa.sh <输出目录>          打包：Archive（Release、自动签名）+ 导出 Awen.ipa
#   ios-app/build-ipa.sh --upload [输出目录] 打包并上传到 App Store Connect（处理完几分钟后出现在 TestFlight）
#
# 版本：MARKETING_VERSION（App 里显示的版本，默认工程里的 1.0；改就设环境变量 IOS_VERSION=1.1）；
#       构建号 CURRENT_PROJECT_VERSION 每次自动用北京时间 YYYYMMDDHHMM（TestFlight 要求同一版本下构建号递增）。
# 账号配置（不进 git）：~/.config/errand/ios-signing.json（ERRAND_IOS_SIGNING 可换路径）：
#   { "teamId": "XXXXXXXXXX",                                  付费开发者账号的 Team ID（developer.apple.com → Membership）
#     "asc": { "keyId": "…", "issuerId": "…", "keyFile": "AuthKey_….p8" } }   可选：App Store Connect API 密钥（App 管理权限），
#   有 asc 就不依赖 Xcode 里登录的 Apple ID，命令行全自动签名、上传；没有就用 Xcode → Settings → Accounts 里登录的账号。
set -eu

say() { printf '%s\n' "$*"; }
die() {
  printf '打包失败：%s\n' "$*" >&2
  exit 1
}

TOP=$(git rev-parse --show-toplevel)
APP="$TOP/ios-app"
PROJ="$APP/ios/App/App.xcodeproj"
SIGNING=${ERRAND_IOS_SIGNING:-$HOME/.config/errand/ios-signing.json}
BUNDLE=app.errand.awen

json() { # json <文件> <js 表达式，j 是内容>
  node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=('"$2"');process.stdout.write(v==null?"":String(v))' "$1" 2>/dev/null || true
}

TEAM=${IOS_TEAM_ID:-}
ASC_KEY_ID='' ASC_ISSUER='' ASC_KEY=''
if [ -f "$SIGNING" ]; then
  [ -n "$TEAM" ] || TEAM=$(json "$SIGNING" 'j.teamId')
  ASC_KEY_ID=$(json "$SIGNING" 'j.asc&&j.asc.keyId')
  ASC_ISSUER=$(json "$SIGNING" 'j.asc&&j.asc.issuerId')
  ASC_KEY=$(json "$SIGNING" 'j.asc&&j.asc.keyFile')
  case "$ASC_KEY" in '' | /*) ;; *) ASC_KEY="$(dirname "$SIGNING")/$ASC_KEY" ;; esac
fi

# 检查：缺什么一条条列出来（--check 只做这个）
check() {
  missing=0
  if ! xcodebuild -version >/dev/null 2>&1; then
    say "✘ 没有 Xcode（App Store 装 Xcode，再运行一次 sudo xcodebuild -runFirstLaunch）"
    missing=1
  else
    say "✔ $(xcodebuild -version | head -1)"
  fi
  # Xcode 里登录的团队：免费的个人团队（Personal Team）不能推送、不能上 TestFlight
  TEAMS=$(defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2>/dev/null | tr -d ' ;"' | grep -E '^(teamID|isFreeProvisioningTeam|teamName)=' | paste -d' ' - - - 2>/dev/null || true)
  if [ -n "$TEAMS" ]; then
    printf '%s\n' "$TEAMS" | while read -r a b c; do
      free=$(printf '%s %s %s' "$a" "$b" "$c" | sed -n 's/.*isFreeProvisioningTeam=\([01]\).*/\1/p')
      id=$(printf '%s %s %s' "$a" "$b" "$c" | sed -n 's/.*teamID=\([A-Z0-9]*\).*/\1/p')
      [ "$free" = 1 ] && say "  Xcode 里登录了团队 $id：免费个人团队，不能用推送 / TestFlight" || say "  Xcode 里登录了团队 $id（付费）"
    done
  fi
  if [ -z "$TEAM" ]; then
    say "✘ 不知道用哪个 Team：在 $SIGNING 写 {\"teamId\": \"…\"}（付费开发者账号的 Team ID）"
    missing=1
  else
    say "✔ Team ID $TEAM"
  fi
  if [ -n "$ASC_KEY_ID" ] && [ -n "$ASC_ISSUER" ] && [ -f "$ASC_KEY" ]; then
    say "✔ App Store Connect API 密钥 $ASC_KEY_ID（命令行签名、上传都用它）"
  elif [ -n "$ASC_KEY_ID$ASC_ISSUER$ASC_KEY" ]; then
    say "✘ $SIGNING 里的 asc 不完整（要 keyId、issuerId、keyFile，keyFile 文件要在）"
    missing=1
  else
    say "· 没配 App Store Connect API 密钥：签名、上传用 Xcode 里登录的 Apple ID（要是付费账号）"
  fi
  return $missing
}

UPLOAD=0
case "${1:-}" in
  --check)
    check && say '可以打包。' || { say '还不能打包（见上面 ✘ 的几条，ios-app/README.md“需要你做的”有步骤）。'; exit 1; }
    exit 0
    ;;
  --upload)
    UPLOAD=1
    shift
    ;;
  '' | -h | --help)
    sed -n '2,14p' "$0"
    exit 1
    ;;
esac
OUT=${1:-$APP/build}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

check >/dev/null || { check; die '这台 Mac 还不能打包（见上面）'; }

AUTH=''
if [ -n "$ASC_KEY_ID" ] && [ -f "$ASC_KEY" ]; then
  AUTH="-authenticationKeyPath $ASC_KEY -authenticationKeyID $ASC_KEY_ID -authenticationKeyIssuerID $ASC_ISSUER"
fi
BUILD_NO=$(TZ=Asia/Shanghai date +%Y%m%d%H%M)
VERSION_ARGS="CURRENT_PROJECT_VERSION=$BUILD_NO"
[ -n "${IOS_VERSION:-}" ] && VERSION_ARGS="$VERSION_ARGS MARKETING_VERSION=$IOS_VERSION"

say "== 同步 Capacitor 配置（npx cap sync ios）"
(cd "$APP" && { [ -d node_modules ] || npm ci --no-audit --no-fund; } && npx cap sync ios)

ARCHIVE="$OUT/Awen.xcarchive"
rm -rf "$ARCHIVE"
say "== Archive（Release，Team $TEAM，构建号 $BUILD_NO）"
# shellcheck disable=SC2086
xcodebuild -project "$PROJ" -scheme App -configuration Release -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic $VERSION_ARGS \
  -allowProvisioningUpdates $AUTH archive -quiet || die 'Archive 失败（见上面 xcodebuild 的报错；签名问题多半是账号还不是付费开发者，或没开 Push / App Groups 能力）'

PLIST="$OUT/ExportOptions.plist"
cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>destination</key><string>$([ "$UPLOAD" = 1 ] && echo upload || echo export)</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><false/>
</dict>
</plist>
EOF
say "== 导出$([ "$UPLOAD" = 1 ] && echo '并上传到 App Store Connect' || echo ' ipa')"
# shellcheck disable=SC2086
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$PLIST" -exportPath "$OUT" \
  -allowProvisioningUpdates $AUTH || die '导出 / 上传失败（见上面；App Store Connect 里要先建好 App，Bundle ID 是 '"$BUNDLE"'）'

VER=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' "$ARCHIVE/Info.plist" 2>/dev/null || echo '?')
if [ "$UPLOAD" = 1 ]; then
  say "已上传：版本 $VER（构建号 $BUILD_NO）。App Store Connect 处理完（一般 5～30 分钟）后在 TestFlight 里出现，内部测试员直接能装。"
else
  say "打好了：$OUT/Awen.ipa（版本 $VER，构建号 $BUILD_NO）。上传：ios-app/build-ipa.sh --upload，或用 Transporter App 拖进去。"
fi
