// 工人启动阶段卡住要有提示、有上限、能中止：npx tsx --test src/startwatch.test.ts（在 agent 目录下）
// 2026-12-10：MacBook Pro 上 MyGame（11GB 的 Unity 工程）的工人报了“运行中”后零事件好几个小时，
// 卡在启动 Claude Code 之前（准备 worktree），git 没有超时、也没有任何提示，插话还被说成“这一轮刚好结束了”。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-startwatch-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { DEFAULT_START_LIMITS, StartWatch, aborted } = await import('./startwatch');
const { gitRun } = await import('./git');
const { prepareWorkspace, worktreePath, creatingMarker } = await import('./workspace');
const { diskSettings, setDiskSettings } = await import('./diskguard');

/** 假时钟：手动推进 */
function fakeClock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let seq = 0;
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => void (timers = timers.filter((t) => t.id !== id)),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        t.fn();
      }
      now = end;
    },
    pending: () => timers.length,
  };
}

const MIN = 60_000;
const limits = { noticeAfterMs: 2 * MIN, noticeEveryMs: 10 * MIN, limitMs: { workspace: 60 * MIN, snapshot: 0, claude: 5 * MIN } };

test('StartWatch：超过提示线说一声、之后隔一阵再提示；超过上限报失败；done 后不再有动静', () => {
  const c = fakeClock();
  const notes: string[] = [];
  const fails: string[] = [];
  const w = new StartWatch({ notify: (t) => notes.push(t), fail: (p, m) => fails.push(`${p}:${m}`), ...c }, limits);
  w.enter('workspace');
  assert.equal(w.describe(), '工人还在启动（准备工作目录）');
  c.advance(1 * MIN);
  assert.equal(notes.length, 0);
  c.advance(1 * MIN);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /还在准备工作目录：已 2 分钟（大项目新建 worktree/);
  c.advance(10 * MIN);
  assert.equal(notes.length, 2);
  assert.doesNotMatch(notes[1], /（大项目/, '第二次起不再重复说明');
  assert.match(w.describe()!, /已 12 分钟/);
  c.advance(48 * MIN);
  assert.equal(fails.length, 1);
  assert.match(fails[0], /^workspace:准备工作目录超过 60 分钟没完成，已放弃这次启动/);
  assert.equal(w.phase, undefined);
  assert.equal(c.pending(), 0, '失败后计时器全清掉');
  c.advance(100 * MIN);
  assert.equal(fails.length, 1);
});

test('StartWatch：换阶段重新计时；没有上限的阶段只提示不失败；done 清掉计时', () => {
  const c = fakeClock();
  const notes: string[] = [];
  const fails: string[] = [];
  const w = new StartWatch({ notify: (t) => notes.push(t), fail: (p) => fails.push(p), ...c }, limits);
  w.enter('workspace');
  c.advance(1 * MIN);
  w.enter('snapshot');
  c.advance(1 * MIN);
  assert.equal(notes.length, 0, '换了阶段，提示线重新算');
  c.advance(200 * MIN);
  assert.ok(notes.length > 1);
  assert.ok(notes.every((n) => n.startsWith('还在做任务前的快照')));
  assert.equal(fails.length, 0, '快照阶段没有上限');
  w.enter('claude');
  c.advance(5 * MIN);
  assert.deepEqual(fails, ['claude']);
  w.enter('claude');
  c.advance(1 * MIN);
  w.done();
  assert.equal(w.describe(), undefined);
  assert.equal(c.pending(), 0);
  c.advance(60 * MIN);
  assert.deepEqual(fails, ['claude']);
});

test('aborted：signal 中止时按 reason reject', async () => {
  const ac = new AbortController();
  const p = aborted(ac.signal);
  ac.abort(new Error('超时了'));
  await assert.rejects(p, /超时了/);
  const done = new AbortController();
  done.abort(new Error('早就停了'));
  await assert.rejects(aborted(done.signal), /早就停了/);
});

