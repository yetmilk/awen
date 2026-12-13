// worktree 回收的安全条件：npx tsx --test src/reclaim.test.ts（在 agent 目录下）
// 用临时目录里的真 git 仓库（带远端）走一遍：只删已归档 + 干净 + 已合并已推送的，其余只报告。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReclaimItem, ReclaimSession } from '../../shared/protocol';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-reclaim-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { ioFailure, planReclaim, reclaimWorktrees, unsafeReasons, reclaimLogFile } = await import('./reclaim');
const { prepareWorkspace, worktreePath } = await import('./workspace');
const { diskProbe, diskSettings, setDiskSettings } = await import('./diskguard');

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

const base = { registered: true, running: false, dirty: 0, target: 'main', unmerged: 0 };
const archived: ReclaimSession = { sessionId: 's', projectId: 'p', archived: true, taskClosed: false };

test('安全条件：每一条不满足都不删', () => {
  assert.deepEqual(unsafeReasons({ ...base, session: archived }), []);
  assert.deepEqual(unsafeReasons({ ...base, session: { ...archived, archived: false, taskClosed: true } }), []);
  const cases: [Parameters<typeof unsafeReasons>[0], RegExp][] = [
    [{ ...base, session: { ...archived, archived: false } }, /没归档/],
    [{ ...base }, /找不到对应的会话/],
    [{ ...base, session: archived, registered: false }, /未知目录/],
    [{ ...base, session: archived, dirty: 3 }, /3 处未提交/],
    [{ ...base, session: archived, dirty: null }, /读不到 git 状态/],
    [{ ...base, session: archived, unmerged: 2 }, /2 个提交没合进 main/],
    [{ ...base, session: archived, unmerged: null }, /没法和 main 比较/],
    [{ ...base, session: archived, target: undefined }, /找不到主分支/],
    [{ ...base, session: archived, remoteMissing: true }, /没法确认已推送/],
    [{ ...base, session: archived, running: true }, /正在运行/],
    [{ ...base, session: { ...archived, busy: true } }, /正在运行/],
    [{ ...base, session: archived, locked: true }, /锁定/],
  ];
  for (const [f, re] of cases) assert.match(unsafeReasons(f).join('；'), re);
});

test('git 删不掉时：只有文件读写问题才兜底删目录', () => {
  assert.ok(ioFailure("error: failed to delete 'C:/x/Library/a.dll': Permission denied"));
  assert.ok(ioFailure('fatal: cannot remove: Filename too long'));
  assert.ok(ioFailure('error: unable to unlink old file: Directory not empty'));
  assert.ok(!ioFailure("fatal: working trees containing submodules cannot be moved or removed"));
  assert.ok(!ioFailure("fatal: '/x' contains modified or untracked files, use --force to delete it"));
  assert.ok(!ioFailure("fatal: cannot remove a locked working tree, lock reason: x"));
  assert.ok(!ioFailure('fatal: something else'));
});

test('上限：先回收符合条件的最旧者；剩下的不符合条件还超上限就告警', () => {
  const it = (n: number, safe: boolean, reasons: string[] = []): ReclaimItem => ({ projectId: 'p', path: `/wt/${n}`, safe, reasons, createdAt: n });
  const items = [it(3, true), it(1, true), it(2, false, ['有 1 处未提交的改动']), it(4, false, ['会话没归档、事项也没关闭']), it(5, false, ['会话没归档、事项也没关闭'])];
  const a = planReclaim(items, 5, () => 'P');
  assert.deepEqual(a.remove.map((x) => x.path), ['/wt/1', '/wt/3']);
  assert.deepEqual(a.warnings, []);
  const b = planReclaim(items, 2, () => 'P');
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /P：有 3 个 worktree 不符合回收条件，超过上限 2 个（其中 1 个有未提交的改动/);
  // 全都不符合：不删，只告警
  const c = planReclaim([it(1, false, ['x']), it(2, false, ['x'])], 1, () => 'P');
  assert.equal(c.remove.length, 0);
  assert.equal(c.warnings.length, 1);
});

