import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitRemote } from './gitremote';

test('gitRemote：origin 归一化（token 不上报）；没有 origin 取第一个；没有远程 / 不是 git 返回 undefined', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: d });
  g('init', '-q');
  assert.equal(await gitRemote(d), undefined);
  g('remote', 'add', 'up', 'https://tok:ghp_x@github.com/Foo/Bar.git');
  assert.equal(await gitRemote(d), 'github.com/foo/bar');
  g('remote', 'add', 'origin', 'git@github.com:yetmilk/awen.git');
  assert.equal(await gitRemote(d), 'github.com/yetmilk/awen');
  assert.equal(await gitRemote(fs.mkdtempSync(path.join(os.tmpdir(), 'gr-'))), undefined);
});
