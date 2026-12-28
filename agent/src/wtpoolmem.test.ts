// 预热让着内存、整机同时只跑一个：npx tsx --test src/wtpoolmem.test.ts（在 agent 目录下）。真 git 仓库，内存读数是假的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'errand-wtpoolmem-')));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const pool = await import('./wtpool');
const { prewarmMem, startLine, stopLine } = await import('./wtpoolmem');
const { setDiskSettings, diskSettings, diskProbe } = await import('./diskguard');
setDiskSettings(diskSettings({}, {}));
diskProbe.freeSpace = () => ({ free: 1e15, total: 2e15, dev: 1 });
pool.setPoolConfig({ prewarm: 1, cloneCaches: false }, {});

const GB = 1024 ** 3;
const mem = (avail: number) => async () => ({ total: 16 * GB, avail: avail * GB });
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
let seq = 0;
/** slow：检出时卡住（smudge 过滤器睡 20 秒，这时 git 还锁着这个 worktree），好在途中让内存见底 */
function project(slow = false) {
  const id = `m${++seq}`;
  const dir = path.join(tmp, id);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  if (slow) fs.writeFileSync(path.join(dir, '.gitattributes'), 'a.txt filter=slow\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  if (slow) git(dir, 'config', 'filter.slow.smudge', 'sleep 20; cat');
  const p = { id, name: id, path: dir };
  pool.recordAddTime(p, 60_000);
  return p;
}
const left = (p: { id: string; name: string; path: string }) => fs.readdirSync(pool.poolRoot(p)).filter((n) => !n.startsWith('.'));
const logs = () => fs.readFileSync(pool.poolLogFile(), 'utf8');

test('线：16GB 的机器 4.5GB 以上才开始，低于 1GB 停', () => {
  assert.equal(startLine(16 * GB), 4.5 * GB);
  assert.equal(stopLine(16 * GB), 1 * GB);
});

test('内存不宽裕：不预热、不留东西；内存够了照常；读不到内存不拦', async () => {
  const p = project();
  prewarmMem.read = mem(3);
  assert.equal(await pool.prewarm(p), 0);
  assert.deepEqual(left(p), []);
  assert.match(logs(), /prewarm_skipped.*内存不宽裕/);
  prewarmMem.read = mem(8);
  assert.equal(await pool.prewarm(p), 1);
  const q = project();
  prewarmMem.read = async () => {
    throw new Error('x');
  };
  assert.equal(await pool.prewarm(q), 1);
});

test('途中内存见底：停掉 git、清掉半成品，半小时内整机都不再试', async () => {
  const p = project(true);
  prewarmMem.pollMs = 100;
  let n = 0;
  prewarmMem.read = async () => ({ total: 16 * GB, avail: (n++ < 3 ? 8 : 0.5) * GB });
  const t0 = Date.now();
  assert.equal(await pool.prewarm(p), 0);
  assert.ok(Date.now() - t0 < 15_000, '没等 git 自己跑完');
  assert.deepEqual(left(p), []);
  assert.equal(git(p.path, 'worktree', 'list').split('\n').length, 1, '登记也清了');
  assert.match(logs(), /prewarm_stopped.*内存快见底/);
  prewarmMem.read = mem(8);
  assert.equal(await pool.prewarm(p), 0, '冷却中');
  const other = project();
  assert.equal(await pool.prewarm(other), 0, '别的项目也等');
  const flag = path.join(path.dirname(pool.poolRoot(p)), 'prewarm.paused');
  const old = new Date(Date.now() - 31 * 60_000);
  fs.utimesSync(flag, old, old);
  assert.equal(await pool.prewarm(other), 1, '过了半小时照常');
});

test('整机同时只跑一个：别的项目不叠着跑；别的进程占着锁也不跑；定期维护时每个项目都轮得到', async () => {
  prewarmMem.read = mem(8);
  const a = project();
  const b = project();
  assert.deepEqual(await Promise.all([pool.prewarm(a), pool.prewarm(b)]), [1, 0]);
  const release = pool.tryLock(path.dirname(pool.poolRoot(b)), 'prewarm')!; // 相当于另一个进程正在预热
  assert.equal(await pool.prewarm(b), 0);
  release();
  const c = project();
  await pool.poolTick([a, b, c], 'ok');
  for (let i = 0; i < 100 && !(pool.listEntries(b).length && pool.listEntries(c).length); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(pool.listEntries(b).length, 1);
  assert.equal(pool.listEntries(c).length, 1);
});

test('空的锁文件（写到一半断电）过几秒算过期，不会永远不预热', async () => {
  prewarmMem.read = mem(8);
  const p = project();
  const f = path.join(path.dirname(pool.poolRoot(p)), 'prewarm.lock');
  fs.writeFileSync(f, '');
  assert.equal(await pool.prewarm(p), 0, '刚写的可能是别人正在写，不抢');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(f, old, old);
  assert.equal(await pool.prewarm(p), 1);
  assert.ok(!fs.existsSync(f));
});