test('真仓库：只删已归档、干净、已合并且已推送的；dry-run 不删；未知目录不碰', async () => {
  setDiskSettings(diskSettings(undefined, {}));
  const remote = path.join(tmp, 'remote.git');
  const main = path.join(tmp, 'proj');
  fs.mkdirSync(main);
  git(tmp, 'init', '-q', '--bare', remote);
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  git(main, 'remote', 'add', 'origin', remote);
  git(main, 'push', '-q', 'origin', 'main');
  const project = { id: 'p', name: '项目', path: main };
  const mk = async (sid: string) => (await prepareWorkspace(project, sid, { mode: 'worktree', branch: `errand/${sid}` }, false)).cwd;
  const clean = await mk('clean000');
  const dirty = await mk('dirty000');
  const ahead = await mk('ahead000');
  const open = await mk('open0000');
  const unpushed = await mk('unpushed');
  fs.writeFileSync(path.join(dirty, 'new.txt'), 'x');
  fs.writeFileSync(path.join(ahead, 'b.txt'), 'b');
  git(ahead, 'add', '.');
  git(ahead, 'commit', '-qm', 'work');
  // 合进了本地 main 但没推送：不算安全
  fs.writeFileSync(path.join(unpushed, 'c.txt'), 'c');
  git(unpushed, 'add', '.');
  git(unpushed, 'commit', '-qm', 'merged locally');
  git(main, 'merge', '-q', 'errand/unpushed');
  // 未知目录（不是 git 登记的 worktree）
  const stray = path.join(path.dirname(clean), 'strayxxx');
  fs.mkdirSync(stray);
  fs.writeFileSync(path.join(stray, 'keep.txt'), 'k');

  const sessions: ReclaimSession[] = ['clean000', 'dirty000', 'ahead000', 'unpushed'].map((id) => ({ sessionId: id, projectId: 'p', archived: true, taskClosed: false, base: 'main' }));
  sessions.push({ sessionId: 'open0000', projectId: 'p', archived: false, taskClosed: false, base: 'main' });

  const dry = await reclaimWorktrees([project], sessions, { dryRun: true, isRunning: () => false });
  const by = (r: typeof dry, p: string) => r.items.find((x) => x.path === p)!;
  assert.equal(by(dry, clean).safe, true);
  assert.equal(by(dry, dirty).safe, false);
  assert.match(by(dry, dirty).reasons.join(), /未提交/);
  assert.match(by(dry, ahead).reasons.join(), /没合进 main/);
  assert.match(by(dry, unpushed).reasons.join(), /没合进 main（或没推送）/);
  assert.match(by(dry, open).reasons.join(), /没归档/);
  assert.match(by(dry, stray).reasons.join(), /未知目录/);
  for (const d of [clean, dirty, ahead, open, unpushed, stray]) assert.ok(fs.existsSync(d), `dry-run 不该删 ${d}`);
  assert.ok(!fs.existsSync(reclaimLogFile()), 'dry-run 不写删除日志');

  // 正在运行的也不删
  const busyRun = await reclaimWorktrees([project], sessions, { dryRun: false, isRunning: (id) => id === 'clean000' });
  assert.equal(by(busyRun, clean).removed, undefined);
  assert.ok(fs.existsSync(clean));

  const closed: string[] = [];
  const real = await reclaimWorktrees([project], sessions, { dryRun: false, isRunning: () => false, beforeRemove: async (id) => void closed.push(id) });
  assert.equal(by(real, clean).removed, true);
  assert.deepEqual(closed, ['clean000']);
  assert.ok(!fs.existsSync(clean));
  for (const d of [dirty, ahead, open, unpushed, stray]) assert.ok(fs.existsSync(d), `不该删 ${d}`);
  assert.ok(fs.existsSync(path.join(dirty, 'new.txt')));
  // 分支保留；git 的登记也清掉了
  assert.equal(git(main, 'branch', '--list', 'errand/clean000'), 'errand/clean000');
  assert.ok(!git(main, 'worktree', 'list').includes('clean000'));
  const log = fs.readFileSync(reclaimLogFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const rec = log.find((x) => x.action === 'removed');
  assert.equal(rec.path, clean);
  assert.equal(rec.checks.dirty, 0);
  assert.equal(rec.checks.unmerged, 0);
  assert.match(rec.reason, /已归档/);

  // 自动回收：开着终端的不删；手动只删确认过的路径（only）
  const auto = await reclaimWorktrees([project], sessions, { dryRun: true, auto: true, isRunning: () => false, hasTerminal: (id) => id === 'ahead000' });
  assert.match(by(auto, ahead).reasons.join(), /开着终端/);
  // 删到一半留下的墓碑（git worktree move 之后进程没了）：下次真删时接着删完
  const t = await mk('tomb0000');
  git(main, 'worktree', 'move', t, t + '.reclaiming');
  const scanT = await reclaimWorktrees([project], sessions, { dryRun: true, isRunning: () => false });
  assert.ok(!scanT.items.some((x) => x.path.startsWith(t)), '墓碑不算 worktree');
  await reclaimWorktrees([project], sessions, { dryRun: false, isRunning: () => false, only: [] });
  assert.ok(!fs.existsSync(t + '.reclaiming'));
  assert.ok(!git(main, 'worktree', 'list').includes('tomb0000'));

  // 推送之后，合进 main 的那个也能删了
  git(main, 'push', '-q', 'origin', 'main');
  const after = await reclaimWorktrees([project], sessions, { dryRun: true, isRunning: () => false });
  assert.equal(by(after, unpushed).safe, true);

  const onlyRun = await reclaimWorktrees([project], sessions, { dryRun: false, isRunning: () => false, only: ['/not/this'] });
  assert.equal(by(onlyRun, unpushed).removed, undefined);
  assert.ok(fs.existsSync(unpushed));
  const onlyRun2 = await reclaimWorktrees([project], sessions, { dryRun: false, isRunning: () => false, only: [unpushed] });
  assert.equal(by(onlyRun2, unpushed).removed, true);
  assert.ok(!fs.existsSync(unpushed) && !fs.existsSync(unpushed + '.reclaiming'));

  // 远端不叫 origin：按主分支跟踪的远端算
  git(main, 'remote', 'rename', 'origin', 'up');
  git(main, 'branch', '-q', '--set-upstream-to=up/main', 'main');
  const up = await reclaimWorktrees([project], sessions, { dryRun: true, isRunning: () => false });
  assert.match(by(up, ahead).reasons.join(), /没合进 main/);
  assert.equal(by(up, dirty).unmerged, 0);
  git(main, 'remote', 'add', 'other', remote);
  git(main, 'branch', '-q', '--unset-upstream', 'main');
  git(main, 'update-ref', '-d', 'refs/remotes/up/main');
  const missing = await reclaimWorktrees([project], sessions, { dryRun: true, isRunning: () => false });
  assert.match(by(missing, dirty).reasons.join(), /远端没有 main/);

  // 盘快写满：先不建（不动任何文件、不留半成品），排队等；空间回来自动接着建，不拒绝
  const realProbe = { ...diskProbe };
  let low = true;
  let waits = 0;
  const notes: string[] = [];
  diskProbe.freeSpace = (d: string) => (low ? { free: 0.2 * 1024 ** 3, total: 500 * 1024 ** 3, dev: 1 } : realProbe.freeSpace(d));
  diskProbe.sleep = async () => {
    waits++;
    assert.ok(!fs.existsSync(worktreePath(project, 'nospace0')), '等的时候没有半成品');
    assert.equal(git(main, 'branch', '--list', 'errand/nospace0'), '');
    if (waits === 3) low = false;
  };
  try {
    const p = (await prepareWorkspace(project, 'nospace0', { mode: 'worktree', branch: 'errand/nospace0' }, false, { notify: (t) => notes.push(t) })).cwd;
    assert.equal(waits, 3);
    assert.ok(fs.existsSync(p));
    assert.match(notes[0], /排队中：磁盘快写满了.*自动回收.*不用处理/);
    assert.ok(notes.some((t) => /空间回来了/.test(t)));
    // 会话停了：不再等，抛出中止
    low = true;
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(prepareWorkspace(project, 'nospace1', { mode: 'worktree', branch: 'errand/nospace1' }, false, { signal: ac.signal }));
    assert.ok(!fs.existsSync(worktreePath(project, 'nospace1')));
  } finally {
    Object.assign(diskProbe, realProbe);
  }
  setDiskSettings(diskSettings(undefined, {}));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
