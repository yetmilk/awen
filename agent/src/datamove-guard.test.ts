// 数据目录迁移防打架与状态保留（FB-1214-4bf4 复查补漏）：
// - 迁移期间 DiskMonitor.tick / wtpool.poolTick / prewarm / stowops 收起与清预备池暂停或拒绝，不和复制 / git worktree repair 撞在一起；
// - 迁移完成后 DiskMonitor 清掉旧盘缓存并马上按新盘上报；
// - 只搬工作目录（scope=worktrees）和桌面 App 换目录保留 wt-pinned.json 与 stowed.jsonl；
// - cleanupHalfWorktrees 一并清理预备池（wtpool）里无活进程锁着的半成品 .filling / .dropping 目录。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentToRelay } from '../../shared/protocol';
import type { ProjectConfig } from './config';
import { cleanupHalfWorktrees, isMigrating, migrateDataDir, setMigratePending } from './datamove';
import { DiskMonitor } from './diskmonitor';
import { handleStow } from './stowops';
import { clearPools, poolTick, prewarm } from './wtpool';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

let tmp: string;
let home: string;
let main: string;
let project: ProjectConfig;
const saved = { ...process.env };

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-dmguard-')));
  home = path.join(tmp, 'home');
  main = path.join(tmp, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), 'hello\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  project = { id: 'p1', name: 'P', path: main };
  fs.mkdirSync(path.join(home, 'wt', 'p1'), { recursive: true });
  git(main, 'worktree', 'add', '-q', '-b', 'errand/s1', path.join(home, 'wt', 'p1', 's1'));
  process.env.ERRAND_HOME = home;
  process.env.ERRAND_HOME_SRC = 'config';
  delete process.env.ERRAND_PREV_DATA_DIRS;
  delete process.env.ERRAND_PACKAGED;
  setMigratePending(false);
});

afterEach(() => {
  setMigratePending(false);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('只搬工作目录（scope=worktrees）：保留 wt-pinned.json 和 stowed.jsonl', async () => {
  fs.writeFileSync(path.join(home, 'wt-pinned.json'), JSON.stringify(['s1']));
  fs.writeFileSync(path.join(home, 'stowed.jsonl'), JSON.stringify({ at: 1, sessionId: 'old', projectId: 'p1', why: 'test' }) + '\n');
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(home, 'logs', 'a.log'), 'log');
  const target = path.join(tmp, 'target', 'AwenData');
  const r = await migrateDataDir({ target, scope: 'worktrees', projects: [project], claudeDirs: [], forceCopy: true, persist: async () => {} });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(target, 'wt-pinned.json'), 'utf8'), JSON.stringify(['s1']));
  assert.match(fs.readFileSync(path.join(target, 'stowed.jsonl'), 'utf8'), /"sessionId":"old"/);
  assert.equal(fs.existsSync(path.join(target, 'logs')), false, '只搬工作目录不搬 logs');
  assert.equal(fs.existsSync(path.join(home, 'logs', 'a.log')), true, '旧目录里的 logs 留在原处');
});

test('cleanupHalfWorktrees 一并清理 wtpool 下无活进程持锁的 .filling / .dropping，不动活锁条目', async () => {
  const poolDir = path.join(home, 'wtpool', 'p1');
  fs.mkdirSync(poolDir, { recursive: true });
  // 残留的 .filling（无锁）
  const staleFill = path.join(poolDir, 'deadbeef.filling');
  git(main, 'worktree', 'add', '-q', '--detach', staleFill, 'HEAD');
  fs.writeFileSync(path.join(poolDir, 'deadbeef.json'), '{"createdAt":1}');
  // 残留的 .dropping（锁里的 pid 已死）
  const staleDrop = path.join(poolDir, 'cafebabe.dropping');
  fs.mkdirSync(staleDrop, { recursive: true });
  fs.writeFileSync(path.join(staleDrop, 'part.bin'), Buffer.alloc(4096, 1));
  fs.writeFileSync(path.join(poolDir, 'cafebabe.lock'), `999999 ${Date.now()}\n`);
  // 正在预热的 .filling（当前活进程持锁）
  const liveFill = path.join(poolDir, '11223344.filling');
  fs.mkdirSync(liveFill, { recursive: true });
  fs.writeFileSync(path.join(liveFill, 'keep.txt'), 'ok');
  fs.writeFileSync(path.join(poolDir, '11223344.lock'), `${process.pid} ${Date.now()}\n`);
  // 正常可用池条目不动
  const ready = path.join(poolDir, '55667788');
  git(main, 'worktree', 'add', '-q', '--detach', ready, 'HEAD');

  const r = await cleanupHalfWorktrees([project]);
  assert.equal(r.removed, 2, JSON.stringify(r));
  assert.equal(fs.existsSync(staleFill), false, '无锁 .filling 清掉');
  assert.equal(fs.existsSync(path.join(poolDir, 'deadbeef.json')), false, '配套 meta 清掉');
  assert.equal(fs.existsSync(staleDrop), false, '死锁 .dropping 清掉');
  assert.equal(fs.existsSync(path.join(poolDir, 'cafebabe.lock')), false, '过期锁清掉');
  assert.equal(fs.existsSync(liveFill), true, '活进程持锁的 .filling 不动');
  assert.equal(fs.existsSync(ready), true, '正常可用池条目不动');
});

test('迁移期间暂停 DiskMonitor.tick / wtpool / stow 写入操作；迁完刷新缓存并立即上报新盘', async () => {
  const sent: AgentToRelay[] = [];
  const dm = new DiskMonitor(
    () => [project],
    (m) => sent.push(m),
    () => false,
    () => false,
  );
  // 先塞一份旧盘缓存，模拟迁移前已经扫过一次
  dm.lastReport = { dryRun: true, auto: true, at: Date.now(), items: [{ projectId: 'p1', path: path.join(home, 'wt', 'p1', 's1'), safe: true, reasons: [] }], warnings: [] };

  setMigratePending(true);
  assert.equal(isMigrating(), true);

  // 迁移期间 tick 不上报也不动 worktree
  await dm.tick();
  assert.equal(sent.length, 0, '迁移期间 tick 直接跳过');

  // 迁移期间 poolTick / prewarm 直接跳过，clearPools 拒掉
  await poolTick([project], 'critical');
  assert.equal(await prewarm(project), 0);
  await assert.rejects(() => clearPools([project]), /正在迁移数据目录/);

  // 迁移期间 stow 写操作（收起、清预备池）拒绝，只读列清单允许
  const deps = { projects: () => [project], disk: dm, send: (m: AgentToRelay) => sent.push(m), isRunning: () => false, closeTerminal: async () => {} };
  await assert.rejects(() => handleStow({ t: 'wt_reclaim', reqId: '1', dryRun: false, sessions: [] }, deps), /正在迁移数据目录/);
  await assert.rejects(() => handleStow({ t: 'pool_clear', reqId: '2' }, deps), /正在迁移数据目录/);
  const list = await handleStow({ t: 'wt_reclaim', reqId: '3', dryRun: true, cached: true, sessions: [] }, deps);
  assert.ok(list);

  // 迁移结束：清掉旧盘缓存并马上上报新盘状态
  setMigratePending(false);
  dm.afterDataDirChanged();
  assert.equal(dm.lastReport, undefined, '旧盘清单缓存清掉');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].t, 'disk');
});
