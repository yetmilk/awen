# Awen 桌面版（macOS / Windows）

一个 Electron 外壳：窗口里加载的就是 relay 上的网页（默认 `https://awen.example.com:8443/`）。
界面只在 `relay/public` 一处维护，网页更新后桌面端重新加载即可看到，**不需要重装**。
桌面端额外提供：独立窗口和 Dock/任务栏图标、托盘（菜单栏）图标、全局快捷键、角标和系统通知。

## 功能一览

| | macOS | Windows |
|---|---|---|
| 窗口 | 默认 1440×900，最小 1024×700，记住大小和位置；隐藏式标题栏（红绿灯嵌在页面里，底色 #F6F5F1），网页顶栏可拖动窗口 | 系统标准标题栏；菜单栏默认收起，按 Alt 显示 |
| 关闭窗口 | 只是隐藏，应用继续运行（WebSocket 不断）；点 Dock 图标重新打开；⌘Q 退出 | 隐藏到托盘；单击托盘图标重新打开；托盘菜单「退出」或 Ctrl+Q 退出 |
| 托盘菜单 | 打开 Awen / 开机自动启动 / 退出 | 同左（开机启动时只在托盘待命，不弹窗口） |
| 退出 | 先请接活程序收尾：在跑的工人报成被打断（电脑端再连上后自动接着做）、结束工人开的整棵进程树、告诉服务器后断开；12 秒没退完就整棵树强制结束 | 同左 |
| 全局快捷键（显示/隐藏） | ⌥⌘E | Ctrl+Alt+E |
| 角标 | Dock 角标 + 菜单栏图标旁的数字 | 任务栏图标右下角红色数字（1–9、9+），窗口不在前台时任务栏闪烁 |
| 通知 | 系统通知，点击回到窗口并跳转 | Windows 通知（已设置 AppUserModelID），点击回到窗口并跳转 |
| 编辑 | 标准「编辑」菜单：撤销/重做/剪切/拷贝/粘贴/全选；⌘K 等网页自己的快捷键照常可用 | 同左（Ctrl） |
| 缩放 | ⌘+ / ⌘= / ⌘- / ⌘0 | Ctrl 同理 |
| 只开一个 | 再次启动会把已有窗口调到前台 | 同左 |

安全：网页里没有 Node（`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`）；
只能在 relay 同源内跳转，其他链接一律用系统默认浏览器打开；通知、剪贴板、摄像头/麦克风、全屏权限只授予 relay 同源。

## 开发运行

需要 Node.js 20+（本机测试用的是 Node 24）。

```bash
cd desktop-app
npm install          # 装 electron / electron-builder / @resvg/resvg-js（只装在本目录）
npm start            # 启动
npm run dev          # 带调试日志启动（ERRAND_DEBUG=1，加载完成会打印 did-finish-load）
```

调试用环境变量：

- `ERRAND_DEBUG=1`：在终端打印加载、权限请求等日志
- `ERRAND_URL=https://...`：临时换服务器地址
- `ERRAND_SNAPSHOT=/tmp/x.png`（配合 DEBUG）：加载完 3 秒后截一张窗口图
- `ERRAND_QUIT_AFTER=15000`（配合 DEBUG）：15 秒后自动退出，便于脚本化冒烟测试

## 修改服务器地址

优先级：环境变量 `ERRAND_URL` > 用户配置文件 > 内置默认值。

用户配置文件（不存在就自己建）：

- macOS：`~/Library/Application Support/Errand/config.json`
- Windows：`%APPDATA%\Errand\config.json`

```json
{
  "serverUrl": "https://你的域名:8443/",
  "shortcut": "Alt+Command+E"
}
```

`shortcut` 可选，写法见 Electron Accelerator（Windows 默认 `Control+Alt+E`）。改完后从托盘「退出」再重新打开。
要改内置默认值，改 `src/main.js` 里的 `DEFAULT_URL` 后重新打包。
注意：桌面端只允许在这个地址的同源（协议+域名+端口完全一致）内跳转。

## macOS：打包与安装

