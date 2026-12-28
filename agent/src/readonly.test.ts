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
    'LC_ALL=C ls',
    'GIT_PAGER=cat git -C /p log -3',
    "find . \\( -name a -o -name b \\) -type f",
    'ls $HOME/x "$PWD" src/{a,b}',
    'grep "foo$" a | sort -k2 -rn | uniq -c',
    "awk -F: '$3 > 100 {print $1 \"x\" $2}' f",
    "sed -E 's/a|b/c/g; 5q' f",
    "sed -n '/foo/,/bar/p' f",
    "curl -s -o /dev/null -w '%{http_code}' https://x",
    'find . -name "*.ts" | xargs grep -l foo',
    'git show HEAD:a.ts; git show stash@{0} --stat',
    'ls # 看一眼',
    'cat a.txt > /dev/null',
    'curl -sL "https://x.com/s?q=1&page=2" | head -50',
    "curl -sL -A 'Mozilla/5.0' -H 'Referer: https://x.com' https://x.com/a",
    'curl -s https://x 2>&1 | head',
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
    'curl -sLo f https://x',
    'curl -of https://x',
    'curl -sO https://x/a.png',
    'curl -sJO https://x/a.png',
    'curl -D h.txt https://x',
    'curl --cookie-jar c https://x',
    'curl --output=f https://x',
    'curl "-o" f https://x',
    'curl https://x & rm -rf y',
    'curl https://x?a=1&rm -rf y',
    'echo \\" & rm x \\"',
    'node script.js',
    'python3 -c "print(1)"',
    'gh pr merge 1',
    'gh api -X DELETE repos/a/b',
    'xargs rm < list.txt',
    'ls | xargs rm',
    'awk \'{system("rm x")}\' f',
    'mv a b',
    'chmod +x a',
    // 引号、注释、展开骗过拆分的
    `echo "'$(touch /tmp/x)'"`,
    `echo "'" hi > /tmp/x "'"`,
    `echo $'\\'' & touch /tmp/x #'`,
    `ls # it's\n& touch x #'`,
    'X=-o; curl $X f https://x',
    "curl $'-o' f https://x",
    'curl {-o,f} https://x',
    "curl -w '%output{f}hi' https://x",
    'curl --expand-output f https://x',
    'curl -K c https://x',
    'echo -o; curl $_ f https://x',
    '(ls)',
    "ls *(e:'touch x':)",
    'cat <<E\nrm\nE',
    'cat < a > b',
    '< a rm b',
    'ls >| f',
    'ls &> f',
    // 参数能写文件 / 跑别的命令
    'env -i rm x',
    'PATH=/tmp/x ls',
    'GIT_EXTERNAL_DIFF=/tmp/x git diff',
    './ls',
    'sort -o f a',
    'sort -uo f a',
    'uniq a b',
    'fd -x rm',
    'rg --pre ./x foo',
    'find . -fprint0 f',
    'git grep -Osh foo',
    'git -c core.pager=x log',
    'git log --outpu=f',
    'git reflog expire --all',
    'git ls-remote ext::sh',
    'gh api -XDELETE repos/a/b',
    'gh api repos/a -fx=1',
    'echo -o | xargs curl https://x',
    "sed '1w f' a",
    "sed 's/a/b/w f' a",
    "sed '1e touch x' a",
    `awk '{print > f}' f=x a`,
    `awk '{print "a" | c}' c=sh a`,
    `awk '/"/ {print > "f"}' a`,
    'yq -i .a=1 f',
    'printf -v X a',
  ])
    assert.ok(readOnlyBashReason(c), c);
});

test('写文件 / 子代理 / 用户的 MCP 工具一律拦；只留 report_status', () => {
  for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'mcp__feishu__send_message', 'mcp__feishu__save_file', 'mcp__errand__ask_awen']) assert.ok(readOnlyToolReason(t, {}), t);
  for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'mcp__errand__report_status', 'mcp__errand__save_file']) assert.equal(readOnlyToolReason(t, {}), undefined, t);
  assert.ok(readOnlyToolReason('Bash', { command: 'rm x' }));
  assert.equal(readOnlyToolReason('Bash', { command: 'ls' }), undefined);
});

test('系统提示写明标记', () => {
  assert.ok(READONLY_NOTE.includes(NEED_TASK_MARK));
});

test('PowerShell 里反斜杠不是转义', () => {
  assert.ok(readOnlyToolReason('PowerShell', { command: 'cat "C:\\"; rm x; cat "a"' }));
  assert.equal(readOnlyToolReason('PowerShell', { command: 'cat C:\\a\\b.txt' }), undefined);
});
