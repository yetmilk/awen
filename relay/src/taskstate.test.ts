// 看板上事项（一事一会话）的状态：npx tsx --test src/taskstate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { TASK_STATE, deriveTaskState, pushWorthy, stateText, turnReport, workerOutcome, type TSView, type TSWorker } from './taskstate';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const cfg = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
const task = (x: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't1', title: '看板', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW - 60 * MIN, createdBy: 'user', direct: true, ...x });
const worker = (x: Partial<TSWorker> = {}): TSWorker => ({ id: 'w1', title: '改看板', running: false, lastAt: NOW - 30 * MIN, online: true, ...x });
const view = (x: Partial<TSView> = {}): TSView => ({ now: NOW, task: task(), workers: [], ...x });
const fmt = () => '01:49';
const derive = (x: Partial<TSView>) => deriveTaskState(view(x), cfg)!;

test('关了的、旧流程（负责 AI）的事项不在看板上', () => {
  assert.equal(deriveTaskState(view({ task: task({ status: 'closed' }) }), cfg), undefined);
  assert.equal(deriveTaskState(view({ task: task({ direct: undefined, leadId: 'L' }) }), cfg), undefined);
});

test('等资源 / 声明在等条件：在等，写明等什么、等了多久', () => {
  const s = derive({ workers: [worker({ resWait: { reason: '电脑可用内存 3.1GB，低于 8GB', since: NOW - 12 * MIN } })] });
  assert.equal(s.kind, 'waiting');
  assert.equal(s.on, 'resource');
  assert.equal(stateText(s, NOW, fmt), '工人「改看板」排队等资源：电脑可用内存 3.1GB，低于 8GB，已等 12 分钟');
  const p = derive({ workers: [worker({ running: true, lastAt: NOW - 20 * MIN, waiting: { reason: '等内存≥8GB', since: NOW - 12 * MIN } })] });
  assert.equal(p.on, 'worker');
  assert.equal(stateText(p, NOW, fmt), '工人「改看板」在等：等内存≥8GB，已等 12 分钟');
  const quota = derive({ workers: [worker({ resume: { reason: 'quota', at: NOW + 60 * MIN, since: NOW - MIN } })] });
  assert.equal(stateText(quota, NOW, fmt), '工人「改看板」额度用完，01:49 自动继续');
});

test('在跑但超过 10 分钟无动作、没声明在等什么：已停；10 分钟内算在干活', () => {
  const w = worker({ running: true, lastAt: NOW - 9 * MIN });
  assert.equal(derive({ workers: [w] }).kind, 'working');
  const s = derive({ workers: [{ ...w, lastAt: NOW - 11 * MIN }] });
  assert.equal(s.kind, 'stopped');
  assert.equal(s.reason, 'idle');
  assert.equal(pushWorthy(s), false);
});

test('等你 / 暂停 / 先放着：确定的一类', () => {
  assert.equal(derive({ task: task({ awaiting: { text: '要不要保留？', since: NOW } }) }).on, 'user');
  assert.equal(derive({ task: task({ confirm: { id: 'c', action: 'merge', sessionId: 'w1', at: NOW, text: '合并' } }) }).on, 'user');
  assert.equal(derive({ task: task({ pauseState: { at: NOW, stopped: [] } }) }).on, 'parked');
  assert.notEqual(derive({ task: task({ done: { id: 'd', text: '好了', since: NOW } }) })?.on, 'close'); // 旧数据残留的待关闭标记不再算一类
  const switchWait = { id: 'pick', model: 'opus', backup: 'gpt-6', mode: 'ask' as const, since: NOW, reason: 'quota' };
  assert.equal(derive({ task: task({ switchWait }) }).on, 'user');
  assert.equal(derive({ task: task({ switchWait: { ...switchWait, backup: undefined } }) }).on, 'parked');
  assert.match(derive({ task: task({ switchWait, pauseState: { at: NOW, stopped: [] } }) }).text, /暂停/);
});

test('一轮聊完：等你接着说；会话被停止：已停；没有执行会话：已停', () => {
  const next = derive({ workers: [worker({ outcome: 'done', finishedAt: NOW - 20 * MIN, lastAt: NOW - 20 * MIN })] });
  assert.equal(next.on, 'next');
  assert.equal(derive({ workers: [worker({ outcome: 'stopped' })] }).kind, 'stopped');
  assert.equal(derive({}).kind, 'stopped');
  assert.equal(derive({ workers: [worker({ outcomeText: '要不要删旧表？', decisionSince: NOW - MIN, outcome: 'asking' })] }).on, 'user');
});

test('工人结果：outcome 由会话信息算', () => {
  assert.equal(workerOutcome({ state: 'error' }), 'failed');
  assert.equal(workerOutcome({ state: 'idle', pending: { kind: 'failed', text: 'x' } }), 'failed');
  assert.equal(workerOutcome({ state: 'idle', done: { summary: 'ok' } }), 'done');
  assert.equal(workerOutcome({ state: 'stopped' }), 'stopped');
  assert.equal(workerOutcome({ state: 'idle', pending: { kind: 'decision', text: '?' } }), 'asking');
});

test('中途声明“在等条件”后又干活、最后没再声明就停了：那条 waiting 过时，不算在等', () => {
  const waitRep = { kind: 'report', status: 'waiting', text: '等内存，每5分钟查一次', waitingFor: '等可用内存≥8GB' };
  const turn = [
    { kind: 'tool', name: 'Bash' },
    { kind: 'tool', name: 'mcp__errand__report_status' },
    waitRep,
    { kind: 'tool_result', ok: true },
    { kind: 'tool', name: 'Bash' },
    { kind: 'tool_result', ok: false, output: 'cancelled' },
    { kind: 'text', text: '好的，我停下等你的指示。' },
  ];
  assert.equal(turnReport(turn), undefined);
  // 最后声明的 waiting 之后只有文字、工具结果：照常算在等
  assert.equal(turnReport([{ kind: 'tool', name: 'Bash' }, waitRep, { kind: 'tool_result', ok: true }, { kind: 'text', text: '在等内存' }]), waitRep);
  // 轮询中途声明过、最后又声明了一次：用最后那次
  const last = { ...waitRep, text: '还在等内存' };
  assert.equal(turnReport([waitRep, { kind: 'tool', name: 'Bash' }, last]), last);
  // 别的声明（done / 需要决定）不受影响
  const done = { kind: 'report', status: 'done', text: '做完了' };
  assert.equal(turnReport([done, { kind: 'tool', name: 'Bash' }]), done);
  assert.equal(turnReport([{ kind: 'text', text: 'x' }]), undefined);
});
