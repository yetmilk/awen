# Errand 安卓 App（外壳）

这是一个 [Capacitor](https://capacitorjs.com/) 安卓工程：App 里是一个全屏 WebView，直接打开线上的 Errand 网页
`https://awen.example.com:8443`（`relay/public` 那一套）。界面只有网页这一份代码：
网页更新后，App 下次打开或刷新就是新版，**不用重装**。只有改了这个目录里的原生部分（图标、分享、推送、服务器地址等）才需要发新安装包：
加 `versionCode` 后部署，`deploy/deploy.sh` 会打包并传到服务器，App 里提示“有新版本”，点“更新”就装（见下面“发布新版”）。

原生层只做了这些：

| 功能 | 做法 |
| --- | --- |
| 没有浏览器地址栏、标题栏 | 全屏 WebView |
| 启动画面、状态栏 | 底色 `#F4EFE4`（深色模式 `#0F1714`），图标同 `relay/public/icon.svg`；状态栏透明，网页画到状态栏下面（网页已用 `viewport-fit=cover` + `env(safe-area-inset-*)` 留出位置），图标深浅跟随系统 |
| 返回键 | 先问网页 `window.errandHandleBack()`（`relay/public/native.js`）：返回 `true` 表示网页已处理（关弹窗、后退，或从通知直接打开的会话页回到首页）；否则网页有上一页就后退，已经是第一页就把 App 退到后台（和系统自带应用一样，回来时页面还在） |
| 键盘 | `adjustResize`，键盘弹出时页面变矮，聊天输入框跟着上移 |
| 外部链接 | 别的域名的链接交给系统浏览器打开；同域名的链接（比如附件图片）在 App 里打开，按返回键回来 |
| 选文件 | `<input type=file accept="image/*,video/*">` 弹出系统选择器：相册 / 文件，外加“拍照”“录像”入口（不需要相机权限） |
| 登录状态 | WebView 的 localStorage、Cookie 都会保留，只有卸载 App 或清除数据才会丢 |
| 系统分享 | 相册、录屏、浏览器里“分享 → Errand”，内容通过 `errand-share` 事件交给网页（见下面的约定） |
| 切后台 / 锁屏 | 切到后台、锁屏（屏幕关了）、回到前台时 `window.__errandAppState` 设成 `background` / `locked` / `foreground` 并发 `errand-app-state` 事件（`detail.state`），网页的 `taskhere.js` 报给 relay，交给 Awen 当“用户此刻”的事实。versionCode 7 起（`features` 含 `appState`）。做不到的：App 被系统杀掉 / 冻结时网页不再跑，relay 只能从连接断开、很久没再报看出来 |
| 分享出去 | 网页调用 `window.ErrandAndroid.share({url, name, text, title})`（`features` 含 `share`，versionCode 9 起）：给了 `url` 就原生下载到缓存目录（`cache/share-out`，上限 200 MB）再带文件调起系统分享面板，`text`（链接）一起带上；没给 `url` 只分享文字。验收视频卡片的“分享”按钮用它（`relay/public/mediashare.js`） |
| 麦克风（语音消息、通话） | 网页用 `getUserMedia({audio:true})` + `MediaRecorder` 录音。Manifest 声明 `RECORD_AUDIO`、`MODIFY_AUDIO_SETTINGS`；网页第一次要麦克风时，Capacitor 自带的 `BridgeWebChromeClient.onPermissionRequest`（`ErrandWebChromeClient` 继承它，没有覆盖）弹系统权限框，同意后放行、拒绝则网页的 `getUserMedia` 失败（`NotAllowedError`）；之后可在系统设置里改。versionCode 12 起（`features` 含 `mic`）；旧版 App 没声明权限，网页会一直拿不到麦克风。versionCode 14 起 WebView 允许不经手势放声音（`setMediaPlaybackRequiresUserGesture(false)`），通话里 Awen 的回复不会被系统拦住 |
| 连不上服务器 | 显示 `www/offline.html`（“连不上 Errand”+ 重试按钮） |
| 识别是不是在 App 里 | `window.ErrandAndroid?.isApp`；User-Agent 末尾带 `ErrandAndroid/0.1`；页面里也有 `window.Capacitor` |
| 推送通知 | 不依赖 FCM / ntfy：前台服务和 relay 保持一条 WebSocket，收到消息弹系统通知（见下面“推送”） |
| App 内更新 | 网页发现服务器上有更新的安装包时提示“有新版本”；点“更新”由原生层下载、核对 SHA-256 / 包名 / 版本 / 签名，再调起系统安装框（见下面“发布新版”） |

## 版本

| 组件 | 版本 |
| --- | --- |
| Capacitor（core / android / cli） | 9.0.0，插件 `@capacitor/splash-screen` 9.0.2 |
| OkHttp（推送 WebSocket） | 4.12.0 |
| androidx.webkit（`window.ErrandAndroid`） | 1.17.1 |
| Android Gradle Plugin | 9.4.1 |
| Gradle（wrapper） | 9.8.2（可以直接跑在 JDK 25 上） |
| JDK | 本机的 Temurin 25 |
| compileSdk / targetSdk | 36（模板默认 37，本机只装了 android-36） |
| minSdk | 26（Android 8.0） |
| androidx.core | 1.17.0（1.19 要求 compileSdk 37，所以降了一档） |

装好 SDK platform 37 以后，可以把 `android/variables.gradle` 里的 `compileSdkVersion`、`targetSdkVersion` 改回 37、`androidxCoreVersion` 改回 `1.19.1`。
`android/gradle.properties` 里设了 `android.builder.sdkDownload=false`：缺 SDK 组件时直接报错，不会偷偷下载。

## 打包

前提：Node 和 JDK（17 以上，本机是 25）；Android SDK 在 `~/Library/Android/sdk`（`android/local.properties` 里的 `sdk.dir`，
`npx cap add/sync` 时自动生成，不进 git；换电脑时自己建一个，或者设环境变量 `ANDROID_HOME`）。

### 调试版（debug）

```bash
cd android-app
npm install                  # 第一次或依赖变了时
npx cap sync android         # 把 capacitor.config.json 和 www/ 同步进安卓工程
cd android
./gradlew assembleDebug
```

产物：`android-app/android/app/build/outputs/apk/debug/app-debug.apk`（约 8 MB）。
调试版用的是本机 `~/.android/debug.keystore` 自动签名，可以直接装。

也可以一条命令：`npm run build:debug`。

### 正式版（release，带签名）

> **Errand 已经有固定签名了，不要再新建密钥**（新密钥签的包装不到现有手机上），见下面“固定签名”。发版用 `deploy/deploy.sh`（自动打包）或 `android-app/build-apk.sh`。
> 下面 1、2 步只在从零开始、还没有任何手机装过 App 时才需要。

1. 生成签名密钥（只做一次，**妥善保存**：以后升级必须用同一个密钥签名，丢了只能卸载重装、重新登录）：

   ```bash
   keytool -genkeypair -v -keystore ~/errand-release.jks -alias errand \
     -keyalg RSA -keysize 2048 -validity 10000
   ```

2. 新建 `android-app/android/keystore.properties`（已在 `.gitignore` 里，不会进 git）：

   ```properties
   storeFile=/Users/你的用户名/errand-release.jks
   storePassword=上一步设的密码
   keyAlias=errand
   keyPassword=上一步设的密码
   ```

3. 打包：

   ```bash
   cd android-app
   npx cap sync android
   cd android
   ./gradlew assembleRelease
   ```

   产物：`android-app/android/app/build/outputs/apk/release/app-release.apk`（约 3.5 MB；没开 R8 压缩，见 build.gradle 里的说明）。
   没有 `keystore.properties` 时也能打包，但得到的是不能安装的 `app-release-unsigned.apk`。

每次发新版前，把 `android/app/build.gradle` 里的 `versionCode` 加 1，否则手机上不能覆盖安装。
`versionName` 不用改：`deploy/deploy.sh` 打包时自动写成这次部署的 Errand 版本号（`YYYY.MM.DD.N`，`build-apk.sh` 的 `ERRAND_VERSION_NAME`）。

### 固定签名（重要）

手机上的 App 只能被**同一把密钥**签名的新包覆盖安装；换了密钥只能卸载重装（丢登录）。

- 这把密钥就是 2026-12-04 第一版 App（`app-debug.apk`）用的那把：开发用的那台 Mac 上的 `~/.android/debug.keystore`
  （证书 SHA-256 写在 `signing-cert.sha256`，`5a704c58…49cbc32`）。为了能一直覆盖升级，正式包也用它签名。
- 副本和签名配置在那台 Mac 的 `~/.config/errand/`（不进 git）：`errand-android.keystore` 和 `android-signing.properties`
  （格式同上面的 `keystore.properties`）。**请另外备份 `errand-android.keystore`**：丢了以后就没法发能覆盖安装的新版。
- `android/app/build.gradle` 找签名配置的顺序：`android/keystore.properties` → 环境变量 `ERRAND_ANDROID_SIGNING` 指的文件 → `~/.config/errand/android-signing.properties`。
- `build-apk.sh` 打完会核对证书是不是 `signing-cert.sha256` 里那张，不是就报错，防止用错密钥发出装不上的包。
- 换别的电脑发版：把这两个文件拷过去（路径写对），装好 JDK 和 Android SDK。

## 发布新版（App 内更新）

1. 改了 `android-app` 里会打进安装包的东西（除了 `*.md`、`build-apk.sh`、`signing-cert.sha256` 之外的受 git 管理的文件）时，
   把 `android/app/build.gradle` 里的 `versionCode` 加 1，和改动一起提交、合进 main、推送。
2. 照常 `deploy/deploy.sh`。它比较“会打进安装包的文件”的指纹（`build-apk.sh --fingerprint`）和服务器上那个安装包打包时的指纹：
   - 一样：不打包，服务器上的安装包不动；
   - 不一样但 `versionCode` 没加：**不部署**，告诉你改成几；
   - 不一样且加了：在本机运行 `android-app/build-apk.sh` 打正式包（release、固定签名、核对证书和版本号），部署成功后放到服务器的 `/opt/remote-claude/android/`
     （`android.json` + `errand-android-<versionCode>.apk`，留最近 3 个）；
   - 这台电脑打不了包（没有 Android SDK / 签名配置，比如 Windows）：**不部署**，说明原因。这次只想部署服务器就加 `--skip-apk`（手机上不会提示更新，下次在那台 Mac 上部署时补上）。
3. 手机上的新版 App 打开（或回到前台）时会看到“有新版本 · 更新”，点了下载、校验，第一次会先跳到“安装未知应用”设置让你允许 Errand，返回后自动弹出系统安装框，点“更新”。
   覆盖安装，登录和推送设置都保留。

只打包不部署：`android-app/build-apk.sh <输出目录>`（输出 `errand-android-<versionCode>.apk` 和 `android.json`）。

服务器接口（`relay/src/appupdate.ts`）：`GET /api/app/android`（要登录：版本、大小、SHA-256）、`POST /api/app/android/ticket`（要登录：换一个 30 分钟有效的下载地址）、
`GET /dl/android/<凭证>/<文件名>`（不要登录头，App 原生下载和浏览器直接点都能用；凭证只能下载安装包）。

网页（`relay/public/native.js`）：
- 新版 App（`ErrandAndroid.features` 含 `update`）：服务器版本比本机 `versionCode` 新时屏幕下方出“有新版本 · 更新 / 稍后”（“稍后”后这个版本不再出条），设置页“安卓 App”里也能更新；
- 旧版 App（1.0，没有 `installUpdate`）：也出“App 有新版本：1.0 → 新版本”条，按钮是“用浏览器下载”；设置页有同样的按钮和“复制下载地址”。
  App 自己装不了，链接故意写成 `http://<域名>:8443/apk`：Capacitor 把协议和 `server.url` 不同的链接交给系统浏览器打开，
  服务器的 Caddy 再把 8443 上的明文 HTTP 308 跳到 `https://`（`deploy/Caddyfile` 的 `http_redirect`），浏览器就下载了。装好新版以后走上面的 App 内更新；
- 普通浏览器：设置页“安卓 App”里有“下载安卓安装包”（第一次安装、或者在电脑上下载后发到手机）。

固定下载地址 **`https://awen.example.com:8443/apk`**：不用登录，永远是服务器上最新的安装包（`relay/src/appupdate.ts`），
可以直接发到聊天里、在手机浏览器里打开。在 App 的 WebView 里点开它，给一个说明页，按钮同样交给系统浏览器下载。

## 安装到手机

**方法一：adb（数据线或无线调试）**

```bash
# 手机上：设置 → 开发者选项 → 打开“USB 调试”（或“无线调试”后先 adb pair / adb connect）
~/Library/Android/sdk/platform-tools/adb devices
~/Library/Android/sdk/platform-tools/adb install -r android-app/android/app/build/outputs/apk/debug/app-debug.apk
```

`-r` 表示覆盖安装，保留登录状态。

**方法二：把 APK 发到手机上**

用微信 / QQ / 网盘 / AirDrop 类工具把 `.apk` 发到手机，在手机上点开安装。第一次会提示“禁止安装未知来源应用”，
按提示允许“文件管理”（或你用来打开 APK 的那个应用）安装未知应用即可。微信可能会把 `.apk` 改名或拦截，可以先压成 zip 再发。

注意：正式版用的是和第一版调试包同一把密钥（见“固定签名”），所以能直接覆盖安装 12 月 4 日装的那个调试包；
别的电脑打的调试版用的是那台电脑自己的调试密钥，和这里的不一样，不能互相覆盖（要先卸载，会丢失登录状态）。

## 换服务器地址

1. 改 `android-app/capacitor.config.json` 里的 `server.url`（必须是 `https://`，不要以 `/` 结尾）。
2. `npx cap sync android`，再按上面重新打包、安装。

换了域名或端口，在 WebView 看来就是另一个网站，localStorage 不通用，需要重新登录。
App 内哪些地址算“自己的网页”也是按这个域名判断的：别的域名一律用系统浏览器打开。

## 分享桥约定（网页这边要做的事）

> 网页侧已接入：`relay/public/native.js`（收到分享后，会话页开着就加到这个会话的输入框，否则打开新会话页；只收图片和视频）。下面是约定本身。

### App 做了什么

用户在别的应用里“分享 → Errand”后，App 会：

1. 把分享的文件拷到 App 自己的缓存目录（只保留最近一次分享，下一次分享时上一次的文件就删掉了）；
2. 等网页加载完（App 没在运行时会先启动、加载网页），执行一次：

   ```js
   window.__errandShare = detail;
   window.dispatchEvent(new CustomEvent('errand-share', { detail }));
   ```

`detail` 的格式：

```jsonc
{
  "id": "1733300000000",          // 每次分享唯一，可以用来去重
  "text": "https://example.com/a", // EXTRA_TEXT，浏览器分享网页时一般是链接；没有就是 ""
  "subject": "网页标题",            // EXTRA_SUBJECT，没有就是 ""
  "files": [
    {
      "name": "Screen_Recording_20261204.mp4", // 原文件名（可能是中文）
      "mime": "video/mp4",
      "size": 12345678,                          // 字节
      "url": "https://awen.example.com:8443/_capacitor_file_/data/user/0/app.errand/cache/errand-share/1733300000000/0.mp4"
    }
  ]
}
```

- `files[].url` 和网页**同源**，由 App 在本机直接返回文件内容，**不会发到服务器**；网页用 `fetch(url)` 读成 Blob 就行。
- 这个地址只能用 `fetch` / `<img>` / `<video>` 这类子资源方式读取，不能当成页面打开（App 会拒绝）。
- 只分享文字时 `files` 是 `[]`；只分享文件时 `text` 一般是 `""`。
- 安全：App 只接受别的应用的 `content://` 地址，`file://` 和指向本 App 自己 ContentProvider 的地址一律丢弃（防止恶意应用把本 App 的私有文件当成图片“分享”进来）；网页也只读同源、路径以 `/_capacitor_file_/` 开头且在 `errand-share/` 缓存目录里的地址。
- `SEND_MULTIPLE` 为了兼容图片视频混选也接了 `*/*`，所以 `files` 里可能出现 PDF 等其他类型，网页按自己能处理的类型过滤。
- 文件可能很大（录屏几百 MB），`fetch().blob()` 会占内存，可以按 `size` 提示或限制。

### 网页要加的代码（示意）

```js
// 收到 App 转来的分享：把文件当作用户在 <input type=file> 里选中的，文字填进输入框
let lastShareId = null;
async function takeShare(d) {
  if (!d || d.id === lastShareId) return;
  lastShareId = d.id;
  window.__errandShare = null; // 标记已处理，避免下次初始化时又来一遍
  const files = [];
  for (const f of d.files || []) {
    if (!/^(image|video)\//.test(f.mime)) continue;
    const blob = await (await fetch(f.url)).blob();
    files.push(new File([blob], f.name, { type: f.mime || blob.type }));
  }
  const text = [d.subject, d.text].filter(Boolean).join('\n');
  // TODO(网页)：比如弹出“发到哪个会话 / 新建会话”的选择，
  // 然后走现有的附件上传流程（和 #file-in 选中文件后一样），把 text 填进输入框
}
window.addEventListener('errand-share', (e) => takeShare(e.detail));
takeShare(window.__errandShare); // 事件可能在脚本注册监听之前就发了，启动时补一次
```

要点：

- **既要监听事件，也要在启动时检查 `window.__errandShare`**：冷启动时 App 在页面 `load` 之后才发事件，一般已经注册好了监听，但补一次更稳。
- 网页没登录时（没有 token）可以先把 `d` 存在内存里，登录完再处理。
- 在普通浏览器里这段代码什么都不会发生，不需要区分环境。

## 推送（App 原生，不用 ntfy / FCM）

国内手机用不了 FCM，所以 App 自己维护一条到 relay 的长连接：

```
网页（已登录）──registerPush()──▶ App 原生：返回 deviceId 等信息
网页 ──POST（relay 新接口，网页侧自己定）──▶ relay：用登录态 + deviceId 换一个“设备推送令牌”
网页 ──setPushToken(token)──▶ App 原生：加密保存，启动前台服务
前台服务 ══ wss://<host>/push-ws ══ relay：relay 推 {t:"push"}，App 弹通知并回 {t:"ack"}
```

### 1. 网页可用的 `window.ErrandAndroid`

只在 App 里、且只在 `server.url` 这个源的主框架里存在（别的网站和 iframe 拿不到）。页面脚本运行前就已注入；
老 WebView 不支持“文档开始脚本”时会在页面加载完才补上，并触发一次 `window` 事件 `errand-android-ready`。
所有方法都返回 Promise。

| 成员 | 说明 |
| --- | --- |
| `isApp` | `true` |
| `platform` | `"android"` |
| `version` | App 版本号（`versionName`） |
| `registerPush()` | Android 13+ 先弹系统通知权限框（已允许/已拒绝就不弹），然后返回 `{deviceId, platform:"android", manufacturer, brand, model, sdkInt, osVersion, appVersion, notificationsAllowed}`。`deviceId` 是本次安装的固定随机 UUID（卸载或清数据后会变）。**第一次**调用成功后会自动打开一次“推送设置引导” |
| `setPushToken(token)` | 保存 relay 发的设备推送令牌（字符串，≤ 4096 字符；用 Android Keystore 的 AES-GCM 密钥加密后存本地），并启动/重启推送服务。会清掉“令牌被拒绝”的标记 |
| `clearPushToken()` | 删掉令牌，停止推送服务（退出登录、关闭推送时调用） |
| `getPushStatus()` | `{notificationsAllowed, batteryUnrestricted, serviceRunning, connected, hasToken, authFailed}` |
| `openPushGuide()` | 打开推送设置引导页 |
| `versionCode` | App 的 versionCode（1.1 起有） |
| `features` | 原生能力列表，`['update']`（1.1 起有；旧版没有这个字段）；能清通知的版本还有 `'notifications'`；能用麦克风的版本（versionCode 11 起）还有 `'mic'` |
| `installUpdate({url, sha256, size, versionCode})` | 下载安装包（`url` 必须和 server.url 同源，可以是 `/` 开头的相对地址），核对 SHA-256、包名、版本比现在新、签名和现在的一样，然后调起系统安装框。返回 `{state}`：`installing`（安装框已弹出）、`need-permission`（已打开“安装未知应用”设置，用户允许后回到 App 会自动弹安装框）、`downloading`（已经在下载）；失败时 reject，带中文原因 |
| `getUpdateStatus()` | `{state, received, total, versionCode, installAllowed, error?}`，下载进度用 |
| `getNotificationTags()` | `{tags}`：通知栏里 Errand 消息推送的 tag（`t:<事项>` / `s:<工人>` / `sup-confirm:<id>`）。`features` 里有 `notifications` 的版本才有 |
| `cancelNotifications(tags)` | 按 tag 清掉通知栏里的消息推送（不碰常驻通知）。`native.js` 用它清掉正在看的事项 / 工人、已经不等你的事的推送 |
| `saveFile({url, name} \| {data, name})` | 保存图片 / 文件：`url` 是 http(s) 地址（原生下载，带 WebView 的 cookie 和 UA），`data` 是 `data:` 地址（`blob:` 要网页先读成 `data:`）。图片存 `Pictures/Errand`、视频 `Movies/Errand`、其它 `Download/Errand`（Android 10+ 走 MediaStore；9 及以下会申请存储权限），完成后原生弹提示。返回 `{name, mime, folder}`，失败 reject 带中文原因。`features` 里有 `saveFile` 的版本才有（图片查看器的“保存”按钮用它）。另外原生还接了：长按网页里的图片弹“保存图片”（图片包在链接里且是同一地址只差参数时存链接指向的原图），以及 WebView 的下载（DownloadListener） |

网页接入示意：

```js
async function enableAppPush() {
  const A = window.ErrandAndroid;
  if (!A?.isApp) return false;                 // 不在 App 里：走原来的逻辑
  const dev = await A.registerPush();          // 可能弹通知权限框
  // relay 新接口（名字随意）：用当前登录态为这个 deviceId 签发推送令牌
  const { token } = await api('POST', '/api/push/devices', {
    deviceId: dev.deviceId, platform: dev.platform, model: `${dev.brand} ${dev.model}`, appVersion: dev.appVersion,
  });
  await A.setPushToken(token);
  return true;
}
// 退出登录 / 关掉推送：await window.ErrandAndroid?.clearPushToken()
// 设置页里可以显示状态：const s = await ErrandAndroid.getPushStatus(); s.authFailed 时提示“重新开启推送”
```

### 2. relay 要实现的 WebSocket 协议（`/push-ws`）

**连接**

- 地址：`wss://<server.url 的 host:port>/push-ws`（**不带**查询参数）
- 请求头 `Authorization: Bearer <令牌>`、`User-Agent: ErrandAndroid/<版本>`。令牌只放在请求头里：放在查询参数里会出现在反代的访问日志里。
  relay 默认不认 `?token=`（设环境变量 `PUSH_WS_QUERY_TOKEN=1` 才兼容，只给调试用）。
- 令牌缺失 / 无效：relay 在握手时直接回 HTTP **401**；账号已停用：HTTP **403**；连上之后设备被吊销 / 账号被停用：关闭码 **4403**（关闭码 **4401** 也表示令牌无效）。
- relay 对每个 IP 每分钟最多接受 30 次握手（`PUSH_WS_RATE`），超过回 HTTP 429，App 按普通断线退避重连。
- 401 / 403 / 4401 / 4403：App 收到后**不再重连**，`getPushStatus().authFailed = true`，直到网页再次 `setPushToken`。
  - versionCode 10 起：被拒的如果是**旧令牌**（网页刚重新开启推送、服务器用 4403 踢旧连接），不算失效，直接拿新令牌重连；新令牌也被拒才停，并弹一条“Awen 推送断开了”的通知（点开 App 后网页 `native.js` 会自动重新登记，你亲手关掉 / 移除的设备除外）。
  - `setPushToken` 换了令牌时服务马上拿新令牌重连，不等旧连接被踢。
- 其他任何断开（网络、服务端重启、关闭码 1000/1001/1006 等）App 都会重连：1 秒起指数退避（×2，加 0–30% 抖动），最长 5 分钟；连上后退避归零；网络切换/恢复时立刻重连。

**帧格式**（全是 UTF-8 文本帧，内容为 JSON 对象，用 `t` 区分类型；不认识的 `t` 双方都应忽略，方便以后扩展）

| 方向 | 帧 | 说明 |
| --- | --- | --- |
| App → relay | `{"t":"hello","deviceId":"…","platform":"android","appVersion":"1.0"}` | 连上后立刻发一次，仅供记录 |
| relay → App | `{"t":"push","id":"…","title":"…","body":"…","url":"…"}` | 一条消息。`id` 必填且全局唯一（字符串）；`title` 缺省为 "Errand"；`body` 可空；`url` 可空，点通知打开的地址，必须和 server.url **同源**，可以写绝对地址或以 `/` 开头的相对地址（如 `/#/s/<会话>`），不同源的会被忽略（只打开 App） |
| relay → App | push 帧的可选字段：`tag`（同一件事替换旧的、按它撤回）、`level`（`ask` 等你处理 / `info` 普通消息；不带按 ask 显示）、`lines`（汇总那条展开后列的几行）、`count`（条数，角标） | App 在 hello 的 `features` 里声明 `level` 才有意义；旧版 App 忽略 |
| App → relay | `{"t":"test"}` | 设置页“发一条测试通知”：relay 只给这台设备发一条 `level:"ask"`、`tag:"test"` 的推送（10 秒内一次） |
| App → relay | `{"t":"ack","id":"…"}` | 已弹出（或之前已弹过）这条消息。relay 收到 ack 前应保留消息，重连后重发；App 会按 `id` 去重（记最近 200 条），重发不会重复弹 |
| relay → App | `{"t":"ping","ts":1733300000000}` | 应用层心跳，建议每 **25 秒**一次。`ts` 可选 |
| App → relay | `{"t":"pong","ts":1733300000000}` | 回应 ping，原样带回 `ts` |

另外：App 每 30 秒发一次 WebSocket 协议层 ping（控制帧），服务端的 WebSocket 库一般会自动回 pong；30 秒内收不到 pong，或 **75 秒**内收不到任何帧，App 就判定连接已死并重连。所以 relay 必须定时发 `ping` 帧（25 秒），否则空闲时 App 会每 75 秒重连一次。

**建议的 relay 行为**：每个设备一个令牌（可吊销），一个令牌同一时间只保留最新的一条连接；消息队列按设备保存未 ack 的消息（比如最多 100 条 / 7 天），连接建立后按顺序补发。

### 3. App 端的实现

- 前台服务 `PushService`，类型 `specialUse`（targetSdk 35+ 上 `dataSync` 每天最多运行 6 小时，且不能开机启动，所以不用它）。
- 常驻通知“Awen 正在保持连接”（通知渠道“后台连接”，最低重要性、无声、锁屏不显示）。不想看到它：长按通知 → 关闭“后台连接”这个渠道即可，服务照常运行。
- 消息分两档（2026-12-19，versionCode 8 起；旧的 `errand_messages` 渠道删掉）：
  - `level:"ask"` → “等你处理”渠道 `errand_ask`（高重要性、响铃振动、锁屏显示内容），带“打开 / 稍后提醒”按钮。“稍后提醒”先收起、约 30 分钟后（不精确闹钟）再弹一次；期间服务器发 `clear` 或同一个 tag 来了新推送就不再弹（`SnoozeReceiver`）。
  - `level:"info"` → “Awen 消息”渠道 `errand_info`（低重要性、不响，只进通知栏）；有 `lines` 时用 InboxStyle 列出，`count` 设成 `setNumber`（角标）。
  - 点开后打开 App 并跳到 `url`。
- 开机（`BOOT_COMPLETED`）、App 更新（`MY_PACKAGE_REPLACED`）后自动启动；App 每次回到前台时，若服务没在跑也会拉起。
- 从最近任务划掉 App 时，会尝试用闹钟 3 秒后重启服务（是否被允许取决于系统；小米需要开“自启动”并锁定后台）。

### 4. 消息提醒设置（体检清单，小米 / HyperOS 必看）

`ErrandAndroid.openPushGuide()` 打开，第一次 `registerPush()` 成功后、以及开着推送的老用户升级到 versionCode 8 后各自动出现一次。
一页清单：能查的显示红 / 绿，查不到的标黄（点过“去看看”后显示“看过了”），每项按钮直接跳到设置页，回来自动刷新；底部“发一条测试通知”、上次收到推送时间和连接状态。
“等你处理”横幅 + 锁屏：查渠道重要性（≥ HIGH）和锁屏可见性（不是 SECRET），按钮跳 `ACTION_CHANNEL_NOTIFICATION_SETTINGS`（落到 `errand_ask` 这一类）；小米的“悬浮通知”开关不一定反映在渠道重要性上，所以小米上始终先标黄让你看一眼。
`getPushStatus()` 多了 `askAlert`（这一类能不能弹横幅、上锁屏），网页设置页据此提示。下面是跳转目标：

| 步骤 | 按钮跳到 | 能否自动检测 |
| --- | --- | --- |
| 1. 允许通知 | Android 13+ 先弹系统权限框；之后是本 App 的通知设置页 | 能（含“Errand 消息”渠道是否被关） |
| 2. 允许自启动 | 小米：`com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity`；华为/荣耀、OPPO/一加、vivo 的自启动页；都打不开就到“应用详情” | 不能（系统不提供接口） |
| 3. 省电策略：无限制 | 系统“忽略电池优化”对话框（`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）；小米另有按钮打开 `com.miui.powerkeeper/.ui.HiddenAppsConfigActivity`（省电策略 → 无限制）；兜底是电池优化列表 / 应用详情 | 能（`isIgnoringBatteryOptimizations`；小米“省电策略”本身查不到） |
| 4. 在多任务里锁定 | 文字说明：最近任务里长按（或下拉）Errand 卡片点小锁 | 不能 |

## 已知问题 / 后续

- **relay / 网页已接入**：`relay/src/devicepush.ts` 实现了 `/push-ws`、`POST /api/push/devices`（签发令牌，只存哈希）、`GET /api/push/devices`、
  `POST /api/push/devices/revoke`（令牌只认 Authorization 头，握手前校验并按 IP 限流）、按设备的未确认队列（100 条 / 7 天）和 ack；改密码、停用账号时吊销该账号的全部设备。
  网页 `relay/public/native.js`：设置页“开启 App 推送”、推送状态和设备列表，App 里隐藏网页推送按钮，退出登录时吊销本机设备并 `clearPushToken()`。
- **从通知直接进某个会话**：WebView 的返回键不会触发网页的 `CloseWatcher`，而且 WebView 后退会跳过网页没经点击就加的历史记录，
  所以返回键改为先调网页的 `window.errandHandleBack()`（见上面“返回键”）；网页在 App 里也用“在下面垫一个上一级页面”的办法兜底（旧版 APK）。
- **SDK 版本**：compileSdk/targetSdk 是 36（见上面“版本”）。
- **上架应用商店**：`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`、`specialUse` 前台服务都需要在商店审核时说明理由；自己装 APK 不受影响。
- **没有真机 / 模拟器验证**：本机没有安装模拟器镜像，只验证了能编译出 APK。需要在手机上实际验证的见下一节。

## 真机验证清单

1. 冷启动：启动画面、状态栏颜色、深色模式；返回键后退 / 退到后台；键盘弹出时输入框上移；外链跳浏览器。
2. 选文件：相册多选、拍照、录像都能附到消息里。
3. 分享：从相册（单张、多张、图片+视频混选）、录屏、浏览器分享到 Errand，网页接入后能收到 `errand-share`。
4. `window.ErrandAndroid`：调试版 App 可以在电脑 Chrome 的 `chrome://inspect` 里调试网页（正式版关闭），或用 `adb logcat -s ErrandBridge`，确认 `ErrandAndroid.isApp === true`，`registerPush()` 弹权限框并返回 deviceId，首次后自动出现引导页。
5. 引导页（小米 HyperOS）：四个按钮分别能跳到 通知设置 / 自启动管理 / 电池优化对话框 + 省电策略 页面；状态在返回后刷新。
6. 推送（需 relay 实现后）：`setPushToken` 后常驻通知出现；relay 推消息能横幅弹出，点开跳到对应会话；`adb logcat -s ErrandPush` 看重连；
   切换 Wi-Fi/流量、飞行模式开关后能自动重连；锁屏 30 分钟以上仍能收到；重启手机后（未打开 App）能收到；从最近任务划掉后能收到；
   relay 握手回 401（吊销设备后重连）或用 4403 关闭后 App 不再重连且 `getPushStatus().authFailed === true`。
