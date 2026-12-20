# Awen

**中文** | [English](README.en.md)

把事交给 Awen，你忙你的。Awen 是你的个人助手，会跟你长期相处：记得你的习惯和你定的规矩，你在手机上说一句要办什么，它开成事项、一路推进到你定的终点，要你拍板时才来问你；累了、烦了，也可以跟它随便聊聊。

Awen 动手时用的是你自己电脑上的 [Claude Code](https://docs.anthropic.com/claude-code)、Codex：改代码、跑测试、交截图和可点的交互稿。它们是 Awen 的手脚，你只跟 Awen 说话。家里、公司接上几台电脑，就能同时办几件事。

- **下载**：<https://yetmilk.github.io/awen/>（Windows / Mac / 安卓，自动推荐你的系统）· [所有版本](https://github.com/yetmilk/awen/releases)
- **协议**：[Apache-2.0](LICENSE)
- **参与开发**：[CONTRIBUTING.md](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全问题](SECURITY.md)

## 能做什么

- **随时交代**：在手机（安卓 App 或网页）上跟 Awen 说一句，几件事穿插着说也行，它各开一个事项、一路推进到你定的终点；不办事也能随便聊。
- **替你挡杂事**：Awen 在前面管全局、把关；每个事项背后有执行 AI 专注交付。技术细节它按你的规矩替你定，只有要你本人授权、动手、拍板、验收的才放进「待你处理」。
- **交差看证据**：提交、测试结果、截图录屏、可点的交互稿直接发到手机上，看完点一下就合并、部署；没验证的它直说。
- **接上电脑**：每台想让 Awen 用的电脑装一次桌面版、登录同一个账号；开事项时可以指定一台，不指定就由 Awen 挑空着的。
- **越用越懂你**：你随口纠正的“以后都这样”，它记进你的规矩，一段随时能看、能改、能删的短文。花钱、换账号、给权限、对外发消息，必须你本人点头。

代码和 Claude 账号都留在你自己的电脑上：Awen 调用的是你本机登录的 Claude Code（你自己的订阅或 API Key）。

## 组成

```
awen/
├── relay/          服务器：账号、消息中转、网页客户端（relay/public，手机和电脑共用）
├── agent/          电脑端：跑在每台电脑上，替 Awen 调用 Claude Code / Codex（Claude Agent SDK）
├── desktop-app/    桌面版（Electron，Mac / Windows），自带电脑端
├── android-app/    安卓 App（Capacitor 外壳，加载服务器上的网页）
├── shared/         三端共用的消息协议和逻辑
├── site/           宣传页 / 下载页（GitHub Pages）
└── deploy/         部署脚本（服务器地址等写在私有的 deploy/instance.env，见 instance.example.env）
```

## 快速开始

### 用现成的服务器

1. 向服务器管理员要一个邀请链接，注册账号。
2. 在每台想让 Awen 用的电脑上[下载桌面版](https://yetmilk.github.io/awen/)，打开后用手机扫码配对（或用账号密码登录），按向导装好 Claude Code、选项目文件夹。
3. 手机上装安卓 App，或用浏览器打开服务器网页并“添加到主屏幕”。

### 自己部署服务器

需要一台能访问 Claude API 的 Linux 服务器（Node.js 22+）和一个 HTTPS 域名。简要步骤：

```bash
cd relay && cp .env.example .env   # 改掉所有 change-me
npm ci && npm start                # 正式环境用 systemd / pm2 守护，前面放 Caddy 提供 HTTPS
```

详细步骤（HTTPS、推送通知、电脑端配置、备用 Claude 账号、资源管理）见 [docs/self-hosting.md](docs/self-hosting.md)。用 `deploy/deploy.sh` 一键部署前，先把 `deploy/instance.example.env` 复制成 `deploy/instance.env` 填好。

### 本地开发

需要 Node.js 22+、git，本机 Claude Code 已登录。

```bash
cd relay && cp .env.example .env && npm ci && npm start      # http://localhost:8787
cd agent && cp config.example.json config.json && npm ci     # relayUrl 填 ws://localhost:8787/ws
npm start
```

测试：`cd agent && npx tsc --noEmit && npx tsx --test src/*.test.ts`，relay 同理。更多见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 安全提醒

- 执行 AI 在电脑上的工具调用默认自动放行；写文件限制在项目目录内，但 **Bash 命令无法限制范围**。只把你信任的项目交给 Awen。
- 服务器的密码、`RELAY_SECRET`、令牌都用足够长的随机字符串。
- Awen 使用你本机 Claude Code 的登录。请遵守 Anthropic 的使用条款，不要把你的 Claude 账号额度给别人用。

## 名称和商标

代码按 Apache-2.0 授权。“Awen”名称和图标不随代码授权（见 LICENSE 第 6 条）：分发修改版时请换一个名字和图标。

Awen 是独立项目，与 Anthropic 无关。Claude 和 Claude Code 是 Anthropic 的商标。
