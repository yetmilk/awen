// 工作目录收起：npx tsx --test src/reclaim.test.ts（在 agent 目录下）
// 判断（blockReasons / planStow）用构造的数据；收起本身用临时目录里的真 git 仓库（带远端）走一遍：
// 有改动、没合并的也能收（存快照、留分支），继续时按分支重建并恢复改动；运行中 / 保留 / 合并中 / 大文件 / 未知目录不碰。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReclaimSession } from '../../shared/protocol';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-reclaim-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { ioFailure, planStow, blockReasons, reclaimWorktrees, reclaimLogFile, pinSession, pendingStowed, readLedger, MAX_UNTRACKED_BYTES } = await import('./reclaim');
type PlanItem = Parameters<typeof planStow>[0][number];
const { prepareWorkspace, worktreePath } = await import('./workspace');
const { diskProbe, diskSettings, setDiskSettings } = await import('./diskguard');

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

const base = { registered: true, running: false, dirty: 0, target: 'main', unmerged: 0 };
const archived: ReclaimSession = { sessionId: 's', projectId: 'p', archived: true, taskClosed: false };
const H = 3600_000;
const D = 24 * H;

test('硬性豁免：改动、没合并不再拦；运行中、Unity、合并中、大文件、未知目录拦', () => {
  assert.deepEqual(blockReasons({ ...base, session: archived }), []);
  // 以前拦的：有改动、没合并、没推送、找不到主分支，现在都能收（存快照、留分支）
  assert.deepEqual(blockReasons({ ...base, session: archived, dirty: 3, unmerged: 2, remoteMissing: true }), []);
  assert.deepEqual(blockReasons({ ...base, session: archived, target: undefined, unmerged: null }), []);
  const cases: [Parameters<typeof blockReasons>[0], RegExp][] = [
    [{ ...base }, /找不到对应的会话/],
    [{ ...base, session: archived, registered: false }, /未知目录/],
    [{ ...base, session: archived, dirty: null }, /读不到 git 状态/],
    [{ ...base, session: archived, running: true }, /正在运行/],
    [{ ...base, session: { ...archived, busy: true } }, /正在运行/],
    [{ ...base, session: archived, locked: true }, /锁定/],
    [{ ...base, session: archived, terminal: true }, /开着终端/],
    [{ ...base, session: archived, unity: true }, /Unity/],
    [{ ...base, session: archived, pinned: true }, /保留/],
    [{ ...base, session: archived, merging: true }, /合并或变基/],
    [{ ...base, session: archived, untrackedBytes: MAX_UNTRACKED_BYTES + 1 }, /没进 git 的文件/],
  ];
  for (const [f, re] of cases) assert.match(blockReasons(f).join('；'), re);
  // 手动收起：开着终端（会先关）和保留的照收；运行中、Unity 照样不收
  assert.deepEqual(blockReasons({ ...base, session: archived, terminal: true, pinned: true }, { manual: true }), []);
  assert.match(blockReasons({ ...base, session: archived, unity: true }, { manual: true }).join(), /Unity/);
});

