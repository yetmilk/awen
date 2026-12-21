// 迁移数据目录不再干等：等一小会儿，还没停的工人打断，迁移完（含失败回滚）自动接着做，续上时在新 / 原位置、接得上 Claude 会话记录。
// npx tsx --test src/migratewait.test.ts（在 agent 目录下）
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitOrInterrupt, type MigrateWaitDeps } from './migratewait';
import { dataDirOps, migrateWaitMinutes } from './datadirops';
import { claudeKey } from './datamove';
import { Runner, migrationBgNotice } from './runner';
import type { DataDirProgress } from '../../shared/datadir';
import type { AgentConfig, ProjectConfig } from './config';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** relay 按这句把打断算成“电脑端重启”类，自动继续（relay/src/supervisor.ts sysKind） */
const RELAY_RESTART = /电脑端程序重启|任务已中断/;

// ---------- waitOrInterrupt（纯逻辑） ----------

function fakeDeps(o: { busy: string[]; parked?: string[]; exitAfterMs?: number | null; waitMs: number }) {
  const running = new Set([...o.busy, ...(o.parked ?? [])]);
  const busy = new Set(o.busy);
  const cut: string[][] = [];
  const reports: { msg: string; extra?: Pick<DataDirProgress, 'workers' | 'interruptIn'> }[] = [];
  const logs: string[] = [];
  const d: MigrateWaitDeps = {
    busy: () => [...busy],
    live: () => [...running],
    interrupt: (ids) => {
      cut.push(ids);
      for (const id of ids) {
        busy.delete(id);
        if (o.exitAfterMs !== null) setTimeout(() => running.delete(id), o.exitAfterMs ?? 50);
      }
      return ids.length;
    },
    describe: (id) => ({ sessionId: id, projectId: 'p1', project: '项目一', title: `标题-${id}` }),
    report: (msg, extra) => void reports.push({ msg, extra }),
    waitMs: o.waitMs,
    settleMs: 800,
    pollMs: 30,
    reportMs: 100,
    log: (l) => void logs.push(l),
  };
  return { d, running, busy, cut, reports, logs };
}

test('工人一直忙：等够了就打断，返回打断了谁；进度里有在等的工人和倒数，日志带时间', async () => {
  const x = fakeDeps({ busy: ['w1'], waitMs: 400 });
  const t0 = Date.now();
  const cut = await waitOrInterrupt(x.d);
  assert.ok(Date.now() - t0 >= 380, '先等了一小会儿');
  assert.deepEqual(x.cut, [['w1']]);
  assert.deepEqual(cut, [{ sessionId: 'w1', projectId: 'p1', project: '项目一', title: '标题-w1', state: 'interrupted' }]);
  const waiting = x.reports.find((r) => r.extra?.interruptIn != null);
  assert.ok(waiting, '报过“几秒后暂停”');
  assert.equal(waiting!.extra!.workers![0].state, 'waiting');
  assert.match(waiting!.msg, /标题-w1.*项目一.*w1/);
  assert.ok(x.reports.some((r) => /打断了 1 个/.test(r.msg) && r.extra?.workers?.[0].state === 'interrupted'));
  assert.ok(x.logs.every((l) => /^\[datadir\] \d{4}-\d\d-\d\dT/.test(l)), x.logs.join('\n'));
  assert.ok(x.logs.some((l) => /打断了 1 个在干活的工人.*标题-w1/.test(l)));
});

