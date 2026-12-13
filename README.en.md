# Awen

[中文](README.md) | **English**

Awen turns the [Claude Code](https://docs.anthropic.com/claude-code) on your own computers into workers you can direct from your phone. Say what you want done; Awen edits code, runs tests and hands back screenshots and clickable prototypes, and only asks you when a decision is needed. Run one worker per computer, or several at once.

- **Download**: <https://yetmilk.github.io/awen/> (Windows / Mac / Android; the page recommends your platform) · [All releases](https://github.com/yetmilk/awen/releases)
- **License**: [Apache-2.0](LICENSE)
- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md)

> The UI and most docs are currently in Chinese. English translations are welcome.

## What it does

- **Assign work** from your phone (Android app or web); Claude Code on your computer starts working.
- **Follow progress**: what each worker is doing, which files changed, where it is stuck.
- **Receive results**: screenshots, recordings and clickable prototypes arrive on your phone; merge or deploy with one tap.
- **Many computers**: install the Awen desktop app on every computer that should do work and sign in with the same account.

Your code and your Claude account stay on your own machines: Awen drives the Claude Code you are signed into locally (your own subscription or API key).

## Layout

```
awen/
├── relay/          server: accounts, message relay, web client (relay/public, shared by phone and desktop)
├── agent/          worker host running on each computer (Claude Agent SDK)
├── desktop-app/    desktop app (Electron, macOS / Windows) with the agent built in
├── android-app/    Android app (Capacitor shell around the web client)
├── shared/         protocol and logic shared by all parts
├── site/           download page (GitHub Pages)
└── deploy/         deployment scripts (server details live in a private deploy/instance.env; see instance.example.env)
```

## Getting started

### Using an existing server

1. Ask the server admin for an invite link and create an account.
2. On every computer that should do work, [download the desktop app](https://yetmilk.github.io/awen/), pair it by scanning the QR code with your phone (or sign in with your password), and follow the setup wizard (installs Claude Code and Git, picks project folders).
3. On your phone, install the Android app, or open the server's web page and add it to your home screen.

### Self-hosting the server

You need a Linux server that can reach the Claude API (Node.js 22+) and an HTTPS domain.

```bash
cd relay && cp .env.example .env   # replace every change-me
npm ci && npm start                # use systemd / pm2 in production, with Caddy in front for HTTPS
```

Full instructions (HTTPS, push notifications, agent config, backup Claude accounts, resource limits) are in [docs/self-hosting.md](docs/self-hosting.md) (Chinese). Before using `deploy/deploy.sh`, copy `deploy/instance.example.env` to `deploy/instance.env` and fill it in.

### Local development

Requires Node.js 22+, git, and a signed-in Claude Code.

```bash
cd relay && cp .env.example .env && npm ci && npm start      # http://localhost:8787
cd agent && cp config.example.json config.json && npm ci     # set relayUrl to ws://localhost:8787/ws
npm start
```

Tests: `cd agent && npx tsc --noEmit && npx tsx --test src/*.test.ts`, same for `relay`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security notes

- Worker tool calls are auto-approved. File writes are limited to the project folder, but **Bash commands cannot be sandboxed**. Only give Awen projects you trust.
- Use long random values for the server password, `RELAY_SECRET` and tokens.
- Awen uses your local Claude Code sign-in. Follow Anthropic's terms; do not share your Claude usage with others.

## Name and trademarks

The code is licensed under Apache-2.0. The "Awen" name and logo are not licensed with the code (LICENSE section 6): please use a different name and icon for modified distributions.

Awen is an independent project and is not affiliated with Anthropic. Claude and Claude Code are trademarks of Anthropic.