```bash
cd desktop-app
npm run build        # 生成图标 + 打包 arm64 的 .app 和 .dmg
```

产物：

- `dist/mac-arm64/Errand.app`
- `dist/Errand-0.1.0-arm64.dmg`

安装：打开 dmg，把 Awen 拖进「应用程序」。

**这个包没有用 Apple 开发者证书签名（只有 ad-hoc 签名），也没有公证。** 第一次打开会被 Gatekeeper 拦下：
在「应用程序」里 **右键 Awen → 打开 → 再点「打开」**；只需要一次。
如果提示「已损坏，无法打开」（从网上下载的 dmg 带隔离标记时可能出现），在终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/Errand.app
```

### 以后正式签名与公证（需要 Apple Developer 账号，99 美元/年）

1. 在开发者后台创建 **Developer ID Application** 证书，安装到本机钥匙串。
2. `package.json` 的 `build.mac` 里：删掉 `"identity": "-"`（让 electron-builder 自动找钥匙串里的 Developer ID），把 `"hardenedRuntime"` 改成 `true`，并加上
   `"notarize": true`。
3. 打包时通过环境变量提供公证凭据（不要写进文件）：
   `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`（appleid.apple.com 生成的 App 专用密码）、`APPLE_TEAM_ID`；
   或使用 App Store Connect API Key（`APPLE_API_KEY` / `APPLE_API_KEY_ID` / `APPLE_API_ISSUER`）。
4. `npm run build`，electron-builder 会签名、上传公证并把票据钉进 .app/.dmg。之后用户双击即可打开，不再需要右键。

## Windows：安装

1. 双击 `Awen-Setup-0.1.0-x64.exe`。安装到当前用户目录（不需要管理员权限），可选安装目录，自动创建桌面和开始菜单快捷方式。
2. 安装包没有代码签名证书，第一次运行会出现 **SmartScreen「Windows 已保护你的电脑」**：
   点 **「更多信息」→「仍要运行」**。
3. 关闭窗口后 Awen 留在右下角托盘里；托盘图标可能在「^」折叠区里，可以拖到任务栏常驻。
4. 卸载：「设置 → 应用 → 已安装的应用」里找 Awen。

## Windows：打包

在 Mac 上可以直接交叉打包（不需要 Wine，electron-builder 会自动下载 NSIS 工具，网络不稳时重试一次即可）：

```bash
cd desktop-app
npm run build:win    # 产物 dist/Errand-Setup-0.1.0-x64.exe
```

也可以在 Windows 机器上直接打：

```powershell
# 需要 Node.js 20+（https://nodejs.org 安装 LTS 版）
cd desktop-app
npm ci
npm run build:win
```

产物：`dist\Errand-Setup-0.1.0-x64.exe`（NSIS 安装包），以及免安装目录 `dist\win-unpacked\`。

图标：`npm run icons` 在 Windows 上会跳过 `.icns`（只有 macOS 有 iconutil），`.ico`、托盘图和角标图照常生成；仓库里也已经带了生成好的图标。

以后要签名：买一张代码签名证书（OV/EV），打包前设置环境变量 `CSC_LINK`（.pfx 路径或 base64）和 `CSC_KEY_PASSWORD`，electron-builder 会自动签名；EV 证书签名后 SmartScreen 提示会立刻消失，OV 证书需要积累一段时间信誉。

## 网页如何接入桌面能力（给 relay/public/app.js 用）

桌面端在网页里注入了一个对象（普通浏览器里不存在）：

```js
window.errandDesktop = {
  isDesktopApp: true,
  platform: 'darwin' | 'win32',
  setBadge(n),                // n：数字，0 表示清除
  notify({ title, body, url }),
}
```

网页需要做的事（已在 `relay/public/native.js` 里接好：角标 = 待处理数；会话新进入待处理且窗口没焦点时发通知；桌面端隐藏网页推送按钮）：

1. **角标 = 待处理数量**。最自然的位置是 app.js 里的 `updateBadge()`（目前约第 103 行，里面已经在调 `navigator.setAppBadge`，算的是未读会话数；如果「待处理」的口径不同就换成待处理数）。每次数量变化时调用：

   ```js
   window.errandDesktop?.setBadge(pendingCount);   // 0 时清除角标
   ```

   页面首次加载拿到会话列表后也要调一次，保证启动时角标正确。

2. **会话需要用户处理时发通知，且只在窗口没有焦点时发**（窗口在前台时用户已经看得到，不要打扰）：

   ```js
   if (window.errandDesktop && !document.hasFocus()) {
     window.errandDesktop.notify({
       title: '项目名 · 会话标题',
       body: '需要你确认：……',            // 一句话说明要用户做什么
       url: `${location.origin}/#/s/${sessionId}`, // 点击通知后跳到哪；只接受同源地址，可以写相对地址如 '#/s/123'
     });
   }
   ```

   点击通知：桌面端把窗口调到前台，并 `location.assign(url)`；只有 `#` 后面不同时走网页自己的路由，不会整页刷新。
   非同源 url 会被忽略（只把窗口调到前台）。

