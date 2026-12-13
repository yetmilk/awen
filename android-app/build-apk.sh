#!/bin/sh
# 打安卓 App 的正式安装包（App 内更新用），说明见 android-app/README.md“发布新版”。
#
#   android-app/build-apk.sh <输出目录>          打包当前工作区（应该和 HEAD 一致），输出 errand-android-<versionCode>.apk 和 android.json
#   android-app/build-apk.sh --fingerprint [提交]  只打印“会打进安装包的源码”的指纹（默认 HEAD）：部署脚本用它判断原生部分改没改
#   android-app/build-apk.sh --version-code [提交] 只打印那个提交里 build.gradle 的 versionCode
#
# ERRAND_VERSION_NAME=<版本号>（deploy.sh 设的，Errand 的版本号 YYYY.MM.DD.N）：打包时把 versionName 写成它，build.gradle 里的 versionName 不用改。
#
# 签名（不进 git）：android/keystore.properties，或环境变量 ERRAND_ANDROID_SIGNING 指的文件，或 ~/.config/errand/android-signing.properties。
# 打出来的包必须是 signing-cert.sha256 里那张证书签的（和手机上已装的 App 一样，才能覆盖安装），不是就报错。
# 需要：Node（npx cap sync）、JDK 17+、Android SDK（ANDROID_HOME，默认 ~/Library/Android/sdk）。
set -eu

say() { printf '%s\n' "$*"; }
die() {
  printf '打包失败：%s\n' "$*" >&2
  exit 1
}

TOP=$(git rev-parse --show-toplevel)
APP="$TOP/android-app"

# 会打进安装包的文件：android-app 下除了说明文档、这个脚本、证书指纹之外的所有受 git 管理的文件
fingerprint() {
  git -C "$TOP" ls-tree -r "$1" -- android-app |
    grep -v -E '	android-app/([^/]*\.md|build-apk\.sh|signing-cert\.sha256)$' |
    git -C "$TOP" hash-object --stdin
}
version_code() {
  git -C "$TOP" show "$1:android-app/android/app/build.gradle" | sed -n 's/^[[:space:]]*versionCode[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' | head -1
}

case "${1:-}" in
  --fingerprint)
    fingerprint "${2:-HEAD}"
    exit 0
    ;;
  --version-code)
    version_code "${2:-HEAD}"
    exit 0
    ;;
  '' | -h | --help)
    sed -n '2,10p' "$0"
    exit 1
    ;;
esac

OUT=$1
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
[ -d "$ANDROID_HOME" ] || die "找不到 Android SDK（${ANDROID_HOME}）。这台电脑不能打包：在装了 Android SDK 和签名密钥的那台 Mac 上部署。"
BT=$(ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -1)
[ -n "$BT" ] && [ -x "$BT/apksigner" ] && [ -x "$BT/aapt2" ] || die "Android SDK 里没有 build-tools（apksigner、aapt2）"

SIGNING="$APP/android/keystore.properties"
[ -f "$SIGNING" ] || SIGNING="${ERRAND_ANDROID_SIGNING:-$HOME/.config/errand/android-signing.properties}"
[ -f "$SIGNING" ] || die "没有签名配置（${SIGNING}）。这台电脑不能打包：在有签名密钥的那台 Mac 上部署，或者按 android-app/README.md“固定签名”配好。"

# ERRAND_APK_STRICT=1（deploy.sh 设的）：安装包必须和 HEAD 完全一致，有没提交的改动或没加进 git 的文件就不打
DIRTY=$(git -C "$TOP" status --porcelain -- android-app)
if [ -n "$DIRTY" ]; then
  [ -n "${ERRAND_APK_STRICT:-}" ] && die "android-app 下有没提交的改动或没加进 git 的文件（会打进安装包，但和 HEAD 对不上）：
$DIRTY
提交或删掉再部署。"
  say '注意：android-app 下有没提交的改动，打出来的包和 HEAD 不一致。'
fi

