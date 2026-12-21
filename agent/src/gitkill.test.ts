// 被打断的 git worktree add 不能留下孤儿 git 继续写文件（12-15 LAPTOP-K4D2CFPH：超时只杀了父进程，
// 它拉起的 git reset --hard 继续检出、占着目录，之后删半成品报 EPERM）。在 Mac / Linux 上用真 git 复现。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitRun } from './git';
import { IdleWatch, countEntries } from './idlewatch';
import { findDirHolders, removeDirHard } from './dirlock';

const posix = process.platform !== 'win32';
let tmp: string;
let main: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-gitkill-')));
  main = path.join(tmp, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  // 4 万个小文件：检出要一两秒，够在中途打断
  for (let i = 0; i < 400; i++) {
    const d = path.join(main, `d${i}`);
    fs.mkdirSync(d);
    for (let j = 0; j < 100; j++) fs.writeFileSync(path.join(d, `f${j}.txt`), `${'x'.repeat(1500)}${i * j}`);
  }
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
});

after(async () => {
  for (const d of fs.readdirSync(tmp)) if (d.startsWith('wt')) await removeDirHard(path.join(tmp, d)).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 一段时间里目录里的文件数还在不在涨（有没有孤儿 git 在写） */
async function stillGrowing(dir: string, ms = 1000) {
  const a = await countEntries(dir);
  await sleep(ms);
  const b = await countEntries(dir);
  return b > a;
}

test('对照：只杀 git worktree add 父进程（旧做法），它拉起的 git reset --hard 成孤儿接着检出', { skip: !posix }, async () => {
  const dir = path.join(tmp, 'wt-old');
  const child = execFile('git', ['worktree', 'add', '-b', 'old', dir, 'HEAD'], { cwd: main });
  await sleep(150);
  child.kill('SIGKILL');
  await sleep(100);
  const holders = await findDirHolders(dir);
  assert.ok(holders.some((h) => /reset|checkout/.test(h.cmd)), JSON.stringify(holders));
  // 删半成品：先结束这个孤儿再删，删完不会被写回来
  await removeDirHard(dir);
  assert.equal(fs.existsSync(dir), false);
  await sleep(800);
  assert.equal(fs.existsSync(dir), false, '删完没有被孤儿 git 写回来');
  assert.deepEqual(await findDirHolders(dir), []);
});

test('gitRun 被取消：整棵进程树一起杀掉，没有孤儿 git 继续写文件', { skip: !posix }, async () => {
  const dir = path.join(tmp, 'wt-new');
  const ac = new AbortController();
  const p = gitRun(main, ['worktree', 'add', '-b', 'new1', dir, 'HEAD'], undefined, { signal: ac.signal });
  await sleep(150);
  assert.ok((await findDirHolders(dir)).length > 0, '打断时检出还在进行（不然测不出东西）');
  const t0 = Date.now();
  ac.abort(new Error('测试：停止'));
  await assert.rejects(p, /测试：停止/);
  assert.ok(Date.now() - t0 < 2000, `整棵树都死了，输出管道马上关上（${Date.now() - t0}ms；只杀父进程的话要等 5 秒兜底）`);
  await sleep(300);
  assert.deepEqual(await findDirHolders(dir), [], '没有进程还占着这个目录');
  assert.equal(await stillGrowing(dir), false, '文件数不再增加');
});

test('gitRun 超时（timeoutMs）同样杀整棵树', { skip: !posix }, async () => {
  const dir = path.join(tmp, 'wt-timeout');
  await assert.rejects(gitRun(main, ['worktree', 'add', '-b', 'new2', dir, 'HEAD'], undefined, { timeoutMs: 150 }), /超过/);
  await sleep(300);
  assert.deepEqual(await findDirHolders(dir), []);
  assert.equal(await stillGrowing(dir), false);
});

test('gitRun idleMs：一直没输出、探针也不变就判卡住，报“没有进展”', async () => {
  // git cat-file --batch 等 stdin，不输出任何东西
  const t0 = Date.now();
  await assert.rejects(
    gitRun(main, ['cat-file', '--batch'], undefined, { idleMs: 300, progressEveryMs: 50, progress: () => 1 }),
    /没有进展/,
  );
  assert.ok(Date.now() - t0 < 10_000);
});

test('gitRun idleMs：探针一直在涨就不杀（大工程慢慢检出）', async () => {
  let n = 0;
  let progressed = 0;
  const ac = new AbortController();
  const p = gitRun(main, ['cat-file', '--batch'], undefined, { signal: ac.signal, idleMs: 200, progressEveryMs: 40, progress: () => ++n, onProgress: () => progressed++ });
  await sleep(700);
  ac.abort(new Error('测试结束'));
  await assert.rejects(p, /测试结束/, '一直有进展，到这时还没被判卡住');
  assert.ok(progressed >= 5);
});

test('IdleWatch：没进展累计到上限才判卡住；有进展清零；睡眠的时间只按两个间隔算', async () => {
  let now = 0;
  const timers: (() => void)[] = [];
  let value = 0;
  let idle = 0;
  let prog = 0;
  const w = new IdleWatch({
    idleMs: 10 * 60_000,
    everyMs: 60_000,
    probe: () => value,
    onIdle: () => idle++,
    onProgress: () => prog++,
    now: () => now,
    setTimer: (fn) => (timers.push(fn), timers.length),
    clearTimer: () => {},
  });
  const step = async (ms: number) => {
    now += ms;
    await w.tick();
  };
  await sleep(0); // 基准值
  for (let i = 0; i < 5; i++) await step(60_000);
  assert.equal(w.idle, 5 * 60_000);
  value++;
  await step(60_000);
  assert.equal(w.idle, 0);
  assert.equal(prog, 1);
  // 合盖睡了 8 小时：只记 2 分钟
  await step(8 * 3600_000);
  assert.equal(w.idle, 2 * 60_000);
  assert.equal(idle, 0, '睡醒不会立刻判卡住');
  w.bump();
  await step(60_000);
  assert.equal(w.idle, 0, 'bump 也算进展');
  for (let i = 0; i < 10; i++) await step(60_000);
  assert.equal(idle, 1, '醒着连续 10 分钟没进展才判卡住');
  w.stop();
});

test('removeDirHard：EPERM 先结束占用进程再带退避重试；一直删不掉报清楚的原因', async () => {
  const dir = path.join(tmp, 'wt-lock');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a'), 'x');
  let calls = 0;
  let kills = 0;
  const holders = [{ pid: 999999, cmd: 'git reset --hard', why: 'orphan' as const }];
  await removeDirHard(dir, {
    baseDelayMs: 1,
    findHolders: async () => holders,
    kill: async () => void kills++,
    rm: async (d) => {
      if (++calls < 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      fs.rmSync(d, { recursive: true, force: true });
    },
  });
  assert.equal(fs.existsSync(dir), false);
  assert.ok(kills >= 2, '删之前和每次失败后都找一遍占用进程');

  fs.mkdirSync(dir, { recursive: true });
  await assert.rejects(
    removeDirHard(dir, { attempts: 2, baseDelayMs: 1, findHolders: async () => [], kill: async () => {}, rm: async () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } }),
    (err: Error & { code?: string }) => /有进程占着 .*wt-lock（EBUSY），删不掉.*重启电脑/.test(err.message) && err.code === 'EBUSY',
  );
  // 不是“被占用”类的错误照原样抛
  await assert.rejects(removeDirHard(dir, { findHolders: async () => [], rm: async () => { throw Object.assign(new Error('EIO boom'), { code: 'EIO' }); } }), /EIO boom/);
  fs.rmSync(dir, { recursive: true, force: true });
});
