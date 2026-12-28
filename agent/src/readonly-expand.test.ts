// 展开后会变样的写法（变量、花括号、通配符、参数缩写）不能绕过只读检查。只问检查器放不放行，不执行这些命令。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyBashReason, readOnlyToolReason } from './readonly';
import { handCommandReason } from './awenhands';

test('find 正常查找照放', () => {
  for (const c of [
    'find . -name "*.ts" -type f | head',
    'find . -name *.ts',
    'find ./* -maxdepth 1',
    "find . -name '*-delete*'",
    'find $HOME/x -name "*.md" -mtime -3',
    'find "$HOME/Library/Application Support" -maxdepth 2 -name "[a-z]*.json"',
    'find "$PWD" -size +10M -print0 | xargs -0 ls -la',
    'find "$TMPDIR/x" -type d',
    'find src/{a,b} -name x -prune -o -print',
    'find . \\( -name a -o -name b \\) -newer c',
    "find . -regex '.*/[ab]{1,2}'",
  ])
    assert.equal(readOnlyBashReason(c), undefined, c);
});

test('find 借展开拼出 -delete / -exec 的拦下，两个入口和 Gemini 都拦', () => {
  for (const c of [
    'find . -name x$IFS-delete',
    'find .${IFS}-delete',
    'find . -del${X}ete',
    'find . "-del${X}ete"',
    'find . "$X-delete"',
    'find . ""$X-delete',
    'find . "$A$B-delete"',
    'find . $X',
    'find . "$X"',
    'find . -name x -e${X}xec rm {} +',
    'find . -f${X}print out',
    'find . $HOME:s@$HOME@-delete@',
    'find *',
    'find . -d*',
    'find . -delet?',
    'find . -delet[e]',
    'find . [-]delete',
    'env find . -del${X}ete',
    'LC_ALL=C find . -del${X}ete',
    '/usr/bin/find . -del${X}ete',
    'ls; find . -del${X}ete',
    'find . -execdir rm {} +',
    'find . -okdir rm {} +',
    'find . -fls out',
    'find . "-delete"',
    'find . \\-delete',
    'find . -del\\\nete',
    'find . z\v# -delete',
    'find . z\u3000# -delete',
    'find . z\u00a0# -delete',
    'find . z\r# -delete',
    'find . \\\r\nrm x',
    'find . $HOMEE[1]-delete',
    'find . -del$=X"ete"',
    'find . $HOME\\\nX-delete',
    'find . "$HOME\\\nX-delete"',
    'find . -del$\\\n{X}ete',
    'find . -del$\\\nX"ete"',
    'find . "$?\\\n[9]-delete"',
    'find . "$=\\\nX-delete"',
    'find . "$~\\\nX-delete"',
    'find . -name -name "$X-delete"',
    'find . $?[2]-delete',
    'find . $$[9]-delete',
    'find . "$?[9]-delete"',
  ]) {
    assert.ok(readOnlyBashReason(c), c);
    assert.ok(handCommandReason(c), c);
    assert.ok(readOnlyToolReason('run_command', { CommandLine: c }), c);
  }
});

test('别的命令同类写法拦下', () => {
  for (const c of [
    'sort a$IFS-oout',
    'sort "-${X}oout" a',
    'sort --comp=x a',
    'rg "--p${X}re=./x" foo',
    'fd "-${X}x" rm',
    'git diff a$IFS--output=out',
    'git diff "--ou${X}tput=out"',
    'git -C $X log init y',
    'git -C p{x,ush} log',
    'git reflog exp{ire,x} --all',
    'uniq a{,2}',
    'uniq a$IFS"b"',
    'uniq a "2">/dev/null',
    'uniq a \\2>/dev/null',
    'uniq a 2',
    'uniq a -c',
    `awk -F B{,'EGIN{system("touch out")}'} 1`,
    "awk -v f=out '{print /;/ >f}' a",
    'curl https://x$IFS-oout',
    'curl -A $X x -A -o out https://x',
    'sed -n $X p a',
    'xargs -E ls touch',
    'xargs -0I ls touch out',
    'xargs -I r{x,m} ls out',
    'xargs --max-args 1 rm',
    'xargs -a ls rm',
    'cat a | more -oout',
    'cat a | less --lo=out',
    'file --comp -m a',
    'lsof -Dbout',
    'ss -D out',
    "test -v 'x[$(touch out)]'",
    "[ 'x[`touch out`]' -eq 1 ]",
    'printf "-${X}v" a',
    'echo "$\\\n(touch out)"',
    'echo $\\\n(touch out)',
    'git log $HOME\\\nX--output=out',
    'uniq a{1.\\\n.2}',
    'rg -e -e "$X--pre=./x" foo',
    "awk -v f=out '/,#/{print \"a\" > f}\n'",
    "awk -v c='touch out' '/:#/{print \"a\" | c}\n'",
    "awk '/,#/{system(\"touch out\")}\n'",
    "awk -v f=out 'BEGIN{x=1 # \\\"\nprint \"a\" > f # \\\"\n}'",
    "sed 's/[]/]/g;s,X/w out,,' a",
    "sed 's/[[:alpha:]/]/g;s,X/w out,,' a",
    "awk -v f=out 'BEGIN{print 1,\n#c\n2 >f}'",
    "awk -v c='touch out' 'BEGIN{x=1 # \"\nprint \"a\" | c # \"\n}'",
    "awk -v f=out 'BEGIN{x=1 # \"\nprint \"a\" > f # \"\n}'",
    "git ls-remote '--u=touch out;' .",
    'curl -w "https://%out${X}put{f}" https://x.com',
    'uniq a \r\n',
    'awk "BEGIN{sys${X}tem(\\"touch out\\")}"',
    "awk -v f=out 'BEGIN{print 1,\n2 >f}'",
    'git reflog "ex${X}pire" --all',
    'git log z\v# --output=out',
    'git -C show -C c{,lean} show -fd',
    'git -C * log',
    'git grep -5Osh foo',
    'test -v "a[\\$${X}(touch out)]"',
    'sed "s|a|b\\\\${X}\\|w out|" f',
    "sed 's/[/]/g;s,X/w out,,' a",
    'curl -w "%out${X}put{out}x" https://x.com',
    'curl "goph${X}er://127.0.0.1/_x"',
    "curl '{file}:///etc/passwd'",
    "curl 'g[o-o]pher://127.0.0.1/_x'",
    'curl file:/etc/passwd',
    'uniq *.txt',
    'uniq $HOME/*',
    'uniq -- -c out',
    'fd -0x rm',
    'fd -1X rm',
    'yq -0i .a=1 f',
    'yq --in-place .a=1 f',
    'file -0C -m x',
    'file --co -m x',
    'ss -4K',
    'tree -L2o out',
    'less -x4oout a',
    'echo touch out | xargs -J cat cat',
    'echo touch | xargs -I cat cat out',
    'ls \\\r\ntouch out',
  ])
    assert.ok(readOnlyBashReason(c), c);
});

