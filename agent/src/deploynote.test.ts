// 工人系统提示里的部署说明（deploynote.ts）：只有 Awen 自己的源码仓库才写 deploy/deploy.sh 那套。npx tsx --test src/deploynote.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deployNote, ERRAND_DEPLOY_NOTE, GENERIC_DEPLOY_NOTE } from './deploynote';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'deploynote-'));
const touch = (dir: string, rel: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), '');
};

test('Awen 自己的仓库：照旧写 deploy/deploy.sh 和不要 scp / rsync', () => {
  const d = tmp();
  touch(d, 'deploy/deploy.sh');
  touch(d, 'relay/src/server.ts');
  assert.equal(deployNote(d), ERRAND_DEPLOY_NOTE);
  assert.match(deployNote(d), /deploy\/deploy\.sh/);
  assert.match(deployNote(d), /scp、rsync/);
});

test('别的项目（哪怕自己也有 deploy/deploy.sh）：通用说法，不提 Awen 的脚本、不禁 scp / rsync', () => {
  const d = tmp();
  touch(d, 'deploy/deploy.sh');
  for (const dir of [d, tmp(), path.join(os.tmpdir(), 'no-such-dir-deploynote')]) {
    const n = deployNote(dir);
    assert.equal(n, GENERIC_DEPLOY_NOTE);
    assert.doesNotMatch(n, /deploy\.sh|scp|rsync|Awen/);
    assert.match(n, /按这个项目自己的方式/);
  }
});