// git hash-object --stdin 会一直等标准输入（execFile 的 stdin 管道不关）：拿来模拟卡住的 git
test('gitRun：超时杀掉 git 并报清楚；signal 中止时用中止原因报错；不传就照常', async () => {
  const t0 = Date.now();
  await assert.rejects(gitRun(tmp, ['hash-object', '--stdin'], undefined, { timeoutMs: 300 }), /git hash-object 超过 1 分钟没完成，已终止/);
  assert.ok(Date.now() - t0 < 8000, '超时后很快返回');
  const ac = new AbortController();
  const p = gitRun(tmp, ['hash-object', '--stdin'], undefined, { signal: ac.signal });
  setTimeout(() => ac.abort(new Error('准备工作目录超过 60 分钟没完成')), 200);
  await assert.rejects(p, /准备工作目录超过 60 分钟没完成/);
  await assert.rejects(gitRun(tmp, ['version'], undefined, { signal: ac.signal }), /准备工作目录超过/, '已中止的 signal 直接拒绝');
  assert.match(await gitRun(tmp, ['version']), /git version/);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

test('prepareWorkspace：新建时先提示；上次建到一半（标记还在）就清掉重建；中途中止会清理半成品', async () => {
  setDiskSettings(diskSettings(undefined, {}));
  const main = path.join(tmp, 'proj');
  fs.mkdirSync(main);
  git(main, 'init', '-q');
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(main, `f${i}.txt`), `${i}\n`);
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  const project = { id: 'p', name: '项目', path: main };
  const spec = (sid: string) => ({ mode: 'worktree' as const, branch: `errand/${sid}` });

  // 正常新建：时间线先有一句“正在新建”，标记建完就删
  const notes: string[] = [];
  const ws = await prepareWorkspace(project, 'start001', spec('start001'), false, { notify: (t) => notes.push(t) });
  assert.equal(ws.created, true);
  assert.ok(notes.some((n) => /正在新建这个会话的工作目录/.test(n)));
  assert.ok(!fs.existsSync(creatingMarker(ws.cwd)));

  // 模拟电脑端在检出途中被重启：worktree 登记了、文件没检出全、标记还在
  const dir = worktreePath(project, 'start002');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(main, 'worktree', 'add', '--no-checkout', '-b', 'errand/start002', dir, 'HEAD');
  fs.writeFileSync(creatingMarker(dir), 'x');
  assert.equal(git(dir, 'rev-parse', '--is-inside-work-tree'), 'true', '半成品看着像一个正常的 worktree');
  assert.ok(!fs.existsSync(path.join(dir, 'f0.txt')));
  const notes2: string[] = [];
  const ws2 = await prepareWorkspace(project, 'start002', spec('start002'), false, { notify: (t) => notes2.push(t) });
  assert.equal(ws2.cwd, dir);
  assert.equal(ws2.rebuilt, true, '按已有分支重建');
  for (let i = 0; i < 5; i++) assert.ok(fs.existsSync(path.join(dir, `f${i}.txt`)), `f${i}.txt 应该检出了`);
  assert.equal(git(dir, 'status', '--porcelain'), '');
  assert.ok(notes2.some((n) => /上次没建完/.test(n)));
  assert.ok(!fs.existsSync(creatingMarker(dir)));

  // 已经中止的 signal：不动任何东西，直接报中止原因
  const ac = new AbortController();
  ac.abort(new Error('会话已停止'));
  await assert.rejects(prepareWorkspace(project, 'start003', spec('start003'), false, { signal: ac.signal }), /会话已停止/);
  assert.ok(!fs.existsSync(worktreePath(project, 'start003')));
  assert.ok(!fs.existsSync(creatingMarker(worktreePath(project, 'start003'))));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

test('等磁盘空间（disk 阶段）不设上限：等多久都不放弃', () => {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const fails: string[] = [];
  const w = new StartWatch({ notify: () => {}, fail: (_p, m) => fails.push(m), now: () => now, setTimer: (fn, ms) => (timers.push({ fn, at: now + ms }), timers.length - 1), clearTimer: () => {} });
  w.enter('disk');
  now = 10 * 3600_000;
  for (const t of timers.splice(0)) t.fn();
  assert.deepEqual(fails, []);
  assert.equal(DEFAULT_START_LIMITS.limitMs.disk, 0);
});
