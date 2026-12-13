#!/bin/sh
# 公开仓库建好、第一次推送之后跑一次：给 main 开分支保护（要 gh 已登录、有仓库管理员权限）。
#   sh scripts/gh-protect-main.sh [账号/仓库]      默认 yetmilk/awen
# 规则：禁止直接推送和强推、禁止删除 main；合并必须走 PR、CI 的 agent / relay / checks 三项要过、至少 1 人审核、新提交后旧的审核作废；
# 管理员也受限制（enforce_admins）。外部贡献者第一次的 PR 要维护者在 Actions 里点“批准运行”（仓库默认设置）。
set -eu
REPO=${1:-yetmilk/awen}
command -v gh >/dev/null || { echo "要先装 GitHub CLI（gh）并 gh auth login"; exit 1; }
gh api -X PUT "repos/$REPO/branches/main/protection" -H "Accept: application/vnd.github+json" --input - <<JSON
{
  "required_status_checks": { "strict": true, "contexts": ["agent", "relay", "checks"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 1, "dismiss_stale_reviews": true, "require_code_owner_reviews": false },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
# 打开私密漏洞报告（SECURITY.md 里的链接要用）
gh api -X PUT "repos/$REPO/private-vulnerability-reporting" >/dev/null && echo "已开私密漏洞报告"
echo "main 分支保护已设置：$REPO"