WANT_VC=$(sed -n 's/^[[:space:]]*versionCode[[:space:]]\{1,\}\([0-9]\{1,\}\).*/\1/p' "$APP/android/app/build.gradle" | head -1)
# versionName：用临时的 Gradle init 脚本（androidComponents 变体 API）覆盖 build.gradle 里写的（不改 android-app 里的文件，不影响上面的指纹）
WANT_VN=${ERRAND_VERSION_NAME:-}
case "$WANT_VN" in *[!0-9.]*) die "ERRAND_VERSION_NAME 只能有数字和点：$WANT_VN" ;; esac
WANT_CERT=$(tr -d ' \n' <"$APP/signing-cert.sha256")

say "== 打包安卓 App（versionCode $WANT_VC${WANT_VN:+，versionName $WANT_VN}）"
cd "$APP"
[ -d node_modules/@capacitor/android ] || npm ci --no-audit --no-fund || die 'npm ci 失败'
npx cap sync android || die 'npx cap sync android 失败'
if [ -z "$DIRTY" ] && [ -n "$(git -C "$TOP" status --porcelain -- android-app)" ]; then
  git -C "$TOP" status --short -- android-app >&2
  die 'npx cap sync 改了受 git 管理的文件（上面这些，多半是 Capacitor 插件版本和 package-lock 对不上）：确认没问题后提交，再打包。'
fi
rm -f android/app/build/outputs/apk/release/*.apk
INIT=''
if [ -n "$WANT_VN" ]; then
  INIT="$(mktemp -d "${TMPDIR:-/tmp}/errand-vn.XXXXXX")/version-name.gradle"
  cat >"$INIT" <<EOF
allprojects { p ->
  p.plugins.withId('com.android.application') {
    p.androidComponents.onVariants(p.androidComponents.selector().all()) { v ->
      v.outputs.each { it.versionName.set('$WANT_VN') }
    }
  }
}
EOF
fi
RC=0
(cd android && ./gradlew --quiet assembleRelease ${INIT:+--init-script "$INIT"}) || RC=$?
[ -z "$INIT" ] || rm -rf "$(dirname "$INIT")"
[ "$RC" = 0 ] || die 'gradlew assembleRelease 失败（看上面的错误）'
APK="$APP/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] || die "没有生成签过名的 app-release.apk（签名配置 $SIGNING 没生效？）"

CERT=$("$BT/apksigner" verify --print-certs "$APK" 2>/dev/null | sed -n 's/^Signer #1 certificate SHA-256 digest: //p' | head -1)
[ "$CERT" = "$WANT_CERT" ] || die "安装包的签名证书是 ${CERT}，不是 signing-cert.sha256 里的 ${WANT_CERT}：手机上不能覆盖安装。检查签名配置 ${SIGNING}。"
BADGING=$("$BT/aapt2" dump badging "$APK" 2>/dev/null | head -1)
VC=$(printf '%s' "$BADGING" | sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p")
VN=$(printf '%s' "$BADGING" | sed -n "s/.*versionName='\([^']*\)'.*/\1/p")
PKG=$(printf '%s' "$BADGING" | sed -n "s/^package: name='\([^']*\)'.*/\1/p")
[ "$PKG" = app.errand ] || die "包名是 ${PKG}，不是 app.errand"
[ "$VC" = "$WANT_VC" ] || die "安装包的 versionCode 是 ${VC}，build.gradle 里是 $WANT_VC"
[ -z "$WANT_VN" ] || [ "$VN" = "$WANT_VN" ] || die "安装包的 versionName 是 ${VN}，不是要写的 ${WANT_VN}（init 脚本没生效？）"

NAME="errand-android-$VC.apk"
cp "$APK" "$OUT/$NAME"
SHA=$(shasum -a 256 "$OUT/$NAME" | cut -d' ' -f1)
SIZE=$(wc -c <"$OUT/$NAME" | tr -d ' ')
SRC=$(fingerprint HEAD)
COMMIT=$(git -C "$TOP" rev-parse HEAD)
case "$VN" in *[\"\\]*) die "versionName 里不能有引号或反斜杠：$VN" ;; esac
printf '{"versionCode":%s,"versionName":"%s","file":"%s","size":%s,"sha256":"%s","src":"%s","commit":"%s","builtAt":"%s"}\n' \
  "$VC" "$VN" "$NAME" "$SIZE" "$SHA" "$SRC" "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$OUT/android.json"
say "安装包：$OUT/${NAME}（$VN / versionCode ${VC}，$SIZE 字节，sha256 ${SHA}）"
