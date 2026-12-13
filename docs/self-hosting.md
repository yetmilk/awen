# 自己部署 Awen（详细说明）

> 中文；英文概要见 [README.en.md](../README.en.md)。


```
awen/
├── shared/protocol.ts   三端共用的消息协议
├── relay/               中转服务器（部署到海外 VPS），同时提供网页客户端
│   ├── src/             服务端代码
│   └── public/          网页客户端 PWA（手机和电脑共用）
└── agent/               电脑端后台程序（调用 Claude Agent SDK）
```

## 一、本地先跑通（推荐第一步）

需要：Node.js 22+、git，并且本机 Claude Code 已经登录。

```powershell
cd relay; copy .env.example .env; npm install
```

编辑 `relay/.env`，把三个 `change-me` 改掉，然后启动：

```powershell
npm start
```

另开一个终端：

```powershell
cd agent; copy config.example.json config.json; npm install
```

编辑 `agent/config.json`：`relayUrl` 填 `ws://localhost:8787/ws`，`agentToken` 和 `.env` 里的 `RELAY_AGENT_TOKEN` 一致，`projects` 里填你的项目文件夹。然后：

```powershell
npm start
```

浏览器打开 http://localhost:8787 ，用 `RELAY_PASSWORD` 登录。

## 二、部署中转服务器（海外 VPS）

1. 准备一个域名指向 VPS。没有域名可以用 `<IP 用横线连接>.sslip.io`，例如 `1-2-3-4.sslip.io`。
   推送通知和“添加到主屏幕”都必须走 HTTPS。
2. 把 `relay/` 和 `shared/` 两个文件夹传到服务器，保持同级目录结构。
3. 在服务器上：
   ```bash
   cd relay && cp .env.example .env && nano .env   # 改密码和密钥
   npm install
   npm install -g pm2 && pm2 start npm --name errand -- start && pm2 save && pm2 startup
   ```