test('等够了：在干活的和只剩后台任务的分开算、分开写（以前写“打断 0 个……”后面却列了工人）', async () => {
  const x = fakeDeps({ busy: ['w1', 'b1'], waitMs: 100 });
  x.d.isWorking = (id) => id === 'w1';
  x.d.bgOf = (id) => (id === 'b1' ? ['每 5 分钟轮询工单'] : []);
  const cut = await waitOrInterrupt(x.d);
  assert.deepEqual(cut.map((w) => [w.sessionId, w.state, w.bg]), [['w1', 'interrupted', undefined], ['b1', 'bg_stopped', ['每 5 分钟轮询工单']]]);
  const line = x.logs.find((l) => /等够了/.test(l))!;
  assert.match(line, /打断了 1 个在干活的工人（迁移完自动接着做）：「标题-w1」/);
  assert.match(line, /停掉了 1 个工人的后台任务（迁移完提醒它们重新启动）：「标题-b1」（项目一，b1）的「每 5 分钟轮询工单」/);
  assert.doesNotMatch(line, /0 个/);
  assert.ok(x.reports.some((r) => /停掉了 1 个工人的后台任务/.test(r.msg) && r.extra?.workers?.length === 2));
});

test('只剩后台任务的工人（没有在干活的）：日志不写“打断 0 个”', async () => {
  const x = fakeDeps({ busy: ['b1'], waitMs: 50 });
  x.d.isWorking = () => false;
  x.d.bgOf = () => ['轮询'];
  const cut = await waitOrInterrupt(x.d);
  assert.deepEqual(cut.map((w) => w.state), ['bg_stopped']);
  const line = x.logs.find((l) => /等够了/.test(l))!;
  assert.doesNotMatch(line, /打断/);
  assert.match(line, /停掉了 1 个工人的后台任务/);
});

test('工人在等待时间内自己停了：不打断', async () => {
  const x = fakeDeps({ busy: ['w1'], waitMs: 5000 });
  setTimeout(() => (x.busy.delete('w1'), x.running.delete('w1')), 150);
  const cut = await waitOrInterrupt(x.d);
  assert.deepEqual(cut, []);
  assert.deepEqual(x.cut, []);
});

test('停靠中（只剩后台任务 / 空闲）的会话进程：工人停下后一起停掉，不算打断', async () => {
  const x = fakeDeps({ busy: [], parked: ['p1'], waitMs: 1000 });
  const cut = await waitOrInterrupt(x.d);
  assert.deepEqual(cut, []);
  assert.deepEqual(x.cut, [['p1']]);
  assert.equal(x.running.size, 0);
});

test('打断后进程迟迟不退出：抛错，不迁移，错误里带上打断了谁', async () => {
  const x = fakeDeps({ busy: ['w1'], waitMs: 50, exitAfterMs: null });
  await assert.rejects(waitOrInterrupt(x.d), (err: Error & { interrupted?: unknown[] }) => {
    assert.match(err.message, /还有 1 个工人没退出：「标题-w1」（项目一，w1）/);
    assert.equal(err.interrupted?.length, 1);
    return true;
  });
});

test('等多久：请求参数 > 环境变量 > config > 默认 2 分钟', () => {
  const saved = process.env.ERRAND_DATADIR_WAIT_MIN;
  try {
    delete process.env.ERRAND_DATADIR_WAIT_MIN;
    assert.equal(migrateWaitMinutes(undefined, {}), 2);
    assert.equal(migrateWaitMinutes(undefined, { dataDirWaitMinutes: 5 }), 5);
    process.env.ERRAND_DATADIR_WAIT_MIN = '0.5';
    assert.equal(migrateWaitMinutes(undefined, { dataDirWaitMinutes: 5 }), 0.5);
    assert.equal(migrateWaitMinutes(0, { dataDirWaitMinutes: 5 }), 0);
    assert.equal(migrateWaitMinutes(-1, {}), 0.5, '不合法的忽略');
  } finally {
    if (saved == null) delete process.env.ERRAND_DATADIR_WAIT_MIN;
    else process.env.ERRAND_DATADIR_WAIT_MIN = saved;
  }
});

