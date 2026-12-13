# 安全问题 / Security Policy

## 报告漏洞 / Reporting a vulnerability

请不要在公开的 Issue、PR 或讨论里报告安全问题。
Please do not report security issues in public issues, pull requests or discussions.

用 GitHub 的私密报告：<https://github.com/yetmilk/awen/security/advisories/new>
Use GitHub private vulnerability reporting: <https://github.com/yetmilk/awen/security/advisories/new>

请写清楚：影响哪一端（服务器 / 接活程序 / 桌面版 / 安卓 / 网页）、版本、复现步骤和可能的影响。我们会尽快回复，修好后在 Release 说明里致谢（你愿意的话）。
Include the affected component, version, reproduction steps and impact. We will reply as soon as we can and credit you in the release notes if you wish.

## 支持的版本 / Supported versions

只修最新发布的版本。 / Only the latest release receives fixes.

## 注意 / Scope notes

- 工人的工具调用默认自动放行，Bash 命令不受目录限制：这是设计如此（见 README 的安全提醒），不算漏洞。
  Auto-approved worker tool calls and unsandboxed Bash are by design (see README), not vulnerabilities.
- 账号之间的数据隔离、令牌泄露、未登录访问、服务器上的命令注入等都在范围内。
  Cross-account data access, token leaks, unauthenticated access and server-side injection are in scope.