4. 安装 [Caddy](https://caddyserver.com/docs/install)，`/etc/caddy/Caddyfile`：
   ```
   your-domain.example.com {
       reverse_proxy localhost:8787
   }
   ```
   `systemctl reload caddy` 后会自动申请 HTTPS 证书。防火墙只需开放 80 和 443。

## 三、电脑端

1. `agent/config.json` 里的 `relayUrl` 改成 `wss://your-domain.example.com/ws`。
2. `npm start` 启动。想开机自启，可以用 Windows“任务计划程序”在登录时运行
   `cmd /c cd /d <agent 目录> && npm start`。
3. agent 默认使用本机已安装的 Claude Code（`~/.local/bin/claude.exe`），没装的话用 SDK 自带的版本，也可以在 `claudePath` 里手动指定。
   注意：把本工具放在路径较短的文件夹（例如 `D:\errand`）。路径太长会超过 Windows 260 字符限制，导致 SDK 自带的版本安装不完整。
4. 项目需要是 git 仓库，才有快照、改动和回滚功能。Unity 项目记得用 `.gitignore` 排除 `Library/`、`Temp/` 等目录，否则快照会很慢。

### 再加一台电脑

多台电脑可以同时连到同一个中转服务器，手机首页会按电脑分组显示项目，每台电脑的在线状态单独显示。

1. 新电脑上装好 Node.js 22+、git，并登录 Claude Code（agent 用的是那台电脑自己的 Claude 登录）。
2. 复制本仓库的 `agent/` 和 `shared/` 两个文件夹过去（保持同级目录），在 `agent/` 里 `npm install`。
3. 复制 `config.example.json` 为 `config.json`：
   - `relayUrl`、`agentToken` 和第一台电脑填一样的；
   - `machineId`：这台电脑的唯一标识（字母、数字、横线），留空则用计算机名。**两台电脑的 `machineId` 不能相同**，否则会互相挤掉；
   - `machineName`：手机上显示的名字，例如 `公司笔记本`，留空则用计算机名；
   - `projects`：这台电脑上的项目路径。
4. `npm start`。

不再使用的电脑离线后，可以在首页它的名字旁点“移除”。会话历史会保留。

### 给 Claude 接入备用账号

打开 Awen 的「设置 → Claude 账号」，找到运行 agent 的电脑，点「添加账号」并填写显示名称。Claude Code 会在那台电脑上打开官方登录页面。选择备用账号并完成授权后，Awen 会更新登录状态。

每个账号都有「管理」菜单，可以查看登录状态、切换当前账号、重新登录或调整名称。移除备用账号会将它移出 Awen 的候选列表，本机的登录资料和历史会话会保留。发起登录时需要能操作运行 agent 那台电脑上的浏览器。

也可以在运行 agent 的电脑上手动配置。macOS / Linux 用下面的命令打开独立配置目录的登录：

```sh
CLAUDE_CONFIG_DIR="$HOME/.claude-errand-backup" claude auth login
```

Windows PowerShell 用下面的命令：

```powershell
$previousClaudeConfig = $env:CLAUDE_CONFIG_DIR
$env:CLAUDE_CONFIG_DIR = Join-Path $env:USERPROFILE '.claude-errand-backup'
try { claude auth login } finally { $env:CLAUDE_CONFIG_DIR = $previousClaudeConfig }
```

在 `agent/config.json` 增加 `claudeAccounts`，把 `configDir` 填成登录时使用的目录。Windows 可以写成 `~/.claude-errand-backup`，也可以填写完整路径。

```json
"claudeAccounts": [
  { "id": "backup", "label": "备用账号", "configDir": "~/.claude-errand-backup" }
]
```

更新 relay 和 agent，保存配置后重启 agent。每次启动先用本机默认登录，遇到额度上限或登录失效时按配置顺序尝试备用账号。打开「设置 → Claude 账号」或点电脑端左栏电脑名旁的「Claude 账号」，可以为下一轮手动选择账号。工人和总管共用该选择。

切换账号后，工人会在同一个工作目录里用近期会话记录接着处理。若这一轮已经调用过工具，Awen 会保留进度并提示你发消息继续，以免重复执行。账号登录由本机 Claude Code 完成。

### 资源由系统自动管理（磁盘 / 内存 / Unity）

不设固定的个数和阈值：工人、Unity 平时随便开，只有内存 / 磁盘**真的快耗尽**时才排队，同时系统自动腾资源，资源回来自动开始——不拒绝、不超时、不找你。兜底线按机器大小算，定义在 `shared/resfloor.ts`：

- **内存兜底线**：总内存的 3%，夹在 512MB–1.5GB 之间（16GB 的机器 512MB，32GB 约 1GB）。
- **磁盘兜底线**：盘总量的 0.5%，夹在 1GB–3GB 之间。

#### 磁盘

- **建 worktree 前**：所在盘剩余低于兜底线就不建（建到一半失败会清理半成品）。
- **每 5 分钟**检查工作盘（`~/.errand` 和项目目录所在的盘）：兜底线 3 倍以内在「设置 → 电脑」标“偏紧”（只显示）；低于兜底线时新工人先排队，并**直接自动回收**可以安全删除的 worktree（不等你手动确认过），空间回来自动开始；已有的会话照常。
- **回收 worktree**：只删「会话已归档或事项已关闭 + 没有未提交改动 + 提交都已合进并推送到主分支」的 worktree（`git worktree remove`，分支保留）；不满足的只提示不删。在「设置 → 电脑」点「检查可清理的 worktree」先看会删什么（预演），确认后删除；手动清理过一次后平时也自动回收。每次删除记在 `~/.errand/logs/worktree-reclaim.log`。

可选设置（`agent/config.json`，环境变量优先）：

```json
"disk": {
  "maxWorktreesPerProject": 5,  // ERRAND_WT_MAX_PER_PROJECT（超过时界面上提醒看看哪些能归档；只提醒，不拦）
  "checkMinutes": 5,            // ERRAND_DISK_CHECK_MIN
  "autoReclaim": true           // ERRAND_WT_AUTO_RECLAIM=1/0；不写时手动清理过一次后自动打开（磁盘快写满时不管开没开都回收）
}
```

（JSON 里不能写注释，上面的 `//` 只是说明。以前的 `worktreeMinFreeGB` / `warnFreeGB` / `criticalFreeGB` 等固定阈值已经不用了。）

#### 内存

电脑端每分钟看一次整机可用内存（macOS 按 vm_stat 的空闲 + 可回收页，Linux 是 MemAvailable，Windows 是可用物理内存）：

- **兜底线 3 倍以内**：界面上标“偏紧”（只显示）；负责 AI 排队的工人一个一个开，免得一下把内存打穿。
- **低于兜底线**：先自动关掉空闲的 Unity；还不够，新工人先排队（会话里说明谁在吃内存），内存回来自动开始，不超时。已经在干的工人不受影响。正在跑的会话会收到一条说明（系统做了什么），不用工人去关程序。

每次检查都统计**占内存最多的程序**（同名进程合在一起，前 5 个，`memory.topN` / `ERRAND_MEM_TOP` 可改）和**各工人（会话）的占用**（它的 Claude Code 进程树 + 它开的 Unity），网页、排队提示里都带上。以前的 `warnFreeGB` / `pauseFreeGB` / `criticalFreeGB` / `maxWaitMinutes` 已经不用了。

#### Unity

工人的 Bash 命令要启动 Unity（`Unity.app/Contents/MacOS/Unity`、`Unity.exe`、`open -a Unity`、带 `-batchmode` / `-projectPath` 的命令）时：

- **不限个数**，内存够就直接启动；内存快耗尽时先自动关空闲的 Unity，还不够就等，内存回来自动启动。
- **复用**：工人测完的 Unity 不用马上关，同一事项后面接着用。同一个项目再启动时，自己留着的（或已经空闲的）那个系统先自动关掉再启动；别的工人正在用的，排队等它用完；你自己开的从来不关。
- **空闲回收**：工人这一轮结束后，它开着的 Unity 空闲 15 分钟没人用就自动关；内存紧时空闲的立刻关。

脚本里间接调用的 Unity（比如 `./build.sh` 里面再调 Unity）认不出来，不经过上面的检查。空闲时长可以改：

```json
"unity": {
  "idleCloseMinutes": 15   // ERRAND_UNITY_IDLE_MIN
}
```

## 四、手机端（安卓）

1. Chrome 打开 `https://your-domain.example.com` 并登录。
2. 菜单 → “添加到主屏幕”，之后像 App 一样从桌面打开。
3. 右上角 ⚙️ → “开启推送通知”，会收到一条测试通知。

## 安全说明

- 所有工具调用都会自动放行。写文件类工具只能写项目目录，但 **Bash 命令无法限制范围**。请只把你信任的项目配置进去，靠快照兜底。
- 网页密码、`RELAY_SECRET`、`RELAY_AGENT_TOKEN` 请用足够长的随机字符串。
- agent 使用本机 Claude Code 的登录状态。这个工具只适合你自己使用，不要把它开放给别人。