3. 用 `window.errandDesktop?.isDesktopApp` 判断是否在桌面端，例如在桌面端隐藏「开启网页推送通知」「安装到主屏幕」之类只对浏览器有意义的入口。

说明：

- **网页推送（Service Worker + Web Push）在 Electron 里不可用**（没有浏览器的推送服务），桌面端的通知必须走上面的 `notify`。
  因为应用关窗后仍在运行、WebSocket 一直连着，网页收到事件时直接调用 `notify` 即可。
- Electron 也实现了 `navigator.setAppBadge`（macOS 上会设置 Dock 角标），但 Windows 上不会显示，也不会更新托盘数字，所以请统一用 `errandDesktop.setBadge`。
- 网页原生的 `new Notification(...)` 在桌面端也能弹，但点击后不会跳转到会话，建议统一用 `errandDesktop.notify`。

## 文件说明

```
desktop-app/
  package.json            依赖和 electron-builder 打包配置
  src/main.js             主进程：窗口、菜单、托盘、快捷键、权限、角标、通知
  src/preload.js          预加载：暴露 window.errandDesktop
  src/offline.html        连不上服务器时显示的页面（每 5 秒自动重试）
  scripts/make-icons.mjs  从 relay/public/icon.svg 生成全部图标
  build/                  打包用图标（icon.icns / icon.ico / icon.png）
  assets/                 运行时图标（托盘、Windows 角标）
```

## 开机自动启动

托盘菜单和“本机”页里的「开机自动启动」是同一个开关（`src/autostart.js`，Electron 登录项，Windows 带 `--hidden`、Mac 隐藏启动）。
默认：不悄悄打开。首次向导最后一步（项目页）有“开机自动启动 Awen”的勾选框（默认勾上，并写明作用和以后在哪改），点“完成”时按用户的选择设；没走完向导就不开。只看网页的电脑不动。
向导“完成”时会重新检查 Claude Code、Git 和 Claude 账号，缺了就列出来（每条带“去安装 / 去登录”），可以“回去补上”，也可以“稍后再说”（写明后果：派给这台电脑的活会失败，直到补好）。

打开开关时会迁移以前 git 方式的开机自启，免得开机起两个接活程序（只认引用了 Awen `start.ps1` 的项）：
- Windows 启动文件夹里的快捷方式（`Errand Agent.lnk` → `start-hidden.vbs`）挪到 `<数据目录>/autostart-backup`，计划任务改成禁用；
- 接活模式：只留 App；Mac 的 `com.errand.*.plist` 卸载并挪到备份目录；
- 只看网页模式（git 方式的接活程序在干活）：Windows 上改由 App 开机时替它启动 `start-hidden.vbs`（`start.ps1` 有互斥锁，不会重复）；Mac 的 launchd 不动（它还负责崩溃后拉起）。
停不掉的（要管理员权限的计划任务）会弹通知让你手动停用。要恢复旧方式：关掉开关，把备份目录里的快捷方式放回启动文件夹。