test('计划：关闭满 1 天 / 闲置满 14 天收；超个数从闲置最久的收；空间紧张按已关闭→闲置最久收到够', () => {
  const now = 100 * D;
  const it = (n: string, o: Partial<PlanItem> = {}): PlanItem => ({ projectId: 'p', path: `/wt/${n}`, sessionId: n, title: n, safe: true, reasons: [], lastRunAt: now - 5 * H, bytes: 10 * 1024 ** 3, ...o });
  const ctx = { now, closeMs: D, idleMs: 14 * D, limit: 5, auto: true, pressure: 'ok' as const, need: 0 };
  const items = [
    it('closedOld', { closed: true, closedAt: now - 2 * D }),
    it('closedNew', { closed: true, closedAt: now - 3 * H }),
    it('idle20', { lastRunAt: now - 20 * D }),
    it('idle3', { lastRunAt: now - 3 * D }),
    it('recent', { lastRunAt: now - 10 * 60_000 }),
    it('run', { reasons: ['正在运行'] }),
    it('merge', { reasons: ['正在合并或变基（有冲突没解决），存快照会丢冲突信息，要你先处理'] }),
  ];
  const a = planStow(items, ctx, () => 'P');
  assert.deepEqual(a.remove.map((x) => x.sessionId), ['closedOld', 'idle20']);
  const by = (id: string) => items.find((x) => x.sessionId === id)!;
  assert.match(by('closedOld').why!, /事项关闭满 1 天/);
  assert.match(by('idle20').why!, /闲置 20 天/);
  assert.equal(by('closedNew').plan, 'later');
  assert.match(by('closedNew').planText!, /约 21 小时后收起/);
  assert.match(by('idle3').planText!, /还差 11 天/);
  assert.equal(by('recent').plan, 'later');
  assert.match(by('recent').planText!, /2 小时内不碰/);
  assert.equal(by('run').plan, 'never');
  assert.equal(by('merge').plan, 'block');
  assert.deepEqual(a.warnings, []);

  // 每项目上限 3：7 个里收掉 2 个到期的还剩 5 个，再从闲置最久的能收的收（idle3、closedNew），剩下的被拦 / 刚跑过就告警
  const items2 = items.map((x) => ({ ...x, plan: undefined, planText: undefined, why: undefined }));
  const b = planStow(items2, { ...ctx, limit: 3 }, () => 'P');
  assert.deepEqual(b.remove.map((x) => x.sessionId), ['closedOld', 'idle20', 'idle3', 'closedNew']);
  assert.match(items2.find((x) => x.sessionId === 'idle3')!.why!, /超过每个项目 3 个/);
  assert.equal(b.warnings.length, 0);
  const c = planStow(items.map((x) => ({ ...x, plan: undefined })), { ...ctx, limit: 1 }, () => 'P');
  assert.match(c.warnings[0], /P：留着 3 个工作目录，超过上限 1 个/);

  // 自动收起关着：平时不收；空间紧张时按“已关闭 → 闲置最久”收到够为止
  const items3 = () => items.map((x) => ({ ...x, plan: undefined, planText: undefined, why: undefined }));
  assert.equal(planStow(items3(), { ...ctx, auto: false }, () => 'P').remove.length, 0);
  const d = planStow(items3(), { ...ctx, auto: false, pressure: 'warn', need: 15 * 1024 ** 3 }, () => 'P');
  assert.deepEqual(d.remove.map((x) => x.sessionId), ['closedOld', 'closedNew']);
  assert.match(d.remove[0].why!, /空间紧张/);
  // 红线：闲置 2 小时以上的都能收，刚跑过的仍不碰
  const e = planStow(items3(), { ...ctx, auto: false, pressure: 'critical', need: 1e15 }, () => 'P');
  assert.deepEqual(e.remove.map((x) => x.sessionId).sort(), ['closedNew', 'closedOld', 'idle20', 'idle3']);
  assert.match(e.remove[0].why!, /低于红线/);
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

test('真仓库：关闭的（有改动 / 没合并也行）存快照收起、分支留着，继续时恢复；开着的、运行中、保留、合并中、大文件、未知目录不碰', async () => {
  // 上限放宽：这里只测“关闭 / 闲置”和豁免（超个数在上面的计划测试里）
  setDiskSettings(diskSettings({ maxWorktreesPerProject: 50 }, {}));
  const remote = path.join(tmp, 'remote.git');
  const main = path.join(tmp, 'proj');
  fs.mkdirSync(main);
  git(tmp, 'init', '-q', '--bare', remote);
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(main, '.gitignore'), 'big.bin\n');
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
  const busy = await mk('busy0000');
  const pinned = await mk('pinned00');
  const merging = await mk('merge000');
  const big = await mk('big00000');
  fs.writeFileSync(path.join(dirty, 'new.txt'), 'x');
  fs.writeFileSync(path.join(dirty, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(dirty, 'big.bin'), 'ignored, goes away');
  fs.writeFileSync(path.join(ahead, 'b.txt'), 'b');
  git(ahead, 'add', '.');
  git(ahead, 'commit', '-qm', 'work');
  fs.writeFileSync(path.join(busy, 'w.txt'), 'w');
  // 合并冲突进行中
  fs.writeFileSync(path.join(merging, 'a.txt'), 'mine\n');
  git(merging, 'commit', '-qam', 'mine');
  git(main, 'checkout', '-qb', 'other');
  fs.writeFileSync(path.join(main, 'a.txt'), 'theirs\n');
  git(main, 'commit', '-qam', 'theirs');
  git(main, 'checkout', '-q', 'main');
  try {
    git(merging, 'merge', 'other');
  } catch {}
  assert.ok(fs.existsSync(path.join(main, '.git', 'worktrees', 'merge000', 'MERGE_HEAD')));
  // 没进 git 的大文件（稀疏文件，不真占盘）
  fs.closeSync(fs.openSync(path.join(big, 'huge.dat'), 'w'));
  fs.truncateSync(path.join(big, 'huge.dat'), MAX_UNTRACKED_BYTES + 1024);
  // 未知目录（不是 git 登记的 worktree）
  const stray = path.join(path.dirname(clean), 'strayxxx');
  fs.mkdirSync(stray);
  fs.writeFileSync(path.join(stray, 'keep.txt'), 'k');

  const now = Date.now();
  const closed = (id: string): ReclaimSession => ({ sessionId: id, projectId: 'p', archived: false, taskClosed: true, closedAt: now - 2 * D, lastRunAt: now - 2 * D, base: 'main', branch: `errand/${id}` });
  const sessions: ReclaimSession[] = ['clean000', 'dirty000', 'ahead000', 'busy0000', 'pinned00', 'merge000', 'big00000'].map(closed);
  sessions.push({ sessionId: 'open0000', projectId: 'p', archived: false, taskClosed: false, lastRunAt: now - 3 * H, base: 'main' });
  pinSession('pinned00', true);
  const opts = { isRunning: (id: string) => id === 'busy0000', unityDirs: [] };

  const dry = await reclaimWorktrees([project], sessions, { dryRun: true, auto: true, ...opts });
  const by = (r: typeof dry, p: string) => r.items.find((x) => x.path === p)!;
  for (const d of [clean, dirty, ahead]) assert.equal(by(dry, d).plan, 'soon', d);
  assert.match(by(dry, dirty).planText!, /事项关闭满 1 天/);
  assert.equal(by(dry, dirty).dirty, 2);
  assert.equal(by(dry, ahead).unmerged, 1);
  assert.equal(by(dry, open).plan, 'later');
  assert.match(by(dry, open).planText!, /闲置满 14 天后收起/);
  assert.match(by(dry, busy).planText!, /正在运行/);
  assert.match(by(dry, pinned).planText!, /保留/);
  assert.equal(by(dry, merging).plan, 'block');
  assert.equal(by(dry, big).plan, 'block');
  assert.match(by(dry, stray).reasons.join(), /未知目录/);
  for (const d of [clean, dirty, ahead, open, busy, pinned, merging, big, stray]) assert.ok(fs.existsSync(d), `dry-run 不该删 ${d}`);
  assert.ok(!fs.existsSync(reclaimLogFile()), 'dry-run 不写日志');

  const real = await reclaimWorktrees([project], sessions, { dryRun: false, auto: true, ...opts });
  for (const d of [clean, dirty, ahead]) {
    assert.equal(by(real, d).removed, true, d);
    assert.ok(!fs.existsSync(d) && !fs.existsSync(d + '.reclaiming'), `该收起 ${d}`);
  }
  for (const d of [open, busy, pinned, merging, big, stray]) assert.ok(fs.existsSync(d), `不该删 ${d}`);
  assert.ok(fs.existsSync(path.join(busy, 'w.txt')));
  // 有改动的存了快照（引用在），分支都留着，提交没丢
  const snap = by(real, dirty).snapshot!;
  assert.match(snap, /^[0-9a-f]{40}$/);
  assert.equal(git(main, 'rev-parse', `refs/remote-claude/snapshots/${snap}`), snap);
  assert.equal(by(real, clean).snapshot, undefined);
  for (const id of ['clean000', 'dirty000', 'ahead000']) assert.equal(git(main, 'branch', '--list', `errand/${id}`), `errand/${id}`);
  assert.equal(git(main, 'log', '-1', '--format=%s', 'errand/ahead000'), 'work');
  assert.ok(!git(main, 'worktree', 'list').includes('dirty000'));
  // 日志、账本
  const log = fs.readFileSync(reclaimLogFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const rec = log.find((x) => x.action === 'removed' && x.session === 'dirty000');
  assert.equal(rec.snapshot, snap);
  assert.match(rec.reason, /事项关闭满 1 天/);
  assert.equal(readLedger().find((r) => r.sessionId === 'dirty000')!.snapshot, snap);
  assert.ok(real.stowed!.some((x) => x.sessionId === 'dirty000' && x.snapshot === snap));
  // relay 还没记上（removed 没标）：补发；记上了就不再发
  const pend = pendingStowed(sessions);
  assert.deepEqual(pend.map((x) => x.sessionId).sort(), ['ahead000', 'clean000', 'dirty000']);
  assert.equal(pend.find((x) => x.sessionId === 'dirty000')!.snapshot, snap);
  assert.deepEqual(pendingStowed(sessions.map((x) => ({ ...x, removed: true, ...(x.sessionId === 'dirty000' ? { restore: snap } : {}) }))), []);
  assert.deepEqual(pendingStowed(sessions.map((x) => ({ ...x, removed: true, restore: 'old' }))).map((x) => x.sessionId), ['dirty000']);

  // 继续这个会话：按分支重建，没提交的改动放回来（被忽略的文件不在了）
  const back = (await prepareWorkspace(project, 'dirty000', { mode: 'worktree', branch: 'errand/dirty000', restore: snap }, true)).cwd;
  assert.equal(back, dirty);
  assert.equal(fs.readFileSync(path.join(back, 'new.txt'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(back, 'a.txt'), 'utf8'), 'changed\n');
  assert.ok(!fs.existsSync(path.join(back, 'big.bin')));
  const back2 = (await prepareWorkspace(project, 'ahead000', { mode: 'worktree', branch: 'errand/ahead000' }, true)).cwd;
  assert.equal(fs.readFileSync(path.join(back2, 'b.txt'), 'utf8'), 'b');

  // 手动收起：没关闭的、保留的也能收（开着终端的先关掉）；运行中、合并中照样不收
  const closedTerm: string[] = [];
  const man = await reclaimWorktrees([project], sessions, {
    dryRun: false,
    force: true,
    only: [open, pinned, busy, merging],
    hasTerminal: (id) => id === 'open0000',
    beforeRemove: async (id) => void closedTerm.push(id),
    ...opts,
  });
  assert.equal(by(man, open).removed, true);
  assert.equal(by(man, pinned).removed, true);
  assert.equal(by(man, busy).removed, undefined);
  assert.equal(by(man, merging).removed, undefined);
  assert.deepEqual(closedTerm.sort(), ['open0000', 'pinned00']);
  assert.ok(fs.existsSync(busy) && fs.existsSync(merging));
  assert.match(readLedger().find((r) => r.sessionId === 'open0000')!.why!, /手动/);

  // 自动：开着终端、Unity 正打开的不碰
  const t1 = await mk('term0000');
  const s2 = [...sessions, closed('term0000')];
  const auto = await reclaimWorktrees([project], s2, { dryRun: true, auto: true, isRunning: () => false, hasTerminal: (id) => id === 'term0000', unityDirs: [big] });
  assert.match(by(auto, t1).reasons.join(), /开着终端/);
  assert.match(by(auto, big).reasons.join(), /Unity/);

  // 删到一半留下的墓碑（git worktree move 之后进程没了）：下次真删时接着删完
  const t = await mk('tomb0000');
  git(main, 'worktree', 'move', t, t + '.reclaiming');
  const scanT = await reclaimWorktrees([project], s2, { dryRun: true, ...opts });
  assert.ok(!scanT.items.some((x) => x.path.startsWith(t)), '墓碑不算 worktree');
  await reclaimWorktrees([project], s2, { dryRun: false, ...opts, only: [] });
  assert.ok(!fs.existsSync(t + '.reclaiming'));
  assert.ok(!git(main, 'worktree', 'list').includes('tomb0000'));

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
    assert.match(notes[0], /排队中：磁盘快写满了.*收起闲置的工作目录.*不用处理/);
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
