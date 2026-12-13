import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyBashReason, readOnlyToolReason, NEED_TASK_MARK, READONLY_NOTE } from './readonly';

test('只读命令放行：查文件、数行数、git 查看、管道', () => {
  for (const c of [
    'wc -l relay/src/server.ts',
    'ls -la && cat package.json | head -20',
    'grep -rn "foo" src | wc -l',
    'git log --oneline -5',
    'git status --short 2>/dev/null',
    'git diff HEAD~1 --stat',
    'git branch -a',
    'git branch --show-current',
    'git remote -v',
    'git stash list',
    'find . -name "*.ts" -type f | head',
    "sed -n '1,40p' README.md",
    'ps aux | grep node',
    'gh pr list --state open',
    'gh issue view 12',
    'curl -s https://example.com/status',
    'du -sh . 2>&1',
    'npm ls --depth=0',
    'node -v',
    'echo "a>b"',
    'FOO=1 ls',
    'cat a.txt > /dev/null',
  ])
    assert.equal(readOnlyBashReason(c), undefined, c);
});

test('会改东西的命令拦下', () => {
  for (const c of [
    'rm -rf out',
    'echo hi > a.txt',
    'cat a >> b',
    'sed -i s/a/b/ f.txt',
    "sed -n 'w out.txt' f",
    'find . -name x -delete',
    'find . -exec rm {} \;',
    'git commit -m x',
    'git push',
    'git checkout main',
    'git branch -D foo',
    'git stash',
    'git config user.name x',
    'ls && npm install',
    'ls; touch x',
    'cat $(echo a)',
    'echo `id`',
    'sudo ls',
    'curl -X POST https://x',
    'curl -d a=1 https://x',
    'curl -o f https://x',
    'node script.js',
    'python3 -c "print(1)"',
    'gh pr merge 1',
    'gh api -X DELETE repos/a/b',
    'xargs rm < list.txt',
    'ls | xargs rm',
    'awk \'{system("rm x")}\' f',
    'mv a b',
    'chmod +x a',
  ])
    assert.ok(readOnlyBashReason(c), c);
});

test('写文件 / 子代理 / 用户的 MCP 工具一律拦；只留 report_status', () => {
  for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'mcp__feishu__send_message']) assert.ok(readOnlyToolReason(t, {}), t);
  for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'mcp__errand__report_status']) assert.equal(readOnlyToolReason(t, {}), undefined, t);
  assert.ok(readOnlyToolReason('Bash', { command: 'rm x' }));
  assert.equal(readOnlyToolReason('Bash', { command: 'ls' }), undefined);
});

test('系统提示写明标记', () => {
  assert.ok(READONLY_NOTE.includes(NEED_TASK_MARK));
});