test('常用的变量、花括号、通配符写法照放', () => {
  for (const c of [
    'cat $X; ls "$X" $Y/*; grep "$X" a{,b} | wc -l',
    'echo $? $PATH',
    'printf "%s\\n" "$PATH"',
    '[ -n "$X" ]',
    'test -f "$X/a"',
    'git -C $HOME/p log --oneline -5',
    'git -C "$HOME/p" diff src/{a,b}.ts',
    'git log -- "src/$X"',
    'git show stash@{0} HEAD@{1}',
    'curl -s "https://x.com/?id=$X"',
    'sed -n 1,5p src/{a,b}.ts',
    'rg foo src/{a,b} *.ts',
    'sort *.txt',
    'uniq -c -f 1 a',
    "sort -t, -k2 a | uniq -c",
    'xargs -0 -n 1 grep -l foo',
    'xargs -I{} ls {}',
    'xargs -I {} cat {}',
    'xargs -0n1 basename',
    'xargs -P4 -n 1 wc -l',
    "awk '{s+=$1/1024} END{print s/1024}' f",
    "awk '/foo/{print $2; n++} $3>5{print $1}' f",
    'awk "{print}" $HOME/a; sed -n 1,5p "$HOME/a b"',
    "sed -E 's/[[:space:]]+/ /g; s/[^a-z.]//' f",
    "awk '{print $1,\n$2}' f",
    'rg -e "$X" src; rg --pretty foo',
    'ls | xargs grep "$X"',
    'git log "--author=$USER" --since="$D"',
    'curl -s "http://$HOST:80/x" -H "Authorization: Bearer $T"',
    'curl -s localhost:8080/x?a=1; curl example.com',
    'printf "%s\\n" a{b,c}',
    'cat a.txt | sort | uniq -c',
    '[ "$X" = "a" ]; find . -name "$X"',
    'grep -rn foo src \\\n  --include=a.ts |\\\n  head -5',
    "sed 's/[[:space:]]*$//; s/[^[:alnum:]_]/-/g; s|[^/]*$||' a",
    "awk '# 说明\n{print \"a\", $1}' f",
    'date -Iseconds; yq -ojson . a.yml; fd -tx',
    'ls\r\npwd',
    'less a.txt; more a.txt; date +%s; lsof -i :80; ss -ltnp',
  ])
    assert.equal(readOnlyBashReason(c), undefined, c);
});

test('PowerShell 自己的展开和引号', () => {
  for (const c of [
    'find . "-del${X}ete"',
    'ls | sort {Remove-Item x}',
    'where {Remove-Item x}',
    'git -C $homeX log init y',
    'git -C $HOME.Foo log init y',
    'git -C $env:TEMP.Foo log init y',
    'git -C "" log init y',
    'git log "a"" --output=out ""b"',
    'git -C x,push log',
    "echo '\u2019; rm x #'",
    "echo @'\n'\n'@; rm x #'",
    'ls | sort @{e={Remove-Item x}}',
    'ls | where -FilterScript:{Remove-Item x}',
    "git log --% 'a --output=out b'",
    "git log 'a\" --output=out \"b'",
    "git log 'a b\\' '--x --output=out'",
  ])
    assert.ok(readOnlyToolReason('PowerShell', { command: c }), c);
  for (const c of ['ls $env:USERPROFILE', 'git -C $env:USERPROFILE\\p log -3', 'git -C "$HOME\\p" status', 'git log -3 | sort'])
    assert.equal(readOnlyToolReason('PowerShell', { command: c }), undefined, c);
});

test('没写完的 sed / awk / 通配符长输入不会卡住', () => {
  const t = Date.now();
  for (const u of ['[^a]', '[]a]', '[a', '[]', '\\a', '[[:alpha:]]']) readOnlyBashReason(`sed 's/${u.repeat(1500)}'`);
  for (const u of ['print , ', '/;', '#\n', ',\n#', '"']) readOnlyBashReason(`awk '${u.repeat(1500)}'`);
  readOnlyBashReason(`find . -${'*e'.repeat(30)}z`);
  assert.ok(Date.now() - t < 2000, `${Date.now() - t}ms`);
});
