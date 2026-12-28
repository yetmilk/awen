// npx tsx --test src/readonly-archive.test.ts（在 agent 目录下）：只读查询能读压缩包，但解不到磁盘上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readOnlyBashReason, READONLY_NOTE } from './readonly';

test('列清单、读内容放行', () => {
  for (const c of [
    'unzip -l a.zip', 'unzip -p a.zip', 'unzip -p "/tmp/微信 聊天.zip" "群聊.txt" | head -50', 'unzip -Z1 a.zip', 'unzip -v a.zip 2>/dev/null',
    'unzip -l ~/files/*.zip', '/usr/bin/unzip -l a.zip', 'zipinfo -1 a.zip', 'unzip -p a.zip b.txt | iconv -f GBK -t UTF-8 | grep 首页',
    'tar -tf a.tgz', 'tar tzvf a.tgz', 'tar -xOf a.zip b.txt', 'tar -xzOf a.tgz', 'tar --list --file=a.tar', 'tar -tf C:\\\\a.zip', 'bsdtar -tf a.rar', 'cat a.tgz | tar -tzf -', 'zcat a.gz | head',
    'python3 -I -m zipfile -l a.zip', 'python3 -I -m tarfile --list a.tar', 'ls 2>&1', 'curl -s "https://example.com/?a=1&b=2"',
  ]) assert.equal(readOnlyBashReason(c), undefined, c);
});

test('解到磁盘、跑别的命令、参数看不准的都拦', () => {
  for (const c of [
    'unzip a.zip', "unzip a.zip -l '*'", "unzip a.zip -p '*'", "unzip a.zip -Z '*'", 'unzip -l', 'unzip -o a.zip', 'unzip a.zip -d /tmp/x', 'unzip -l a.zip -d /tmp', 'unzip -q a.zip', 'unzip -j a.zip', 'unzip -p a.zip "-d" /tmp', 'unzip -p a.zip \\-d /tmp',
    'unzip -p a.zip $X', 'unzip -p "$X"', 'unzip {-o,a.zip}', 'tar -tf a.tar *', 'unzip -l--l a.zip', './unzip -l a.zip', 'UNZIP=-o unzip -l a.zip',
    'tar xf a.tar', 'tar -xf a.tar', 'tar -xfO a.tar', 'tar -cf a.tar b', 'tar -xOf a.tar --to-command=sh', 'tar -tf a.tar --to-comm"and"=sh', 'tar -tf a.tar -I sh', 'tar -tf a.tar --checkpoint-action=exec=sh',
    'tar -tf host:a.tar', 'tar -t', 'TAR_OPTIONS=--to-command=sh tar -xOf a.tar', 'env TAR_OPTIONS=x tar -tf a.tar', 'env -S "tar -xf a.tar"', 'env -i rm x', 'ls | xargs unzip -l', 'zcat -o a.gz', 'zip a.zip b',
    'python3 -I -m zipfile -e a.zip out', 'python3 -I -m zipfile -c a.zip b', 'python3 -m zipfile -l a.zip', 'python3 -I -c "import zipfile"', 'python3 -I x.py', 'python3 -I -m http.server -l a',
    'unzip -p a.zip > b', 'iconv -o b a', 'ls & rm x', 'echo "it\'s" & rm \'x\'', 'unzip -l a.zip & rm x', 'unzip -p a.zip "没闭合',
  ]) assert.ok(readOnlyBashReason(c), c);
});

test('放行的写法真能读到内容，目录里不多出东西；说明里写了用法', { skip: process.platform === 'win32' || !fs.existsSync('/usr/bin/unzip') || !fs.existsSync('/usr/bin/python3') }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ro-zip-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('/usr/bin/python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w")\nz.writestr("聊天/群聊.txt","小林：首页周五前改完")\nz.writestr("../逃.txt","x")', path.join(root, '聊天 记录.zip')]);
  const before = fs.readdirSync(root, { recursive: true });
  const run = (c: string) => {
    assert.equal(readOnlyBashReason(c), undefined, c);
    return spawnSync('sh', ['-c', c], { cwd: root, encoding: 'utf8' }).stdout;
  };
  assert.match(run('unzip -p "聊天 记录.zip"'), /首页周五前改完/);
  assert.match(run('python3 -I -m zipfile -l "聊天 记录.zip"'), /群聊\.txt/);
  assert.match(run('unzip -l "聊天 记录.zip"'), /2 files/);
  assert.deepEqual(fs.readdirSync(root, { recursive: true }), before);
  assert.ok(!fs.existsSync(path.join(root, '..', '逃.txt')));
  assert.match(READONLY_NOTE, /unzip -p/);
});
