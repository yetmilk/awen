// 建工作目录前估算空间：够就建、不够不开工（不动任何文件）、估算超时退回粗估、复制到一半失败清理半成品。
// npx tsx --test src/wtspace.test.ts（在 agent 目录下）
// 起因：2026-12 新用户 Windows 上 7 万文件的 Unity 工程检出到 14% 报 No space left on device，之前只看剩余是否高于兜底线。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wtspace-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');

const { prepareWorkspace, worktreePath, creatingMarker, copyProbe } = await import('./workspace');
const { diskProbe } = await import('./diskguard');
const { estimateWorktreeBytes, estimateProbe, fitProblem, neededBytes, parseLsTree, driveLabel, MARGIN_BYTES } = await import('./wtspace');

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

/** 建一个仓库：n 个文件，每个 size 字节 */
function setup(name: string, n = 20, size = 1000) {
  const main = path.join(tmp, name);
  fs.mkdirSync(path.join(main, 'Assets'), { recursive: true });
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(main, 'Assets', `f${i}.bin`), Buffer.alloc(size, i));
  fs.writeFileSync(path.join(main, '.gitignore'), 'Library/\n.env*\n');
  fs.mkdirSync(path.join(main, 'Library'));
  fs.writeFileSync(path.join(main, 'Library', 'huge.cache'), Buffer.alloc(200_000)); // 被忽略的不复制，不该算进去
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  return { main, project: { id: name, name, path: main } as any };
}

const realFree = diskProbe.freeSpace;
const realLsTree = estimateProbe.lsTree;
const realNow = estimateProbe.now;
const realCp = copyProbe.cp;
function restore() {
  diskProbe.freeSpace = realFree;
  estimateProbe.lsTree = realLsTree;
  estimateProbe.now = realNow;
  copyProbe.cp = realCp;
}

test('解析 ls-tree：只算普通文件，符号链接 / 子模块不算', () => {
  const out = [
    '100644 blob aaa     1234\tAssets/a.png',
    '120000 blob bbb       10\tlink',
    '160000 commit ccc       -\tsub',
    '100755 blob ddd        7\tdir with space/run.sh',
  ].join('\0') + '\0';
  assert.deepEqual(parseLsTree(out), [
    { path: 'Assets/a.png', size: 1234 },
    { path: 'dir with space/run.sh', size: 7 },
  ]);
});

test('估算：按要检出的文件算，被忽略的 Library/ 不算；主目录里实际更大的（LFS 指针检出后）按实际算', async () => {
  const { main } = setup('est', 50, 1000);
  const e = await estimateWorktreeBytes(main, 'HEAD');
  assert.equal(e.how, 'tree');
  assert.equal(e.files, 51); // 50 个 + .gitignore
  assert.ok(e.bytes >= 50_000 && e.bytes < 150_000, `bytes=${e.bytes}`); // 不含 Library 的 200KB
  // 模拟 LFS：树里是小指针，主目录里是大文件
  fs.writeFileSync(path.join(main, 'Assets', 'f0.bin'), Buffer.alloc(500_000));
  const e2 = await estimateWorktreeBytes(main, 'HEAD');
  assert.ok(e2.bytes - e.bytes >= 499_000 - 1000, `e=${e.bytes} e2=${e2.bytes}`);
  // 要带进去的被忽略文件（.env）算进去
  fs.writeFileSync(path.join(main, '.env.local'), Buffer.alloc(30_000));
  const e3 = await estimateWorktreeBytes(main, 'HEAD', { copy: ['.env*'] });
  assert.ok(e3.bytes - e2.bytes >= 30_000, `e2=${e2.bytes} e3=${e3.bytes}`);
});

test('估算超时：逐个核对超过时间预算时按抽样推算，结果和完整算的接近', async () => {
  const { main } = setup('sampled', 300, 2000);
  const full = await estimateWorktreeBytes(main, 'HEAD');
  let t = 0;
  estimateProbe.now = () => (t += 1000); // 每看一次时间就过 1 秒：只来得及核对第一批
  try {
    const e = await estimateWorktreeBytes(main, 'HEAD', { statBudgetMs: 1500 });
    assert.equal(e.how, 'sampled');
    assert.equal(e.files, 301);
    assert.ok(Math.abs(e.bytes - full.bytes) < full.bytes * 0.1, `full=${full.bytes} sampled=${e.bytes}`);
  } finally {
    restore();
  }
});

test('估算超时：读文件清单（ls-tree）超时 / 失败时退回按 pack 大小粗估，不卡住', async () => {
  const { main } = setup('packfb', 30, 5000);
  git(main, 'gc', '-q');
  estimateProbe.lsTree = async () => {
    throw new Error('git ls-tree 超过 1 分钟没完成，已终止');
  };
  try {
    const t0 = Date.now();
    const e = await estimateWorktreeBytes(main, 'HEAD');
    assert.equal(e.how, 'pack');
    assert.ok(e.bytes > 0);
    assert.ok(Date.now() - t0 < 5000);
    const why = fitProblem('C:\\Users\\z\\.errand\\wt\\p\\abc', { ...e, bytes: 10 * GB }, { free: 2 * GB, total: 256 * GB });
    assert.match(why ?? '', /粗估/);
  } finally {
    restore();
  }
});

