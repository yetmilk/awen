import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMultiRepo, multiRepoNote, subBranch, subRepos, subWorktreeBase } from './multirepo';
import { prepareWorkspace } from './workspace';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'multirepo-'));
}

test('不是 git 仓库、下面有子仓库：算多仓库项目，列出子仓库', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'b_repo', '.git'), { recursive: true });
  fs.mkdirSync(path.join(d, 'a_repo'));
  fs.writeFileSync(path.join(d, 'a_repo', '.git'), 'gitdir: /x'); // 子仓库本身是 worktree（.git 是文件）也算
  fs.mkdirSync(path.join(d, 'plain'));
  fs.mkdirSync(path.join(d, '.hidden', '.git'), { recursive: true });
  assert.deepEqual(subRepos(d), ['a_repo', 'b_repo']);
  assert.equal(isMultiRepo(d), true);
});

test('项目本身是 git 仓库、或下面没有子仓库：不算', () => {
  const g = tmp();
  fs.mkdirSync(path.join(g, '.git'));
  fs.mkdirSync(path.join(g, 'sub', '.git'), { recursive: true });
  assert.equal(isMultiRepo(g), false);
  const plain = tmp();
  fs.mkdirSync(path.join(plain, 'docs'));
  assert.equal(isMultiRepo(plain), false);
  assert.equal(isMultiRepo(path.join(plain, 'nope')), false);
});

test('说明里写清：并行、给子仓库开自己的 worktree、放在 subwt 下', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'demoapp_release', '.git'), { recursive: true });
  const sid = '11a3bedb-1a50-4522-aaaa-bbbbccccdddd';
  const note = multiRepoNote(d, 'p1', sid);
  assert.match(note, /demoapp_release/);
  assert.match(note, /同时在这个目录里干活/);
  const fwd = (p: string) => p.replace(/\\/g, '/');
  assert.ok(note.includes(`worktree add -b ${subBranch(sid)} "${fwd(subWorktreeBase('p1', sid))}-<子仓库>"`), note);
  assert.ok(note.includes(`-C "${fwd(path.join(d, '<子仓库>'))}"`));
  assert.match(note, /report_status/);
  assert.ok(subWorktreeBase('p1', sid).includes(`${path.sep}subwt${path.sep}p1${path.sep}`));
  assert.ok(!subWorktreeBase('p1', sid).includes(`${path.sep}wt${path.sep}`));
});

test('共用目录 + 多仓库项目：工作目录是项目目录，提示不再说排队', async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'r1', '.git'), { recursive: true });
  const ws = await prepareWorkspace({ id: 'p1', name: 'p', path: d }, 's1', { mode: 'shared' }, false);
  assert.equal(ws.cwd, d);
  assert.equal(ws.mode, 'shared');
  assert.match(ws.note ?? '', /并行/);
  assert.doesNotMatch(ws.note ?? '', /排队/);
  const plain = tmp();
  const ws2 = await prepareWorkspace({ id: 'p2', name: 'p', path: plain }, 's2', { mode: 'shared' }, false);
  assert.match(ws2.note ?? '', /排队/);
});
