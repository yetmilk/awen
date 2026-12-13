# 改名 Errand / 阿稳 → Awen

改名用 `scripts/rename-to-awen.mjs` 做（可重复运行；合并 main 后跑 `node scripts/rename-to-awen.mjs --check` 看还有没有漏的旧名）。

## 已改

- **产品名和文案**：界面、通知、托盘、窗口标题、AI 提示词、文档里的“阿稳”“Errand”→“Awen”（中文旁边加空格）。
- **只在一个部署单元内部用的代码标识符**，例如：
  - 网页前端：`ErrandArtifact`、`ErrandBoard`、`ErrandLeadFeed`、`errandQuick`、`errandImageViewer`、`errandPanel*`、`__errandBridge` / `__errandGuard`（交互稿注入脚本）。
  - 接活程序：`errandHome`、`isErrandRepo`、`errandDenyReason`、`errandServerStatus`。
  - 桌面 App：`isErrandScript`。
  - 完整映射见脚本里的 `IDS`。
- **发布文件名**：
  - 桌面安装包：`Errand-*` → `Awen-*`（`Awen-<版本>-arm64.dmg`、`Awen-<版本>-arm64-mac.zip`、`Awen-Setup-<版本>-x64.exe`）。
  - 接活程序更新包：`errand-agent-*.tgz` → `awen-agent-*.tgz`。
  - 安卓下载时的文件名：`Awen-<版本>.apk`。
  - App 和接活程序都按 `latest.json` 里写的文件名下载，所以已装的老版本照样能更新。`deploy/deploy-remote.sh` 新旧两种文件名都认，也都会清理。
- **npm 包里的描述**：`author`、`copyright`、Mac `CFBundleDisplayName`（Finder / Dock 里显示的名字）。

## 保留的 errand 标识符（改了会弄坏线上部署、已装的 App 或老数据）

| 类别 | 保留的名字 | 为什么不能直接改 | 以后要改的话怎么做 |
|---|---|---|---|
| 安卓 App（整个 `android-app/` 没动） | `applicationId "app.errand"`、Java 包 `app.errand`、`app.errand.OPEN_URL`；JS 桥 `window.ErrandAndroid`、`errandBridge`、`__errandShare`、`errandHandleBack`、`errandOpenUrl`；UA 后缀 `ErrandAndroid/`；事件 `errand-android-ready`；通知渠道 `errand_*`、图标 `ic_stat_errand`；签名文件 `errand-release.jks`；安装包 `errand-android-<versionCode>.apk`；App 名字 strings.xml 里的“阿稳” | applicationId 一改就是新 App：不能覆盖安装，老用户要卸载重装、重新登录。JS 桥 / UA 是已装 App 和网页之间的约定，网页这边必须继续认旧名。App 名和通知渠道要重打安装包（versionCode +1） | applicationId **建议永远不改**（用户看不到）。App 显示名、通知渠道名下次发安卓版时一起改（versionCode +1）；JS 桥可以新旧名都注入，网页两个都认，等老版本没人用了再删旧名 |
| 桌面 App 身份 | `appId "io.errand.desktop"`、`productName "Errand"`、`app.setName('Errand')`、`Errand.app` / `Errand.exe`、Windows 安装目录 `Programs\Errand`、快捷方式名 `shortcutName`、数据目录 `Application Support/Errand` / `%APPDATA%\Errand`、Mac 开机启动 `com.errand.agent`、旧快捷方式 `Errand Agent.lnk`（迁移用） | productName / setName 决定数据目录：一改，已装用户的登录、配对、设置全“丢了”。Mac 自动更新按 `Errand.app` 这个名字整个替换，改了更新链会断。appId 改了，通知权限、开机启动要重新设置 | 要改 productName：先在 main.js 里固定 `app.setPath('userData', <旧目录>)`，把更新脚本改成“替换旧 .app 再改名”，再发一版过渡版本，之后才改名 |
| 环境变量 | `ERRAND_*` 共 68 个（`ERRAND_HOME`、`ERRAND_SECRETS_DIR`、`ERRAND_URL`、`ERRAND_MANAGED` 等） | 写在已部署的服务器、各电脑的启动脚本 / 计划任务 / launchd、桌面 App 启动接活程序的参数里 | 加一个启动时的兼容层：`AWEN_X` 没设就读 `ERRAND_X`，代码改成只读 `AWEN_*`；部署脚本和启动脚本两种都设一段时间 |
| 本机数据目录 | `~/.errand`（数据、日志、密钥、工作树 `~/.errand/wt`）、`~/.config/errand` | 各电脑上已有的数据、工作树、配置都在这里 | 启动时检测：`~/.awen` 不存在、`~/.errand` 存在 → 整个改名（或继续用旧目录）；工作树路径会写进 git worktree 元数据，搬家要跑 `git worktree repair` |
| 服务器 | 目录 `/opt/remote-claude`、服务名 `remote-claude`、用户 `remote-claude`、域名 / IP、`relay/data` 数据文件 | 改了要停服务、搬数据、改 Caddy / systemd，部署脚本里的路径全要改 | 开源后这些本来就要抽成示例配置（见 deploy/example）；真要改名单独做一次有回滚的迁移 |
| AI 工具名 | MCP 服务名 `errand`、`errand_image`（工具 `mcp__errand__report_status` 等）、`report_errand_issue` | 正在跑的工人 / 负责 AI 会话、系统提示词、权限白名单里都写着这些名字；接活程序和服务器版本不同步时会调不到工具 | 服务器和接活程序都同时认新旧两个名字一段时间，再统一切换 |
| 浏览器本地存储 | `localStorage` 键 `errand-state`、`errand-settings`、`errand-ver`、`errand-share`、`errand-pair-code`、`errand-logout`、`errand-sup-msg`、`errand-ad-ann-used` | 改了用户的登录状态、设置、草稿都会丢 | 启动时读旧键写新键，然后删旧键 |
| 交互稿约定 | `<meta name="errand-viewport">`、`// errand-viewport: desktop`、`export const errandViewport`、`postMessage` 里的 `__errand` | 已经交付的交互稿和工人的提示词里都写着 | 新旧两个名字都认，提示词改成新名字 |
| git 约定 | 工人分支前缀 `errand/…`、提交作者 `errand <errand@localhost>`、自己仓库的判断（`isAwenRepo` 里按仓库内容判断） | 清理工作树、判断哪些分支是工人开的，都按这个前缀找 | 新旧前缀都认，再切换 |
| 仓库地址 | `yetmilk/awen` | 现在的 origin 和自更新地址 | 公开仓库建好后统一改 |
| 产品名在系统里的真实名字 | 进程名 `Errand`（`pgrep` / `Get-Process`） | 和 productName 一起 | 同上 |

## 合并 main 时

别的分支还在用旧名字写新代码。合并后跑 `node scripts/rename-to-awen.mjs`（只改还没改的），再跑测试。