test('Runner.interruptForMigration：在干活的报“任务已中断”（relay 自动继续），停靠的只提示，排队等迁移的不动', () => {
  const events: [string, any][] = [];
  const runner = new Runner({ projects: [] } as any, {} as any, (sid, e) => void events.push([sid, e]));
  const r = runner as any;
  const a1 = new AbortController();
  const a2 = new AbortController();
  const a3 = new AbortController();
  r.running.set('w1', a1);
  r.running.set('p1', a2);
  r.running.set('h1', a3);
  r.live.set('p1', { tracker: { parked: true, crons: 0, bgList: () => [] } });
  r.held.add('h1');
  assert.deepEqual(runner.liveForMigration().sort(), ['p1', 'w1']);
  const n = runner.interruptForMigration(['w1', 'p1', 'h1'], '迁移数据目录');
  assert.equal(n, 1);
  const w1 = events.filter(([s]) => s === 'w1').map(([, e]) => e);
  assert.equal(w1[0].kind, 'error');
  assert.match(w1[0].message, RELAY_RESTART);
  assert.match(w1[0].message, /迁移数据目录/);
  assert.deepEqual(w1[1], { kind: 'status', state: 'error' });
  assert.equal(events.filter(([s]) => s === 'p1')[0][1].kind, 'notice');
  assert.equal(events.filter(([s]) => s === 'h1').length, 0);
  assert.ok(a1.signal.aborted && a2.signal.aborted && !a3.signal.aborted);
  assert.ok(r.muted.has('w1'));
});

test('Runner：停靠中有后台任务的会话被迁移停掉，迁完（notifyMigrationBgStopped）发提示列出停掉的任务，只发一次', () => {
  const events: [string, any][] = [];
  const runner = new Runner({ projects: [] } as any, {} as any, (sid, e) => void events.push([sid, e]));
  const r = runner as any;
  r.running.set('p1', new AbortController());
  r.running.set('p2', new AbortController());
  r.live.set('p1', { tracker: { parked: true, crons: 1, bgList: () => [{ id: 't1', desc: '每 5 分钟轮询工单', since: 1 }] } });
  r.live.set('p2', { tracker: { parked: true, crons: 0, bgList: () => [] } });
  assert.deepEqual(runner.bgOf('p1'), ['每 5 分钟轮询工单', '1 个定时唤醒']);
  assert.equal(runner.interruptForMigration(['p1', 'p2'], '迁移数据目录'), 0);
  assert.match(events.find(([s]) => s === 'p1')![1].text, /「每 5 分钟轮询工单」.*迁移完系统会提醒你重新启动/);
  assert.doesNotMatch(events.find(([s]) => s === 'p1')![1].text, /^数据目录迁移停掉了/, '打断时的提示不能让 relay 马上叫醒（进程还在停）');
  events.length = 0;
  assert.deepEqual(runner.notifyMigrationBgStopped(), ['p1'], '空闲的 p2 不用提醒');
  assert.deepEqual(events, [['p1', { kind: 'notice', text: migrationBgNotice(['每 5 分钟轮询工单', '1 个定时唤醒']) }]]);
  assert.equal(migrationBgNotice(['a', 'b']), '数据目录迁移停掉了这个会话的后台任务 / 定时唤醒：「a」、「b」');
  assert.deepEqual(runner.notifyMigrationBgStopped(), []);
});

// ---------- 真 Runner + 真迁移：一直忙的工人被打断，迁移完在新位置续上 ----------

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

