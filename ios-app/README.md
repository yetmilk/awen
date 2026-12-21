# Awen iPhone App（外壳）

[Capacitor](https://capacitorjs.com/) iOS 工程：App 里是一个全屏 WKWebView，打开线上的 Awen 网页 `https://awen.example.com:8443`
（和安卓 App 同一份网页，见 `android-app/README.md`）。网页更新后 App 下次打开就是新版；只有改了这个目录里的原生部分才要发新版（走 TestFlight）。

- Bundle ID：`app.errand.awen`，分享扩展 `app.errand.awen.share`，App Group `group.app.errand.awen`，桌面名字“Awen”
- 最低 iOS 16，只支持 iPhone
- Capacitor 9（core / ios / cli），`@capacitor/splash-screen` 9.0.2，Swift Package Manager（没有 CocoaPods）

## 原生层做了什么（和安卓对照）

| 功能 | iPhone 的做法 | 和安卓的差别 |
| --- | --- | --- |
| 全屏网页、安全区 | WKWebView 画满全屏（`contentInset: never`），网页自己用 `env(safe-area-inset-*)` 留刘海和底部横条 | 一样 |
| 返回 | 左边缘往右滑：先问网页 `window.errandHandleBack()`（和安卓返回键同一个约定：关弹窗、关看图、回上一级），网页没处理才 `history.back()` | iPhone 没有返回键；不退到后台（iOS 没有这个习惯） |
| 键盘 | 系统默认（和 Safari 一样，输入框自动滚到键盘上面） | 安卓是 adjustResize |
| 外部链接 | 别的域名交给 Safari（Capacitor 自带） | 一样 |
| 选文件 / 拍照 / 录像 | 网页的 `<input type=file>` 直接弹系统菜单：照片图库、拍照或录像、选取文件（Info.plist 里写了相机、麦克风、相册的用途说明） | 一样 |
| 存图 | `ErrandIOS.saveFile`：图片、视频存进相册（只要“仅添加照片”权限）；其它文件弹分享面板（“存储到文件”） | 安卓存到 Pictures/Awen 等文件夹 |
| 震动 | 网页里的 `navigator.vibrate` 换成系统触感反馈（WKWebView 本来没有 vibrate） | 安卓是真震动 |
| 从别的 App 分享 | 分享扩展（ShareExtension）：相册、录屏、Safari、文件 App“分享 → Awen”，文件拷进 App Group，唤起 App，网页收到 `errand-share` 事件 | 文件不走 `/_capacitor_file_/` 地址，网页用 `readShareFile` 按块读（见下面） |
| 推送 | 苹果 APNs（relay `apns.ts` 直接发给苹果）。App 被杀、锁屏都能收到，不用常驻、不用设置引导 | 安卓是自建 WebSocket 长连接 + 前台服务 |
| 切后台 / 锁屏 | `window.__errandAppState` + `errand-app-state` 事件（background / locked / foreground），网页 `taskhere.js` 报给 relay | 一样；iOS 进后台几秒后网页就暂停了 |
| App 更新 | TestFlight（苹果不允许 App 自己下载安装新版） | 安卓是 App 内下载安装 |
| 连不上服务器 | `www/offline.html` | 一样 |
| 识别是不是在 App 里 | `window.ErrandIOS?.isApp`；User-Agent 末尾带 `ErrandIOS/0.1` | 安卓是 `ErrandAndroid` |

## 网页可用的 `window.ErrandIOS`

页面脚本运行前注入（`AwenViewController.shimSource`），只在 server.url 这个源的主框架里有。方法名和安卓 `ErrandAndroid` 尽量一致，`relay/public/native.js` 两边共用一套逻辑。
所有方法返回 Promise，底层是 Capacitor 插件 `AwenNative`（`AwenNativePlugin.swift`）。

| 成员 | 说明 |
| --- | --- |
| `isApp` / `platform` / `version` / `versionCode` | `true` / `"ios"` / 版本号 / 构建号 |
| `features` | `['notifications','saveFile','share','haptic','appState','apns']` |
| `registerPush()` | 弹系统通知权限框，注册 APNs，返回 `{deviceId, platform:"ios", brand, model, osVersion, appVersion, notificationsAllowed, apnsToken, apnsEnv}`。`apnsEnv`：Xcode 直接装的开发版是 `sandbox`，TestFlight / App Store 是 `production`。20 秒拿不到令牌就 reject（模拟器、没有推送能力的签名拿不到） |
| `setPushToken(token)` / `clearPushToken()` | 记一下“已登记到 relay”（iOS 不用这个令牌连服务器，推送全走 APNs） |
| `getPushStatus()` | `{notificationsAllowed, connected, hasToken, authFailed:false, batteryUnrestricted:true, serviceRunning:true, apnsEnv}` |
| `openPushGuide()` | 打开系统设置里 Awen 的通知页 |
| `getNotificationTags()` / `cancelNotifications(tags)` | 通知中心里 Awen 推送的 tag（推送负载里的 `tag`），按 tag 清掉 |
| `saveFile({url, name} \| {data, name})` | 见上表“存图”，返回 `{name, mime, folder}`（`folder` 是 `相册` 或 `分享面板`） |
| `haptic(style)` | `light` / `medium` / `heavy` / `success` / `error` |
| `readShareFile({id, index, offset, length})` | 读分享来的第 `index` 个文件的一段（最多 4MB），返回 `{data(base64), size, eof}` |
| `finishShare(id)` | 网页处理完分享，删掉 App Group 里的副本 |

分享事件 `errand-share` 的 `detail` 和安卓一样（`id`、`text`、`subject`、`files`），只是 `files[]` 没有 `url`，换成 `{name, mime, size, index, ios: true}`。
冷启动时，点开的通知地址、分享内容在页面 `load` 后由 shim 调 `takePending` 取一次；App 在运行时直接执行脚本交给网页。

## 推送（APNs）

```
网页（已登录）──ErrandIOS.registerPush()──▶ App：通知权限 + APNs 设备令牌
网页 ──POST /api/push/devices {platform:"ios", apnsToken, apnsEnv, …}──▶ relay：登记设备（devicepush.ts）
relay 有事要推 ──HTTP/2 + JWT（.p8 密钥）──▶ api.push.apple.com ──▶ iPhone 通知中心
点通知 ──▶ App 打开负载里的 url（只认同源地址）
```

- relay：`relay/src/apns.ts`（发送、JWT、连接复用）、`devicepush.ts` 里 iOS 设备不排队、直接发给 APNs；`apns-collapse-id` = tag，同一件事新的替换旧的。
- 苹果说令牌作废（410 / BadDeviceToken / Unregistered）就移除设备；开发版令牌发到正式环境（BadDeviceToken）会换 sandbox 重发并记住。
- 服务器没配 APNs 时不发，设置页设备列表写“服务器还没配苹果推送（APNs）密钥”。

### 服务器配置：`ios.json`

放在打包那台 Mac 的 `~/.config/errand/ios.json`（不进 git，`chmod 600`）。`deploy/deploy.sh` 发现它和服务器上的不一样，就一起带上去，
放到服务器的 `/opt/remote-claude/ios/ios.json`（640，只有 relay 能读）；relay 按文件修改时间自己重读，不用重启。

```json
{
  "apns": {
    "keyId": "ABC123DEFG",
    "teamId": "XXXXXXXXXX",
    "topic": "app.errand.awen",
    "key": "-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMG…\n-----END PRIVATE KEY-----"
  },
  "testflightUrl": "https://testflight.apple.com/join/xxxxxxxx"
}
```

- `key` 是 `.p8` 文件的全部内容（换行写成 `\n`）；也可以写 `"keyFile": "AuthKey_ABC123DEFG.p8"`（相对 ios.json 所在目录），但 deploy.sh 只带 ios.json 一个文件，所以服务器上要用 `key`。
- `testflightUrl`：TestFlight 公开链接（可以先不填）。填了以后 `https://<服务器>/ios` 直接跳过去；设置页“版本”里也有入口。
- 也可以用环境变量：`APNS_KEY_ID`、`APNS_TEAM_ID`、`APNS_TOPIC`、`APNS_KEY` / `APNS_KEY_FILE`、`IOS_TESTFLIGHT_URL`（优先于文件）。

## 下载引导

- `https://<服务器>/ios`：不用登录。配了 TestFlight 链接就跳过去，没配给一个“还在准备中”的说明页。
- iPhone 上打开 `/apk`（安卓安装包地址）会跳到 `/ios`。
- 设置 → 版本：App 里显示“这台 iPhone 上是 x（构建号），在 TestFlight 里更新”；iPhone 的 Safari 里给 TestFlight 安装地址，不再给安卓安装包。

## 开发和测试

```bash
cd ios-app
npm ci
npx cap sync ios                       # 改了 capacitor.config.json 或升级 Capacitor 后
open ios/App/App.xcodeproj             # 用 Xcode 打开
```

- 模拟器自测（不用开发者账号）：`ios-app/scripts/sim-test.sh`。编译（模拟器临时签名，带 App Group）、装进模拟器“Awen Test iPhone”、打开线上网页，
  模拟一次分享和一条推送，打印桥接自检（`AWEN_SELFTEST {...}`，只有调试版有），截图到 `out/ios-sim-*.png`。
- 网页这边：`node relay/test/ui-iosapp.mjs relay`（无头 Chrome 模拟 `ErrandIOS` + 本地假 APNs：推送开关、经 APNs 发出、分享分块读、版本页、/ios）。
- relay：`cd relay && npx tsx --test src/apns.test.ts`（JWT、请求头、410 / BadDeviceToken / ExpiredProviderToken、配置读取）。
- 部署带 ios.json：`sh deploy/test-ios.sh`。
- 重新 `npx cap add ios` 之后（一般不需要）：`gem install --user-install xcodeproj && ruby ios-app/scripts/setup-xcodeproj.rb`，把 Awen 的 Swift 文件、分享扩展、权限文件接回工程。

## 打包、上传 TestFlight

```bash
ios-app/build-ipa.sh --check           # 检查这台 Mac 能不能打包、上传，缺什么列出来
ios-app/build-ipa.sh --upload          # Archive（Release、自动签名）+ 上传 App Store Connect
ios-app/build-ipa.sh ios-app/build     # 只打 ipa 不上传
```

- 构建号自动用北京时间 `YYYYMMDDHHMM`；App 显示的版本默认 1.0，改就 `IOS_VERSION=1.1 ios-app/build-ipa.sh --upload`。
- 账号配置 `~/.config/errand/ios-signing.json`（不进 git）：`{"teamId": "…", "asc": {"keyId": "…", "issuerId": "…", "keyFile": "AuthKey_….p8"}}`。
  有 `asc`（App Store Connect API 密钥）就全程命令行，不依赖 Xcode 里登录的 Apple ID；没有就用 Xcode → Settings → Accounts 里登录的付费账号。
- 上传后 App Store Connect 处理 5～30 分钟，出现在 TestFlight。账号本人（内部测试员）马上能装；公开链接（外部测试）第一次要过苹果的 Beta 审核（一般一天内）。

## 需要你做的（账号，只做一次）

2026-12-19 查的：这台 Mac 的 Xcode 登录了 Apple ID，但只是**免费个人团队**（Personal Team，`5B7L55JZ9N`，名字“鑫鑫 孙”），不能用推送、不能上 TestFlight。

1. **开通个人开发者账号**（99 美元/年）：iPhone 上装“Apple Developer”App → 账户 → 立即注册（要实名、双重认证，一般当天或 1～2 天通过）。
   用哪个 Apple ID 都行；不是上面那个的话，在这台 Mac 的 Xcode → Settings → Accounts 里加上。
2. 通过后在 [developer.apple.com](https://developer.apple.com/account) → Membership 看 **Team ID**（10 位字母数字）。
3. **建 APNs 推送密钥**：developer.apple.com → Certificates, IDs & Profiles → Keys → “+”，勾 Apple Push Notifications service (APNs)，
   环境选 Sandbox & Production → 下载 `AuthKey_XXXXXXXXXX.p8`（**只能下载一次**），记下 Key ID。
4. **建 App**：[App Store Connect](https://appstoreconnect.apple.com) → App → “+” 新建 App：平台 iOS，名称“Awen”（以前按中文旧名建过的，在 App 信息里改名），
   语言简体中文，Bundle ID 选 `app.errand.awen`（第一次打包后才会出现在列表里；没有就先在 developer.apple.com → Identifiers 里建一个），SKU 随便填（如 awen-ios）。
5. （推荐）**建 App Store Connect API 密钥**：App Store Connect → 用户和访问 → 集成 → App Store Connect API → “+”，权限选“App 管理”，
   下载 `AuthKey_YYYYYYYYYY.p8`，记下 Key ID 和 Issuer ID。有了它打包上传全自动，不用在 Xcode 里点。
6. 把 `.p8` 文件、Team ID、Key ID、Issuer ID 交给 Awen（放到这台 Mac 的 `~/.config/errand/`），剩下的（签名、Archive、上传 TestFlight、服务器 APNs 配置、部署）都由 Awen 做。
7. 装：iPhone 上装 TestFlight，打开 Awen 发的链接（或 App Store Connect 把你加为内部测试员后 TestFlight 里直接出现），点安装。

## 真机验证清单

1. 冷启动：启动画面、刘海和底部横条不挡内容、深色模式；左边缘右滑返回（关弹窗、从通知进的会话回首页）；外链跳 Safari。
2. 选文件：相册多选、拍照、录像、文件 App 都能附到消息里。
3. 分享：相册（单张、多张、图片 + 视频）、录屏、Safari 网页“分享 → Awen”，App 被唤起，新会话 / 当前会话收到附件和文字。
4. 推送：设置 → 通知 → 打开 App 推送（弹系统权限框）→ “发一条试试”；锁屏、App 被划掉后也能收到；点通知跳到对应事项；
   同一件事的新推送替换旧的；在 App 里看过的事，通知中心里那条被清掉。
5. 存图：看图里点“保存”，相册里出现；视频同样。
6. 设置 → 版本：显示 iPhone App 版本和“在 TestFlight 里更新”。
