# 参与开发 / Contributing

欢迎提 Issue 和 PR。下面先中文，后英文。 / Chinese first, English below.

## 中文

### 提 Issue

- Bug：用 “Bug 报告” 模板，写清楚哪一端（服务器 / 接活程序 / 桌面版 / 安卓 / 网页）、版本、复现步骤。**不要贴密钥、令牌、服务器地址、私人路径。**
- 安全漏洞：不要公开提 Issue，按 [SECURITY.md](SECURITY.md) 私下报告。

### 开发环境

- Node.js 22+（CI 用 22），git。
- 每个子目录各自装依赖：`cd relay && npm ci`、`cd agent && npm ci`（桌面版 `desktop-app`、安卓 `android-app` 只在改它们时装）。
- 本地跑起来见 [README.md](README.md) 的“本地开发”。

### 提交 PR 之前

每次用户能感知的改动，请随提交新增 `relay/src/release-notes/YYYY-MM-DD-简短主题.json`，用 `group` 和 `items` 写清用户能做什么或修好了什么。已发布的文件按文件名去重，别覆盖旧公告。

```bash
cd agent && npx tsc --noEmit && npx tsx --test src/*.test.ts
cd relay && npx tsc --noEmit && npx tsx --test src/*.test.ts
node scripts/rename-to-awen.mjs --check   # 新代码里不要再出现旧名 Errand / 阿稳（保留的名字见 docs/rename-awen.md）
```

- 改了网页（`relay/public`）：相关的 UI 测试在 `relay/test/ui-*.mjs`（需要本机有 Chrome），例如 `node relay/test/ui-settings.mjs`。
- 改了部署脚本：`sh deploy/test-desktop.sh`、`sh deploy/test-apk.sh` 等（不连服务器）。
- CI 会自动跑类型检查和单元测试；没过的 PR 不会合并。

### 代码约定

- 一个 PR 只做一件事。新功能尽量放进新文件 / 专门的模块；大文件（`relay/src/server.ts`、`relay/public/app.js`、`shared/protocol.ts`、`relay/public/style.css`）里只加最少的接线代码，不要顺手重排、改格式。
- `shared/protocol.ts` 是服务器和接活程序之间的协议：两边版本可能不同步，**只加可选字段，不改不删已有字段**。
- 安卓原生代码（`android-app/android`）改了要把 `versionCode` 加 1。
- 新功能配测试：新写一个 `*.test.ts` 或 `relay/test/ui-xxx.mjs`，不要往别人的测试文件里追加。
- 截图、测试产物放 `out/`（已忽略），不要提交。
- 不要提交密钥、`.env`、`deploy/instance.env`、签名文件、用户数据。
- 界面文案和注释目前以中文为主；用简短、直白的句子。

### 协议

提交 PR 即表示你同意你的贡献按 [Apache-2.0](LICENSE) 授权（Apache-2.0 第 5 条）。

## English

### Issues

- Bugs: use the "Bug report" template; say which part (server / agent / desktop / Android / web), the version and how to reproduce. **Never paste secrets, tokens, server addresses or private paths.**
- Security issues: do not open a public issue; follow [SECURITY.md](SECURITY.md).

### Setup

- Node.js 22+ (CI uses 22) and git.
- Install dependencies per package: `cd relay && npm ci`, `cd agent && npm ci` (`desktop-app` / `android-app` only when you change them).

### Before opening a PR

```bash
cd agent && npx tsc --noEmit && npx tsx --test src/*.test.ts
cd relay && npx tsc --noEmit && npx tsx --test src/*.test.ts
node scripts/rename-to-awen.mjs --check
```

UI tests live in `relay/test/ui-*.mjs` (need a local Chrome). CI runs type checks and unit tests on every PR.

### Conventions

- One change per PR. Put new features in new modules; keep edits to large files (`relay/src/server.ts`, `relay/public/app.js`, `shared/protocol.ts`, `relay/public/style.css`) minimal.
- `shared/protocol.ts` is a wire protocol between independently updated server and agents: add optional fields only; never rename or remove fields.
- Bump `versionCode` when you change native Android code.
- Add tests in new files. Keep screenshots in `out/` (ignored).
- Never commit secrets, `.env`, `deploy/instance.env`, signing keys or user data.

### License

By submitting a pull request you agree that your contribution is licensed under [Apache-2.0](LICENSE) (section 5).
