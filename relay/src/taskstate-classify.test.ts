// 事项状态分类改准（2026-12-13 用户截图“1 件等你 · 在干活 4 · 在等 3 · 观察 2”里的错分）：
// 看板、事项列表、秘书看到的事项、定时汇报都用 taskstate.ts 的同一套分类，按真实情况综合判断。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { TaskBoardState, TaskInfo, TaskWaitOn } from '../../shared/protocol';
import { TASK_STATE, boardGroup, deriveTaskState, stateText, type TSView, type TSWorker } from './taskstate';
import { reportItem } from './report';
import { taskStateText } from './secretary';
import { liveStatusText } from './watch';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const cfg = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
const task = (x: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't1', title: '看板', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW - 60 * MIN, createdBy: 'user', leadId: 'L', ...x });
const worker = (x: Partial<TSWorker> = {}): TSWorker => ({ id: 'w1', title: '部署 hub', running: false, lastAt: NOW - 30 * MIN, online: true, ...x });
const view = (x: Partial<TSView> = {}): TSView => ({ now: NOW, task: task(), workers: [], leadQueued: false, leadOnline: true, lastRoundAt: NOW - 40 * MIN, ...x });
const derive = (x: Partial<TSView>) => deriveTaskState(view(x), cfg)!;
const txt = (s: TaskBoardState) => stateText(s, NOW, () => '14:28');
const watch = (since: number) => ({ id: 'w', since, until: NOW + 2 * 24 * 60 * MIN, days: 3, result: '修好上线了', kinds: [], relapses: 0 });

test('被电脑端重启打断、电脑不在线：真在等，写明等哪台电脑上线', () => {
  const w = worker({ title: '改客户端', machine: '家里台式机', online: false, outcome: 'failed', finishedAt: NOW - 20 * MIN, resume: { reason: 'restart', at: NOW - 19 * MIN, since: NOW - 20 * MIN } });
  const s = derive({ workers: [w] });
  assert.equal(boardGroup(s), 'waiting');
  assert.equal(s.on, 'machine');
  assert.equal(txt(s), '等「家里台式机」上线：工人「改客户端」被电脑端重启打断，电脑连上后自动继续，已等 20 分钟');
  // 有活排着、电脑不在线：一样写明是哪台
  assert.match(txt(derive({ workers: [worker({ queued: true, online: false, machine: '家里台式机' })] })), /^等「家里台式机」上线：/);
});

test('被电脑端重启打断、电脑已经重新上线：马上自动续做（在干活），不是死等；过了时限还没续上算已停（催负责 AI 去看）', () => {
  const w = worker({ outcome: 'failed', finishedAt: NOW - 2 * MIN, resume: { reason: 'restart', at: NOW - 2 * MIN + 5000, since: NOW - 2 * MIN } });
  const s = derive({ workers: [w] });
  assert.equal(s.kind, 'working');
  assert.match(txt(s), /电脑已重新上线，工人「部署 hub」马上自动接着做/);
  const late = derive({ workers: [{ ...w, finishedAt: NOW - 9 * MIN, resume: { reason: 'restart', at: NOW - 9 * MIN, since: NOW - 9 * MIN } }] });
  assert.equal(late.kind, 'stopped');
  assert.match(txt(late), /电脑已重新上线，但 9 分钟没自动续上/);
});

test('被打断 / 有活排着，但被同一目录的别的工人挡着：在等，写明等谁（以前显示“等电脑连上”，其实电脑早在线）', () => {
  const blockedBy = '同一目录的工人「查 win107 断网」做完';
  const r = derive({ workers: [worker({ outcome: 'failed', finishedAt: NOW - 6 * MIN, blockedBy, resume: { reason: 'restart', since: NOW - 6 * MIN } })] });
  assert.equal(boardGroup(r), 'waiting');
  assert.equal(txt(r), '工人「部署 hub」被电脑端重启打断，等同一目录的工人「查 win107 断网」做完后自动继续，已等 6 分钟');
  // 2026-12-13 线上「部署 hub」：重启时出错，负责 AI 发话让它接着做，话排在队里（同目录另一个工人在跑）
  const q = derive({ workers: [worker({ outcome: 'failed', finishedAt: NOW - 6 * MIN, queued: true, blockedBy })] });
  assert.equal(boardGroup(q), 'waiting');
  assert.equal(txt(q), '工人「部署 hub」有活排着，等同一目录的工人「查 win107 断网」做完，已等 6 分钟');
  // 没东西挡着：马上就开始（在干活）；很久还没开始：已停
  assert.equal(derive({ workers: [worker({ queued: true, finishedAt: NOW - MIN })] }).kind, 'working');
  assert.equal(derive({ workers: [worker({ queued: true, finishedAt: NOW - 8 * MIN })] }).kind, 'stopped');
});

test('负责 AI 刚派工人 / 工人刚有结果、负责 AI 几分钟内跟进：算在干活（推进中），不算在等', () => {
  const s = derive({ workers: [worker({ outcome: 'done', finishedAt: NOW - 2 * MIN, lastAt: NOW - 2 * MIN })] });
  assert.equal(s.on, 'lead');
  assert.equal(boardGroup(s), 'running');
  // 新派的工人已经发给电脑（在跑）：在干活
  assert.equal(boardGroup(derive({ workers: [worker({ running: true, lastAt: NOW - 10_000 })] })), 'running');
});

