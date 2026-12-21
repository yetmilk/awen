// 事项执行 AI 没说清楚（unreported）归 Awen：npx tsx --test src/unclear.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { TaskInfo } from '../../shared/protocol';
import { dupOfPending } from './askdedup';
import { awenHolds } from './ball';
import { TASK_STATE, boardGroup, deriveTaskState, type TSView, type TSWorker } from './taskstate';
import { awenOwnsUnclear } from './unclear';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const cfg = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
const handoff = { endpoint: 'deploy', text: '上线', at: NOW - 600 * MIN } as unknown as TaskInfo['handoff'];
const task = (x: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't1', title: '过滤卡片', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW - 60 * MIN, createdBy: 'user', direct: true, handoff, ...x });
const worker = (x: Partial<TSWorker> = {}): TSWorker => ({ id: 'w1', title: '执行', running: false, lastAt: NOW - 30 * MIN, finishedAt: NOW - 30 * MIN, online: true, ...x });
const derive = (t: TaskInfo, w: TSWorker) => deriveTaskState({ now: NOW, task: t, workers: [w] } as TSView, cfg)!;

test('awenOwnsUnclear：只有属于事项的“没说清楚”归 Awen', () => {
  assert.equal(awenOwnsUnclear({ kind: 'unreported' }, { direct: true }), true);
  assert.equal(awenOwnsUnclear({ kind: 'unreported' }, undefined), false, '不属于事项的普通会话照常找你');
  assert.equal(awenOwnsUnclear({ kind: 'unreported' }, { direct: false }), false);
  for (const kind of ['decision', 'blocked', 'failed', 'review']) assert.equal(awenOwnsUnclear({ kind }, { direct: true }), false, kind);
  assert.equal(awenOwnsUnclear(undefined, { direct: true }), false);
});

test('看板：Awen 看管的事项执行 AI 没说清楚 = 等 Awen（球在她手里，补叫才会触发），不是等你', () => {
  const b = derive(task(), worker({ outcome: 'asking', outcomeText: '跑完了 subagent', unclear: true }));
  assert.equal(b.kind, 'waiting');
  assert.equal(b.on, 'awen');
  assert.match(b.text, /^等 Awen 看下一步/);
  assert.notEqual(boardGroup(b), 'ask', '不算进“等你”');
  assert.ok(awenHolds(b), 'ballOwe 只在球在她手里时记账');
});

test('看板：讨论方案中 / 没有终点的事项没说清楚 = 等你接着说（不进“等你”组）', () => {
  const plan = derive(task({ discussing: true } as Partial<TaskInfo>), worker({ outcome: 'asking', outcomeText: '方案 A / B', unclear: true }));
  assert.equal(plan.on, 'next');
  assert.match(plan.text, /^讨论中，等你接着说：方案 A/);
  const noEnd = derive(task({ handoff: undefined }), worker({ outcome: 'asking', outcomeText: '好了', unclear: true }));
  assert.equal(noEnd.on, 'next');
  assert.equal(awenHolds(noEnd), false);
});

test('看板：执行 AI 问你 / 卡住照旧是等你', () => {
  const b = derive(task(), worker({ outcome: 'asking', outcomeText: '选 A 还是 B', decisionSince: NOW - 5 * MIN }));
  assert.equal(b.on, 'user');
  assert.equal(boardGroup(b), 'ask');
});

test('网页 needsfilter.js 和 unclear.ts 规则一致', () => {
  const ctx = { window: {} as { AwenNeedsFilter?: { hidden: (s: unknown, tasks: unknown) => boolean } } };
  vm.runInNewContext(fs.readFileSync(new URL('../public/needsfilter.js', import.meta.url), 'utf8'), ctx);
  const hidden = ctx.window.AwenNeedsFilter!.hidden;
  const tasks = [{ id: 't1', direct: true, sessionIds: ['a'] }, { id: 't2', direct: false, sessionIds: ['b'] }];
  for (const kind of ['unreported', 'decision', 'blocked', 'failed'])
    for (const sid of ['a', 'b', 'c']) {
      const owner = tasks.find(t => t.sessionIds.includes(sid));
      assert.equal(hidden({ id: sid, pending: { kind } }, tasks), awenOwnsUnclear({ kind }, owner), `${kind} ${sid}`);
    }
  assert.equal(hidden({ id: 'a' }, tasks), false);
  assert.equal(hidden({ id: 'a', pending: { kind: 'unreported' } }, undefined), false);
});

test('Awen 挂的待你处理：会话上只是“没说清楚”时不算已经在等你（照挂）', () => {
  assert.equal(dupOfPending(false, { kind: 'unreported' }), false);
  assert.equal(dupOfPending(false, { kind: 'decision' }), true);
});
