// 事项状态分类改准（2026-12-13 用户截图“1 件等你 · 在干活 4 · 在等 3 · 观察 2”里的错分）：
// 看板、事项列表、秘书看到的事项都用 taskstate.ts 的同一套分类，按真实情况综合判断。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { TaskBoardState, TaskInfo, TaskWaitOn } from '../../shared/protocol';
import { TASK_STATE, boardGroup, deriveTaskState, stateText, type TSView, type TSWorker } from './taskstate';
import { taskStateText } from './secretary';
import { liveStatusText } from './watch';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const cfg = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
const task = (x: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't1', title: '看板', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW - 60 * MIN, createdBy: 'user', direct: true, ...x });
const worker = (x: Partial<TSWorker> = {}): TSWorker => ({ id: 'w1', title: '部署 hub', running: false, lastAt: NOW - 30 * MIN, online: true, ...x });
const view = (x: Partial<TSView> = {}): TSView => ({ now: NOW, task: task(), workers: [], ...x });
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

test('被电脑端重启打断、电脑已经重新上线：马上自动续做（在干活），不是死等；过了时限还没续上算已停', () => {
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
  // 2026-12-13 线上「部署 hub」：重启时出错，让它接着做的话排在队里（同目录另一个工人在跑）
  const q = derive({ workers: [worker({ outcome: 'failed', finishedAt: NOW - 6 * MIN, queued: true, blockedBy })] });
  assert.equal(boardGroup(q), 'waiting');
  assert.equal(txt(q), '工人「部署 hub」有活排着，等同一目录的工人「查 win107 断网」做完，已等 6 分钟');
  // 没东西挡着：马上就开始（在干活）；很久还没开始：已停
  assert.equal(derive({ workers: [worker({ queued: true, finishedAt: NOW - MIN })] }).kind, 'working');
  assert.equal(derive({ workers: [worker({ queued: true, finishedAt: NOW - 8 * MIN })] }).kind, 'stopped');
});

test('观察中的现状是观察开始前写的（“部署中，等部署完核对”）：给人看时换成观察结果', () => {
  const t = task({ watch: watch(NOW - 60 * MIN), statusText: '已合并，部署中，等部署完 check_commit 核对后 mark_done。', statusAt: NOW - 62 * MIN });
  assert.equal(liveStatusText(t), '观察中：修好上线了');
  assert.equal(liveStatusText({ ...t, statusAt: NOW - 30 * MIN }), t.statusText);
  assert.equal(liveStatusText(task({ statusText: 'x' })), 'x');
});

test('秘书看到的事项状态：和看板同一套分类', () => {
  const b = derive({ workers: [worker({ machine: '家里台式机', online: false, outcome: 'failed', finishedAt: NOW - 20 * MIN, resume: { reason: 'restart', since: NOW - 20 * MIN } })] });
  assert.match(taskStateText({ ...task(), board: b }), /^在等：等「家里台式机」上线/);
  const ask = { ...task(), board: { kind: 'waiting', on: 'user', text: '在等你回复：已问用户', since: NOW, key: 'k' } as TaskBoardState };
  assert.match(taskStateText(ask), /^在等用户/);
  const run = { ...task(), board: derive({ workers: [worker({ running: true, lastAt: NOW - MIN })] }) };
  assert.match(taskStateText(run), /^在干活：/);
});

test('网页 board.js 的分组和 relay 的 boardGroup 一致', () => {
  const ctx: Record<string, any> = {};
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/board.js'), 'utf8'), ctx);
  const ons: (TaskWaitOn | undefined)[] = ['user', 'close', 'parked', 'resource', 'machine', 'resume', 'worker', 'merge', 'task', 'next', undefined];
  for (const kind of ['working', 'waiting', 'stopped', 'observing'] as const)
    for (const on of ons) {
      const b = { kind, on, text: '', since: 0, key: '' } as TaskBoardState;
      assert.equal(ctx.AwenBoard.groupOf(b), boardGroup(b), `${kind}/${on}`);
    }
});