let tmp: string;
let home: string;
let claudeDir: string;
let calls: string;
let project: ProjectConfig;
let cfg: AgentConfig;
const saved = { ...process.env };
const SID = 's1';
const CLAUDE_SID = 'claude-sess-1';

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-migwait-')));
  home = path.join(tmp, 'home');
  const main = path.join(tmp, 'main');
  claudeDir = path.join(tmp, 'claude');
  calls = path.join(tmp, 'calls.log');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), 'hello\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  project = { id: 'p1', name: '项目一', path: main };
  // 工人的 worktree（数据目录/wt/p1/s1）和它的 Claude 会话记录（按工作目录存）
  const wt = path.join(home, 'wt', 'p1', SID);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  git(main, 'worktree', 'add', '-q', '-b', `errand/${SID}`, wt);
  fs.mkdirSync(path.join(claudeDir, 'projects', claudeKey(wt)), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'projects', claudeKey(wt), `${CLAUDE_SID}.jsonl`), '{}\n');
  // 不属于要搬的工作目录的会话记录：数据目录同名前缀的别的文件夹、数据目录下的路径但没有这个文件夹（没搬）
  for (const other of [home + '.bak', path.join(home, 'notmoved')]) {
    fs.mkdirSync(path.join(claudeDir, 'projects', claudeKey(other)), { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'projects', claudeKey(other), 'x.jsonl'), '{}\n');
  }
  // 假 Claude Code：记下工作目录、--resume 的会话、会话记录在不在；第一次一直不退出（前台长轮询的工人），之后马上退出
  const js = path.join(tmp, 'fake-claude.cjs');
  fs.writeFileSync(
    js,
    `const fs=require('fs'),path=require('path');const a=process.argv.slice(2);const ra=a.find((x)=>x.startsWith('--resume='));const i=a.indexOf('--resume');const r=ra?ra.slice(9):i>=0?a[i+1]:'';
const key=process.cwd().replace(/[^a-zA-Z0-9]/g,'-');const found=r?fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR||'',"projects",key,r+'.jsonl')):false;
const log=${JSON.stringify(calls)};const n=fs.existsSync(log)?fs.readFileSync(log,'utf8').split('\\n').filter(Boolean).length:0;
fs.appendFileSync(log,JSON.stringify({cwd:process.cwd(),resume:r,found,args:a})+'\\n');
if(n===0)setInterval(()=>{},1000);else process.exit(1);`,
  );
  const sh = path.join(tmp, 'fake-claude.sh');
  fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  fs.chmodSync(sh, 0o755);
  cfg = { projects: [project], claudePath: sh } as unknown as AgentConfig;
  process.env.ERRAND_HOME = home;
  process.env.ERRAND_HOME_SRC = 'config';
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  delete process.env.ERRAND_PREV_DATA_DIRS;
  delete process.env.ERRAND_PACKAGED;
  delete process.env.ERRAND_DATADIR_WAIT_MIN;
});

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const readCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** 真 Runner（Claude 账号换成假的：直接用这个环境）；relay 的“被打断后自动继续”用回调模拟：看到“任务已中断”就再发一次 run */
function setup() {
  const events: [string, any][] = [];
  const accounts = { canFailover: false, run: (_m: unknown, _s: AbortSignal, exec: any) => exec({ id: 'default', env: { ...process.env } }, { didWork: false }) };
  let runner!: Runner;
  const job = (source?: string) => ({
    sessionId: SID,
    projectId: 'p1',
    text: source ? '继续' : '干活',
    source,
    claudeSessionId: CLAUDE_SID,
    claudeAccountId: 'default',
    workspace: { mode: 'worktree' as const, branch: `errand/${SID}` },
  });
  const resumed: number[] = [];
  runner = new Runner(cfg, accounts as any, (sid, e) => {
    events.push([sid, e]);
    if (e.kind === 'error' && RELAY_RESTART.test(e.message)) setTimeout(() => (resumed.push(Date.now()), runner.enqueue(job('auto-resume') as any)), 300);
  });
  return { runner, events, resumed, start: () => runner.enqueue(job() as any) };
}

async function waitFor<T>(fn: () => T | undefined | false, what: string, ms = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`等不到：${what}`);
}