test('观察中、负责 AI 在观察开始后写的现状说“已问用户决定，等回复”：算等你；观察开始前写的不算', () => {
  const t = task({ watch: watch(NOW - 20 * 60 * MIN), statusText: '秘书漏话已修好上线，观察中。服务器排查完成，建议先加固；已问用户决定，等回复，用户点头前不改服务器。', statusAt: NOW - 19 * 60 * MIN });
  const s = derive({ task: t, observe: { text: '观察中 · 还剩2天 · 复发0次', since: t.watch!.since } });
  assert.equal(boardGroup(s), 'ask');
  assert.match(txt(s), /^负责 AI 在等你回复：/);
  const old = { ...t, statusAt: t.watch!.since - MIN };
  assert.equal(derive({ task: old, observe: { text: '观察中', since: t.watch!.since } }).kind, 'observing');
  // 普通的观察现状不算
  assert.equal(derive({ task: { ...t, statusText: '修好上线了，观察有没有复发' }, observe: { text: '观察中', since: t.watch!.since } }).kind, 'observing');
});

test('没在观察：负责 AI 最后写的现状说在等你、之后工人没再动：算等你；工人在那之后又动过（或在干活）就不算', () => {
  const t = task({ statusText: '交互稿已交，已问用户选哪个方案，等回复。', statusAt: NOW - 10 * MIN });
  const done = worker({ outcome: 'done', finishedAt: NOW - 12 * MIN, lastAt: NOW - 12 * MIN });
  assert.equal(boardGroup(derive({ task: t, workers: [done], lastRoundAt: NOW - 9 * MIN })), 'ask');
  assert.notEqual(boardGroup(derive({ task: t, workers: [{ ...done, finishedAt: NOW - 3 * MIN, lastAt: NOW - 3 * MIN }], lastRoundAt: NOW - 9 * MIN })), 'ask');
  assert.equal(boardGroup(derive({ task: t, workers: [worker({ running: true, lastAt: NOW - MIN })] })), 'running');
  // 计划里的“之后再请用户看稿”不算在等
  assert.notEqual(boardGroup(derive({ task: { ...t, statusText: '工人在改，完成后 ship 上线，再请用户看稿选方案。' }, workers: [done], lastRoundAt: NOW - 9 * MIN })), 'ask');
});

test('观察中的现状是观察开始前写的（“部署中，等部署完核对”）：给人看时换成观察结果', () => {
  const t = task({ watch: watch(NOW - 60 * MIN), statusText: '已合并，部署中，等部署完 check_commit 核对后 mark_done。', statusAt: NOW - 62 * MIN });
  assert.equal(liveStatusText(t), '观察中：修好上线了');
  assert.equal(liveStatusText({ ...t, statusAt: NOW - 30 * MIN }), t.statusText);
  assert.equal(liveStatusText(task({ statusText: 'x' })), 'x');
});

test('定时汇报、秘书看到的事项状态：和看板同一套分类', () => {
  const b = derive({ workers: [worker({ machine: '家里台式机', online: false, outcome: 'failed', finishedAt: NOW - 20 * MIN, resume: { reason: 'restart', since: NOW - 20 * MIN } })] });
  const t = { ...task(), board: b };
  const it = reportItem({ task: t, lastActivity: NOW - 20 * MIN, leadBusy: false, workers: [], tz: 'Asia/Shanghai' }, NOW);
  assert.equal(it.flag, 'idle');
  assert.match(it.what, /^等「家里台式机」上线/);
  assert.match(taskStateText(t), /^在等：等「家里台式机」上线/);
  // 看板说在等你：汇报算等你
  const ask = { ...task(), board: { kind: 'waiting', on: 'user', text: '负责 AI 在等你回复：已问用户', since: NOW, key: 'k' } as TaskBoardState };
  assert.equal(reportItem({ task: ask, lastActivity: NOW, leadBusy: false, workers: [] }, NOW).flag, 'ask');
  assert.match(taskStateText(ask), /^在等用户/);
  // 在干活
  const run = { ...task(), board: derive({ workers: [worker({ running: true, lastAt: NOW - MIN })] }) };
  assert.equal(reportItem({ task: run, lastActivity: NOW, leadBusy: false, workers: [] }, NOW).flag, 'running');
  assert.match(taskStateText(run), /^在干活：/);
});

test('网页 board.js 的分组和 relay 的 boardGroup 一致', () => {
  const ctx: Record<string, any> = {};
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/board.js'), 'utf8'), ctx);
  const ons: (TaskWaitOn | undefined)[] = ['user', 'close', 'parked', 'resource', 'machine', 'resume', 'worker', 'merge', 'task', 'help', 'lead', undefined];
  for (const kind of ['working', 'waiting', 'stopped', 'observing'] as const)
    for (const on of ons) {
      const b = { kind, on, text: '', since: 0, key: '' } as TaskBoardState;
      assert.equal(ctx.AwenBoard.groupOf(b), boardGroup(b), `${kind}/${on}`);
    }
});
