#!/bin/sh
# 在 iOS 模拟器里跑一遍 Awen iPhone App（不需要开发者签名）：编译、装、打开线上网页，
# 模拟一次“分享 → Awen”和一条推送，读 App 里的桥接自检（-AwenSelfTest，调试版才有），截图存到 out/ios-sim-*.png。
#   ios-app/scripts/sim-test.sh            用（或新建）模拟器“Awen Test iPhone”
#   SIM_SECONDS=40                         自检跑多久
set -eu
TOP=$(git rev-parse --show-toplevel)
APP_DIR="$TOP/ios-app"
DD=${DERIVED_DATA:-/tmp/awen-ios-dd}
BUNDLE=app.errand.awen
GROUP=group.app.errand.awen
OUT="$TOP/out"
mkdir -p "$OUT"
LOG="$OUT/ios-sim-console.log"

say() { printf '%s\n' "$*"; }

say "== 编译（模拟器，不签名）"
( cd "$APP_DIR" && npx cap sync ios >/dev/null )
xcodebuild -project "$APP_DIR/ios/App/App.xcodeproj" -scheme App -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$DD" CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= build -quiet
APP="$DD/Build/Products/Debug-iphonesimulator/App.app"
[ -d "$APP/PlugIns/ShareExtension.appex" ] || { say "分享扩展没打进 App"; exit 1; }

DEV=$(xcrun simctl list devices available | sed -n 's/^ *Awen Test iPhone (\([0-9A-F-]*\)).*/\1/p' | head -1)
if [ -z "$DEV" ]; then
  TYPE=$(xcrun simctl list devicetypes | sed -n 's/^iPhone [0-9][0-9] (\(com\.apple[^)]*\))$/\1/p' | tail -1)
  RT=$(xcrun simctl list runtimes available | sed -n 's/^iOS .* - \(com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]*\)$/\1/p' | tail -1)
  DEV=$(xcrun simctl create "Awen Test iPhone" "$TYPE" "$RT")
fi
say "== 模拟器 $DEV"
xcrun simctl boot "$DEV" 2>/dev/null || true
xcrun simctl bootstatus "$DEV" -b >/dev/null
xcrun simctl terminate "$DEV" "$BUNDLE" 2>/dev/null || true
xcrun simctl install "$DEV" "$APP"
xcrun simctl privacy "$DEV" grant all "$BUNDLE" 2>/dev/null || true

# 模拟分享扩展写好的一次分享：一张图 + 一段文字
GROUP_DIR=$(xcrun simctl get_app_container "$DEV" "$BUNDLE" "$GROUP" 2>/dev/null || true)
if [ -n "$GROUP_DIR" ]; then
  ID=$(date +%s)000
  rm -rf "$GROUP_DIR/share" && mkdir -p "$GROUP_DIR/share/$ID"
  cp "$APP_DIR/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png" "$GROUP_DIR/share/$ID/0.png"
  SIZE=$(wc -c <"$GROUP_DIR/share/$ID/0.png" | tr -d ' ')
  printf '{"id":"%s","text":"模拟器分享测试 https://example.com","subject":"","files":[{"name":"awen.png","mime":"image/png","size":%s,"file":"0.png"}]}' "$ID" "$SIZE" >"$GROUP_DIR/share/$ID/manifest.json"
  say "== 模拟分享 $ID（$SIZE 字节）"
else
  say "== 拿不到 App Group 目录，跳过分享"
fi

say "== 启动（日志 $LOG）"
: >"$LOG"
xcrun simctl launch --terminate-running-process --console-pty "$DEV" "$BUNDLE" -AwenSelfTest >"$LOG" 2>&1 &
LPID=$!
sleep 8
[ -n "$GROUP_DIR" ] && xcrun simctl openurl "$DEV" "awen-share://share?id=$ID" || true
sleep 4
# 一条推送（模拟器直接投递，不经苹果服务器），tag 用来测“清通知”
cat >/tmp/awen-sim-push.apns <<JSON
{"Simulator Target Bundle":"$BUNDLE","aps":{"alert":{"title":"模拟器推送测试","body":"点开会打开事项页"},"sound":"default"},"url":"/#/","tag":"t:sim-test","id":"sim-1"}
JSON
xcrun simctl push "$DEV" "$BUNDLE" /tmp/awen-sim-push.apns || true
sleep 2
xcrun simctl io "$DEV" screenshot "$OUT/ios-sim-push.png" >/dev/null 2>&1 || true
sleep "${SIM_SECONDS:-20}"
xcrun simctl io "$DEV" screenshot "$OUT/ios-sim-app.png" >/dev/null 2>&1 || true
kill "$LPID" 2>/dev/null || true
say "== 自检结果（最后一条）"
grep -a 'AWEN_SELFTEST' "$LOG" | tail -1
say "截图：$OUT/ios-sim-push.png $OUT/ios-sim-app.png"