test('够不够：建完还要留够兜底线；提示里写清需要多少、哪块盘剩多少、怎么办', () => {
  const dir = 'C:\\Users\\zifufu\\.errand\\wt\\game\\abcd1234';
  const est = { bytes: 30 * GB, files: 70_000, how: 'tree' as const };
  const total = 256 * GB; // 红线 ≈ 12.8GB
  assert.equal(fitProblem(dir, est, { free: 100 * GB, total }), undefined);
  const why = fitProblem(dir, est, { free: 20 * GB, total });
  assert.ok(why);
  assert.match(why!, /需要约 35GB/); // 30GB × 1.15 + 200MB
  assert.match(why!, /70000 个文件/);
  assert.match(why!, /C 盘只剩 20GB/);
  assert.match(why!, /腾出空间.*Awen 设置里把工作目录换到别的盘/);
  // 刚好放得下但会跌破兜底线：也不开工
  assert.ok(fitProblem(dir, est, { free: neededBytes(est.bytes) + 0.5 * GB, total }));
  // 读不到磁盘信息不拦
  assert.equal(fitProblem(dir, est, undefined), undefined);
  assert.equal(neededBytes(0), MARGIN_BYTES);
  assert.equal(driveLabel('D:\\Data\\wt'), 'D 盘');
  assert.match(driveLabel('/Users/a/.errand/wt/p/x'), /所在的盘/);
});

const spec = (b: string) => ({ mode: 'worktree' as const, branch: `errand/${b}` });

test('空间够：照常新建工作目录', async () => {
  const { project, main } = setup('ok');
  diskProbe.freeSpace = () => ({ free: 500 * GB, total: 1000 * GB, dev: 1 });
  try {
    const sid = '11111111-0000-0000-0000-000000000001';
    const w = await prepareWorkspace(project, sid, spec('ok'), false);
    assert.equal(w.cwd, worktreePath(project, sid));
    assert.ok(fs.existsSync(path.join(w.cwd, 'Assets', 'f0.bin')));
    assert.match(git(main, 'branch', '--list', 'errand/ok'), /errand\/ok/);
  } finally {
    restore();
  }
});

test('空间不够：不开工，报清楚原因；不建目录、不建分支、不留标记', async () => {
  const { project, main } = setup('full', 20, 1000);
  // 剩余比红线（100GB 的盘是 8GB）多一点：没低于红线，但建完会跌破红线
  diskProbe.freeSpace = () => ({ free: 8 * GB + 100 * MB, total: 100 * GB, dev: 1 });
  try {
    const sid = '22222222-0000-0000-0000-000000000002';
    const dir = worktreePath(project, sid);
    await assert.rejects(prepareWorkspace(project, sid, spec('full'), false), /需要约 .*只剩 8\.1GB.*没有开工/);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(creatingMarker(dir)), false);
    assert.equal(git(main, 'branch', '--list', 'errand/full'), '');
    assert.ok(!git(main, 'worktree', 'list').includes(dir));
  } finally {
    restore();
  }
});

test('半成品清理：检出途中失败（git worktree add 出错）删掉建了一半的目录、登记和新分支', async () => {
  const { project, main } = setup('half');
  diskProbe.freeSpace = () => ({ free: 500 * GB, total: 1000 * GB, dev: 1 });
  // post-checkout 钩子失败 → worktree add 在文件检出之后报错（模拟检出途中写满磁盘）
  const hook = path.join(main, '.git', 'hooks', 'post-checkout');
  fs.writeFileSync(hook, '#!/bin/sh\necho "No space left on device" >&2\nexit 1\n', { mode: 0o755 });
  try {
    const sid = '33333333-0000-0000-0000-000000000003';
    const dir = worktreePath(project, sid);
    await assert.rejects(prepareWorkspace(project, sid, spec('half'), false));
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(creatingMarker(dir)), false);
    assert.equal(git(main, 'branch', '--list', 'errand/half'), '');
    assert.ok(!git(main, 'worktree', 'list').includes(dir));
  } finally {
    fs.rmSync(hook, { force: true });
    restore();
  }
});

test('半成品清理：带被忽略文件时磁盘写满（ENOSPC）整个停下并清理，不留半截文件和工作目录', async () => {
  const { project, main } = setup('enospc');
  fs.writeFileSync(path.join(main, '.env'), 'A=1\n');
  diskProbe.freeSpace = () => ({ free: 500 * GB, total: 1000 * GB, dev: 1 });
  let partial = '';
  copyProbe.cp = (_src, dst) => {
    fs.writeFileSync(dst, 'A='); // 写了一半
    partial = dst;
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  try {
    const sid = '44444444-0000-0000-0000-000000000004';
    const dir = worktreePath(project, sid);
    await assert.rejects(prepareWorkspace(project, sid, spec('enospc'), false), /ENOSPC/);
    assert.ok(partial);
    assert.equal(fs.existsSync(partial), false);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(fs.existsSync(creatingMarker(dir)), false);
    assert.equal(git(main, 'branch', '--list', 'errand/enospc'), '');
  } finally {
    restore();
  }
});