test('一直忙的工人：迁移等够了打断它 → 迁移成功 → 工人在新位置续上，接得上 Claude 会话记录', async () => {
  const x = setup();
  x.start();
  await waitFor(() => readCalls().length === 1, '工人开始干活');
  assert.equal(fs.realpathSync(readCalls()[0].cwd), fs.realpathSync(path.join(home, 'wt', 'p1', SID)));
  assert.deepEqual(x.runner.busyForMigration(), [SID], '工人一直在干活');
  const target = path.join(tmp, 'moved');
  const progress: DataDirProgress[] = [];
  const persisted: string[] = [];
  const ops = dataDirOps({ cfg, runner: x.runner, onProgress: (p) => void progress.push(p), titleOf: () => '修登录页', settleMs: 15_000, persist: async (d) => void persisted.push(d) });
  const r = await ops.migrate(target, 'all', 0.02); // 等 1.2 秒
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(persisted, [target]);
  assert.deepEqual(r.interrupted, [{ sessionId: SID, projectId: 'p1', project: '项目一', title: '修登录页', state: 'interrupted' }]);
  assert.ok(progress.some((p) => p.phase === 'wait_workers' && p.interruptIn != null && p.workers?.[0]?.title === '修登录页'), '进度里有在等谁、几秒后暂停');
  assert.ok(progress.every((p) => typeof p.at === 'number'));
  const err = x.events.find(([, e]) => e.kind === 'error')?.[1];
  assert.match(err.message, RELAY_RESTART, 'relay 会自动继续');
  // 续上：迁移完才开始（排队等迁移），在新位置，带 --resume，会话记录在新路径下找得到
  const second = await waitFor(() => readCalls()[1], '工人续上');
  const newWt = path.join(target, 'wt', 'p1', SID);
  assert.equal(fs.realpathSync(second.cwd), fs.realpathSync(newWt));
  assert.equal(second.resume, CLAUDE_SID, JSON.stringify(second.args));
  assert.equal(second.found, true, 'Claude 会话记录复制到了新路径对应的名字下');
  assert.equal(git(newWt, 'rev-parse', '--abbrev-ref', 'HEAD'), `errand/${SID}`);
  assert.ok(x.events.some(([, e]) => e.kind === 'notice' && /迁移完自动开始/.test(e.text)), '续上的消息先排队等迁移');
  // 旧路径名下的 Claude 会话记录目录删掉了（新路径下有一份）；同名前缀的别的目录不动
  const pdir = path.join(claudeDir, 'projects');
  assert.equal(fs.existsSync(path.join(pdir, claudeKey(path.join(home, 'wt', 'p1', SID)))), false, '旧路径的会话记录删掉了');
  assert.ok(fs.existsSync(path.join(pdir, claudeKey(newWt), `${CLAUDE_SID}.jsonl`)));
  assert.ok(fs.existsSync(path.join(pdir, claudeKey(home + '.bak'), 'x.jsonl')), '数据目录同名前缀的别的文件夹不碰');
  assert.ok(fs.existsSync(path.join(pdir, claudeKey(path.join(home, 'notmoved')), 'x.jsonl')), '数据目录下没搬的不碰');
  await waitFor(() => !x.runner.isRunning(SID), '这一轮结束');
});

test('迁移失败回滚：被打断的工人也续上，在原位置', async () => {
  const x = setup();
  x.start();
  await waitFor(() => readCalls().length === 1, '工人开始干活');
  const target = path.join(tmp, 'moved');
  const ops = dataDirOps({ cfg, runner: x.runner, onProgress: () => {}, settleMs: 15_000, persist: async () => {}, failAfter: 'repair' });
  const r = await ops.migrate(target, 'all', 0.02);
  assert.equal(r.ok, false);
  assert.equal(r.rolledBack, true, r.error);
  assert.equal(r.interrupted?.length, 1, '结果里写着打断了谁');
  assert.equal(process.env.ERRAND_HOME, home);
  const pdir = path.join(claudeDir, 'projects');
  assert.ok(fs.existsSync(path.join(pdir, claudeKey(path.join(home, 'wt', 'p1', SID)), `${CLAUDE_SID}.jsonl`)), '回滚时旧路径的会话记录不能删');
  assert.equal(fs.existsSync(path.join(pdir, claudeKey(path.join(target, 'wt', 'p1', SID)))), false, '复制到新路径的撤掉');
  const second = await waitFor(() => readCalls()[1], '工人续上');
  assert.equal(fs.realpathSync(second.cwd), fs.realpathSync(path.join(home, 'wt', 'p1', SID)));
  assert.equal(second.resume, CLAUDE_SID, JSON.stringify(second.args));
  assert.equal(second.found, true);
  await waitFor(() => !x.runner.isRunning(SID), '这一轮结束');
});
