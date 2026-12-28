// worktree 池：npx tsx --test src/wtpool.test.ts（在 agent 目录下）
// 用临时目录里的真 git 仓库走一遍：回收进池、领取复用、并发领取、上限清理、失败退回老流程、重启恢复、预热和克隆缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceSpec } from '../../shared/protocol';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'errand-wtpool-')));
process.env.ERRAND_HOME = path.join(tmp, 'home');
for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 't';
for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 't@t';

const pool = await import('./wtpool');
const { prewarmMem } = await import('./wtpoolmem');
prewarmMem.read = async () => ({ total: 64 * 1024 ** 3, avail: 32 * 1024 ** 3 }); // 不看跑测试这台电脑的真实内存
const { prepareWorkspace, cleanupWorktree, worktreePath, creatingMarker } = await import('./workspace');
const { setDiskSettings, diskSettings, diskProbe } = await import('./diskguard');
setDiskSettings(diskSettings({}, {}));
diskProbe.freeSpace = () => ({ free: 1e15, total: 2e15, dev: 1 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

let seq = 0;
/** 新项目：一个提交，.gitignore 忽略 Library/ Temp/ .env；主目录里有 .env 和 Library */
function makeProject() {
  const id = `p${++seq}`;
  const dir = path.join(tmp, id);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'Library/\nTemp/\n.env\nnode_modules/\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.mkdirSync(path.join(dir, 'Library', 'Artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Library', 'Artifacts', 'big.bin'), 'cache-from-main');
  return { id, name: id, path: dir };
}
type P = ReturnType<typeof makeProject>;
const spec = (branch: string, extra: Partial<WorkspaceSpec> = {}): WorkspaceSpec => ({ mode: 'worktree', branch, copy: ['.env'], ...extra });
const sid = () => `s${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;

function setup(extra: Record<string, unknown> = {}) {
  pool.setPoolConfig({ slowFiles: 0, slowSec: 0, prewarm: 0, ...extra }, {});
  pool.setOccupiedCheck(async () => undefined);
  pool.setUnityOnMainCheck(async () => false);
}

async function newWorker(p: P, branch: string, notes: string[] = []) {
  const s = sid();
  const ws = await prepareWorkspace(p, s, spec(branch), false, { notify: (t) => notes.push(t) });
  return { s, ws, notes };
}

/** 建一个工人、让它在 Library / Temp 里留东西，然后归档（干净的会被放回池子） */
async function workerThenArchive(p: P, branch: string) {
  const { s, ws } = await newWorker(p, branch);
  fs.mkdirSync(path.join(ws.cwd, 'Library'), { recursive: true });
  fs.writeFileSync(path.join(ws.cwd, 'Library', 'imported.bin'), 'imported');
  fs.mkdirSync(path.join(ws.cwd, 'Temp'), { recursive: true });
  fs.writeFileSync(path.join(ws.cwd, 'Temp', 'junk'), 'x');
  const c = await cleanupWorktree(p, s, branch, 'main');
  return { s, ws, c };
}

const branchOf = (dir: string) => git(dir, 'symbolic-ref', '--short', '-q', 'HEAD');
const statusOf = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all');

test('回收进池：干净的归档 worktree 放回池子，留着 Library，清掉 Temp，分支照旧删掉 / 让出来', async () => {
  setup();
  const p = makeProject();
  const { ws, c } = await workerThenArchive(p, 'errand/a-1');
  assert.ok(!fs.existsSync(ws.cwd), '会话目录不在了');
  const list = pool.listEntries(p);
  assert.equal(list.length, 1);
  const e = list[0].dir;
  assert.ok(fs.existsSync(path.join(e, 'Library', 'imported.bin')), 'Library 留着');
  assert.ok(!fs.existsSync(path.join(e, 'Temp')), 'Temp 清掉了');
  assert.ok(!fs.existsSync(path.join(e, '.env')), '被忽略的 .env 清掉了');
  assert.throws(() => git(e, 'symbolic-ref', '-q', 'HEAD'), '池里的是游离 HEAD，不占分支');
  assert.equal(c.branchDeleted, true);
  assert.ok(fs.readFileSync(pool.poolLogFile(), 'utf8').includes('"recycled"'));
});

test('领取复用：新工人落在自己的分支、主目录当前提交、没有残留；Library 带过来，.env 重新复制', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/a-2');
  // 主目录又往前走了一个提交：复用的目录要切到最新
  fs.writeFileSync(path.join(p.path, 'b.txt'), 'b\n');
  git(p.path, 'add', '.');
  git(p.path, 'commit', '-qm', 'b');
  const head = git(p.path, 'rev-parse', 'HEAD');
  const { s, ws, notes } = await newWorker(p, 'errand/b-2');
  assert.equal(ws.cwd, worktreePath(p, s), '路径是会话固定的路径（重启后照旧接上）');
  assert.equal(ws.created, true);
  assert.ok(notes.some((n) => /复用/.test(n)), notes.join('|'));
  assert.ok(!notes.some((n) => /git worktree）/.test(n)), '没有走新建');
  assert.equal(branchOf(ws.cwd), 'errand/b-2');
  assert.equal(git(ws.cwd, 'rev-parse', 'HEAD'), head);
  assert.equal(statusOf(ws.cwd), '');
  assert.ok(fs.existsSync(path.join(ws.cwd, 'b.txt')));
  assert.ok(fs.existsSync(path.join(ws.cwd, 'Library', 'imported.bin')));
  assert.ok(!fs.existsSync(path.join(ws.cwd, 'Temp')));
  assert.equal(fs.readFileSync(path.join(ws.cwd, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(pool.listEntries(p).length, 0, '领走了');
  assert.ok(!fs.existsSync(creatingMarker(ws.cwd)));
  // 再准备一次（续聊 / 电脑端重启后）：照旧接着用这个目录
  const again = await prepareWorkspace(p, s, spec('errand/b-2'), true);
  assert.equal(again.cwd, ws.cwd);
  assert.equal(again.created, undefined);
});

test('有没提交的改动不回收：照旧存快照、删目录，池子不变；按快照重建时从池里领也能恢复改动', async () => {
  setup();
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/d-1');
  fs.writeFileSync(path.join(ws.cwd, 'a.txt'), 'changed\n');
  fs.writeFileSync(path.join(ws.cwd, 'new.txt'), 'n\n');
  const c = await cleanupWorktree(p, s, 'errand/d-1', 'main');
  assert.ok(c.restore, '存了快照');
  assert.equal(pool.listEntries(p).length, 0, '没放进池子');
  assert.ok(!fs.existsSync(ws.cwd));
  // 池里放一个干净的，再按快照重建
  await workerThenArchive(p, 'errand/d-2');
  assert.equal(pool.listEntries(p).length, 1);
  const notes: string[] = [];
  const re = await prepareWorkspace(p, s, spec('errand/d-1', { restore: c.restore }), true, { notify: (t) => notes.push(t) });
  assert.ok(notes.some((n) => /复用/.test(n)), notes.join('|'));
  assert.equal(re.rebuilt, true);
  assert.equal(branchOf(re.cwd), 'errand/d-1');
  assert.equal(fs.readFileSync(path.join(re.cwd, 'a.txt'), 'utf8'), 'changed\n');
  assert.ok(fs.existsSync(path.join(re.cwd, 'new.txt')));
});

test('有进程占着目录不回收（照旧删除流程）；真实进程的当前目录也认得出来', async () => {
  setup();
  const p = makeProject();
  pool.setOccupiedCheck(async () => 'Unity（pid 1）开着这个目录');
  const { ws } = await workerThenArchive(p, 'errand/o-1');
  assert.equal(pool.listEntries(p).length, 0);
  assert.ok(!fs.existsSync(ws.cwd));
  assert.match(fs.readFileSync(pool.poolLogFile(), 'utf8'), /recycle_skip.*Unity/);
  if (process.platform !== 'win32') {
    const d = fs.mkdtempSync(path.join(tmp, 'occ-'));
    const child = spawn('sleep', ['30'], { cwd: d, stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 300));
      assert.match((await pool.defaultOccupied(d)) ?? '', /进程/);
    } finally {
      child.kill();
    }
  }
});

test('已提交、没合并的分支保留；按分支重建时从池里领，落在分支原来的提交上', async () => {
  setup();
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/k-1');
  fs.writeFileSync(path.join(ws.cwd, 'k.txt'), 'k\n');
  git(ws.cwd, 'add', '.');
  git(ws.cwd, 'commit', '-qm', 'k');
  const tip = git(ws.cwd, 'rev-parse', 'HEAD');
  const c = await cleanupWorktree(p, s, 'errand/k-1', 'main');
  assert.equal(c.branchDeleted, false);
  assert.equal(c.unmerged, 1);
  assert.equal(pool.listEntries(p).length, 1, '干净的照样放回池子');
  assert.equal(git(p.path, 'rev-parse', 'refs/heads/errand/k-1'), tip, '分支还在');
  const re = await prepareWorkspace(p, s, spec('errand/k-1'), true);
  assert.equal(re.rebuilt, true);
  assert.equal(branchOf(re.cwd), 'errand/k-1');
  assert.equal(git(re.cwd, 'rev-parse', 'HEAD'), tip);
  assert.equal(statusOf(re.cwd), '');
});

test('并发领取：池里只有一个，两个工人同时开工，只有一个领到，另一个走新建；目录和分支互不串', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/c-0');
  assert.equal(pool.listEntries(p).length, 1);
  const [a, b] = await Promise.all([newWorker(p, 'errand/c-1'), newWorker(p, 'errand/c-2')]);
  const reused = [a, b].filter((x) => x.notes.some((n) => /复用/.test(n)));
  assert.equal(reused.length, 1);
  assert.notEqual(a.ws.cwd, b.ws.cwd);
  assert.equal(branchOf(a.ws.cwd), 'errand/c-1');
  assert.equal(branchOf(b.ws.cwd), 'errand/c-2');
  assert.equal(statusOf(a.ws.cwd), '');
  assert.equal(statusOf(b.ws.cwd), '');
});

test('锁被别的进程拿着的条目不领；过期的锁（进程没了）清掉重拿', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/l-0');
  const [e] = pool.listEntries(p);
  const root = pool.poolRoot(p);
  const release = pool.tryLock(root, e.id)!;
  assert.ok(release);
  assert.equal(pool.tryLock(root, e.id), undefined, '同一个锁拿不到第二次');
  const r = await pool.claimPooled(p, path.join(tmp, 'never'), { branch: 'errand/l-1', commit: git(p.path, 'rev-parse', 'HEAD') });
  assert.equal(r.ok, false);
  assert.equal(r.moved, undefined);
  release();
  fs.writeFileSync(path.join(root, `${e.id}.lock`), `999999 ${Date.now()}\n`);
  const again = pool.tryLock(root, e.id);
  assert.ok(again, '进程不在了的锁算过期');
  again!();
});

test('预热和领取不撞：正在准备的 .filling 拿着锁，不能被领、也不会被当残留删掉', async () => {
  setup();
  const p = makeProject();
  const root = pool.poolRoot(p);
  fs.mkdirSync(root, { recursive: true });
  const filling = path.join(root, 'abcdef01.filling');
  git(p.path, 'worktree', 'add', '--detach', filling, 'HEAD');
  const release = pool.tryLock(root, 'abcdef01')!;
  assert.equal(pool.listEntries(p).length, 0, '.filling 不能领');
  assert.equal(await pool.trimPool(p), 0);
  assert.ok(fs.existsSync(filling), '拿着锁的不删');
  release();
  assert.equal(await pool.trimPool(p), 1, '没人拿锁的 .filling 是上次的残留，删掉');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.existsSync(filling));
});

test('分支已被别的 worktree 检出：不领（条目留在池里），退回老流程', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/h-0');
  const other = path.join(tmp, `${p.id}-other`);
  git(p.path, 'worktree', 'add', '-q', '-b', 'errand/h-1', other, 'HEAD');
  const r = await pool.claimPooled(p, path.join(tmp, 'x-h'), { branch: 'errand/h-1', commit: git(p.path, 'rev-parse', 'HEAD') });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /已被/);
  assert.equal(pool.listEntries(p).length, 1);
});

test('领到后切不过去（提交不存在）：报 moved，prepareWorkspace 清理掉、删掉这次建的分支、退回新建', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/f-0');
  const dir = path.join(tmp, `${p.id}-bad`);
  const r = await pool.claimPooled(p, dir, { branch: 'errand/f-1', commit: '0123456789abcdef0123456789abcdef01234567' });
  assert.equal(r.ok, false);
  assert.equal(r.moved, true);
  // prepareWorkspace 的退回：池条目坏了（.git 被删）也能照样建好
  await workerThenArchive(p, 'errand/f-2');
  const [e] = pool.listEntries(p);
  fs.rmSync(path.join(e.dir, '.git'));
  const { ws, notes } = await newWorker(p, 'errand/f-3');
  assert.ok(notes.some((n) => /新建这个会话的工作目录/.test(n)), notes.join('|'));
  assert.equal(branchOf(ws.cwd), 'errand/f-3');
  assert.equal(statusOf(ws.cwd), '');
});

test('电脑端重启：领到一半留下 .creating 标记的，下次准备时清掉重建，落在分支上', async () => {
  setup();
  const p = makeProject();
  const s = sid();
  const dir = worktreePath(p, s);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'half'), 'x');
  fs.writeFileSync(creatingMarker(dir), 'pool\n');
  const ws = await prepareWorkspace(p, s, spec('errand/r-1'), false);
  assert.equal(branchOf(ws.cwd), 'errand/r-1');
  assert.ok(!fs.existsSync(path.join(ws.cwd, 'half')));
  assert.ok(!fs.existsSync(creatingMarker(dir)));
});

test('上限清理：超过个数从最旧的删；超过占用上限删；磁盘快写满全清；闲置太久删', async () => {
  setup({ maxIdle: 5 });
  const p = makeProject();
  // 先开 3 个再一起归档（边开边归档的话，后开的会把前一个领走）
  const ws3 = [];
  for (let i = 0; i < 3; i++) ws3.push(await newWorker(p, `errand/t-${i}`));
  for (let i = 0; i < 3; i++) await cleanupWorktree(p, ws3[i].s, `errand/t-${i}`, 'main');
  assert.equal(pool.listEntries(p).length, 3);
  setup({ maxIdle: 1 });
  assert.equal(await pool.trimPool(p), 2);
  assert.equal(pool.listEntries(p).length, 1);
  // 回收时池子满了：不放进来，照旧删（先开两个：第一个领走池里那个，池子空了）
  const x1 = await newWorker(p, 'errand/t-x1');
  const x2 = await newWorker(p, 'errand/t-x2');
  await cleanupWorktree(p, x1.s, 'errand/t-x1', 'main');
  assert.equal(pool.listEntries(p).length, 1);
  await cleanupWorktree(p, x2.s, 'errand/t-x2', 'main');
  assert.ok(!fs.existsSync(x2.ws.cwd));
  assert.equal(pool.listEntries(p).length, 1, '满了不再放进来');
  assert.match(fs.readFileSync(pool.poolLogFile(), 'utf8'), /池子满了/);
  // 占用上限（按 du 实际统计）
  setup({ maxIdle: 5, maxGB: 0 });
  assert.equal(await pool.trimPool(p, { resize: true }), 1);
  assert.equal(pool.listEntries(p).length, 0);
  setup({ maxIdle: 5 });
  await workerThenArchive(p, 'errand/t-y');
  assert.equal(await pool.trimPool(p, { critical: true }), 1);
  await workerThenArchive(p, 'errand/t-z');
  setup({ maxIdle: 5, maxIdleDays: 0 });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await pool.trimPool(p), 1);
  assert.ok((await pool.dirBytes(p.path)) > 0);
});

test('总开关关掉：不回收、不领取，和以前一样；已有的池条目清掉', async () => {
  setup();
  const p = makeProject();
  await workerThenArchive(p, 'errand/off-0');
  assert.equal(pool.listEntries(p).length, 1);
  pool.setPoolConfig({ slowFiles: 0, slowSec: 0 }, { ERRAND_WT_POOL: '0' });
  assert.equal(pool.poolSettings(p.id).enabled, false);
  const { notes, ws } = await newWorker(p, 'errand/off-1');
  assert.ok(notes.some((n) => /新建这个会话的工作目录/.test(n)));
  assert.equal(pool.listEntries(p).length, 1, '关着时不领');
  const { ws: w2 } = await workerThenArchive(p, 'errand/off-2');
  assert.ok(!fs.existsSync(w2.cwd));
  assert.equal(pool.listEntries(p).length, 1, '关着时不回收');
  assert.equal(await pool.trimPool(p), 1, '关着时清掉已有的');
  assert.ok(ws.cwd);
  pool.setPoolConfig({ projects: { [p.id]: { enabled: false } } }, {});
  assert.equal(pool.poolSettings(p.id).enabled, false, '可以按项目关');
  assert.equal(pool.poolSettings('other').enabled, true);
});

test('小项目不预热也不回收；慢项目（量过新建 ≥ 阈值）预热一个，Mac 上克隆主目录的 Library', async () => {
  pool.setPoolConfig({ prewarm: 1 }, {}); // 默认：20 秒 / 2 万个文件
  pool.setOccupiedCheck(async () => undefined);
  pool.setUnityOnMainCheck(async () => false);
  const small = makeProject();
  assert.equal(await pool.isSlowProject(small), false);
  assert.equal(await pool.prewarm(small), 0);
  const { ws } = await workerThenArchive(small, 'errand/sm-1');
  assert.ok(!fs.existsSync(ws.cwd));
  assert.equal(pool.listEntries(small).length, 0, '小项目照旧删除');

  const big = makeProject();
  pool.recordAddTime(big, 60_000);
  assert.equal(await pool.isSlowProject(big), true);
  assert.equal(await pool.prewarm(big), 1);
  const [e] = pool.listEntries(big);
  assert.ok(e);
  assert.throws(() => git(e.dir, 'symbolic-ref', '-q', 'HEAD'), '预热的是游离 HEAD');
  if (process.platform === 'darwin' && pool.canClone(path.join(big.path, 'Library'), pool.poolRoot(big))) {
    assert.equal(fs.readFileSync(path.join(e.dir, 'Library', 'Artifacts', 'big.bin'), 'utf8'), 'cache-from-main');
    assert.deepEqual(e.meta.caches, ['Library']);
  } else assert.ok(!fs.existsSync(path.join(e.dir, 'Library')), '不支持写时复制的盘不复制');
  assert.equal(await pool.prewarm(big), 0, '已经够了不再预热');
  // 主目录的 Unity 开着：不克隆
  const big2 = makeProject();
  pool.recordAddTime(big2, 60_000);
  pool.setUnityOnMainCheck(async () => true);
  assert.equal(await pool.prewarm(big2), 1);
  assert.ok(!fs.existsSync(path.join(pool.listEntries(big2)[0].dir, 'Library')));
  pool.recordAddTime(big2, 1000);
  assert.equal(await pool.isSlowProject(big2), false, '量过很快就不算慢项目');
});

test('配置：不合法的值忽略，保留目录规则不能带 .. 或 !', () => {
  pool.setPoolConfig({ maxIdle: -1, keep: ['Library', '../x', '!Temp', 'node_modules'], maxGB: 10 } as never, {});
  const s = pool.poolSettings('x');
  assert.equal(s.maxIdle, 2);
  assert.deepEqual(s.keep, ['Library', 'node_modules']);
  assert.equal(s.maxBytes, 10 * 1024 ** 3);
});

test('自动回收（reclaim.ts）：符合安全条件的放回池子而不是删掉；记 recycled', async () => {
  setup();
  const { reclaimWorktrees } = await import('./reclaim');
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/rc-1');
  const sessions = [{ sessionId: s, projectId: p.id, archived: true, taskClosed: false, branch: 'errand/rc-1', closedAt: Date.now() - 2 * 86_400_000, lastRunAt: Date.now() - 3 * 3600_000 }];
  const r = await reclaimWorktrees([p], sessions, { dryRun: false, auto: true, isRunning: () => false });
  const it = r.items.find((x) => x.sessionId === s);
  assert.equal(it?.removed, true, JSON.stringify(it));
  assert.ok(!fs.existsSync(ws.cwd));
  assert.equal(pool.listEntries(p).length, 1);
  assert.match(fs.readFileSync(path.join(process.env.ERRAND_HOME!, 'logs', 'worktree-reclaim.log'), 'utf8'), /"recycled"/);
});

test('磁盘快写满：不放回池子，直接删（腾空间）', async () => {
  setup();
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/full-1');
  const orig = diskProbe.freeSpace;
  diskProbe.freeSpace = () => ({ free: 1, total: 2e12, dev: 1 });
  try {
    await cleanupWorktree(p, s, 'errand/full-1', 'main');
    assert.ok(!fs.existsSync(ws.cwd));
    assert.equal(pool.listEntries(p).length, 0);
  } finally {
    diskProbe.freeSpace = orig;
  }
});

test('查完到移走之间又写了东西：移回原处，照旧存快照，不清掉工人的改动', async () => {
  setup();
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/race-1');
  pool.setOccupiedCheck(async (d) => {
    fs.writeFileSync(path.join(d, 'late.txt'), 'late\n'); // 模拟检查期间工人又写了文件
    return undefined;
  });
  const c = await cleanupWorktree(p, s, 'errand/race-1', 'main');
  assert.equal(pool.listEntries(p).length, 0);
  assert.ok(c.restore, '改动存成了快照');
  assert.equal(git(p.path, 'show', `${c.restore}:late.txt`), 'late');
  assert.match(fs.readFileSync(pool.poolLogFile(), 'utf8'), /已移回/);
});

test('回收到一半中断（.filling 还占着会话分支）：继续聊时先让出分支，照旧在分支上接着干', async () => {
  setup();
  const p = makeProject();
  const { s, ws } = await newWorker(p, 'errand/int-1');
  fs.writeFileSync(path.join(ws.cwd, 'k.txt'), 'k\n');
  git(ws.cwd, 'add', '.');
  git(ws.cwd, 'commit', '-qm', 'k');
  const tip = git(ws.cwd, 'rev-parse', 'HEAD');
  const root = pool.poolRoot(p);
  fs.mkdirSync(root, { recursive: true });
  git(p.path, 'worktree', 'move', ws.cwd, path.join(root, 'deadbee1.filling')); // 模拟：移走后、detach 前电脑端被重启
  const re = await prepareWorkspace(p, s, spec('errand/int-1'), true);
  assert.equal(branchOf(re.cwd), 'errand/int-1');
  assert.equal(git(re.cwd, 'rev-parse', 'HEAD'), tip);
});

test('同一项目同时触发两次预热：只建一个', async () => {
  pool.setPoolConfig({ prewarm: 1, cloneCaches: false }, {});
  const p = makeProject();
  pool.recordAddTime(p, 60_000);
  const [a, b] = await Promise.all([pool.prewarm(p), pool.prewarm(p)]);
  assert.equal(a + b, 1);
  assert.equal(pool.listEntries(p).length, 1);
});
