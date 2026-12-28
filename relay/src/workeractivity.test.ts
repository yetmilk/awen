// 主会话在等子任务（时间线上十几分钟没新事件，但电脑端一直报“还在动”）：看板不能判已停（12-17 #235）
// npx tsx --test src/workeractivity.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { TASK_STATE, boardGroup, deriveTaskState, type TSView } from './taskstate';
import { noteWorkerActivity, resetWorkerActivity, workerLastAt } from './workeractivity';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const task: TaskInfo = { id: 't235', title: '重新定义「项目」概念', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 120 * MIN, updatedAt: NOW - 17 * MIN, createdBy: 'user', direct: true };
// 工人 16:15 派了子任务，之后时间线上再没有新事件（子代理的消息不进时间线）
const meta = { id: 'w1', title: 'Implement project+location model', updatedAt: NOW - 16 * MIN };

const board = (lastAt: number) =>
  deriveTaskState({ now: NOW, task, workers: [{ id: 'w1', title: meta.title, running: true, lastAt, online: true }] } satisfies TSView, { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN })!;

test('只看时间线：主会话等子任务 16 分钟，会被判成已停（改之前的样子）', () => {
  resetWorkerActivity();
  assert.equal(workerLastAt(meta), meta.updatedAt);
  const s = board(workerLastAt(meta));
  assert.equal(s.kind, 'stopped');
  assert.equal(boardGroup(s), 'stopped');
});

test('子任务一直在动（电脑端报 activity）：看板是在干活，不进“已停 / 需要你”', () => {
  resetWorkerActivity();
  noteWorkerActivity('w1', NOW - 30_000);
  assert.equal(workerLastAt(meta), NOW - 30_000);
  const s = board(workerLastAt(meta));
  assert.equal(s.kind, 'working');
  assert.equal(boardGroup(s), 'running');
});

test('子任务也不动了（最后一次 activity 已过 10 分钟）：照样判已停', () => {
  resetWorkerActivity();
  noteWorkerActivity('w1', NOW - 11 * MIN);
  assert.equal(board(workerLastAt(meta)).kind, 'stopped');
});

test('旧的 activity 不会把时间往回拨；时间线更新得更晚时用时间线', () => {
  resetWorkerActivity();
  noteWorkerActivity('w1', NOW - 2 * MIN);
  noteWorkerActivity('w1', NOW - 5 * MIN);
  assert.equal(workerLastAt(meta), NOW - 2 * MIN);
  assert.equal(workerLastAt({ id: 'w1', updatedAt: NOW - MIN }), NOW - MIN);
  assert.equal(workerLastAt({ id: 'other', updatedAt: NOW - 20 * MIN }), NOW - 20 * MIN);
});

test('Awen 巡查记账（sup_round / notice）刷新 updatedAt 时，workerAt 保持不变，不把静默卡死重置成在干活', () => {
  resetWorkerActivity();
  const hungMeta = { id: 'w2', updatedAt: NOW, workerAt: NOW - 15 * MIN };
  assert.equal(workerLastAt(hungMeta), NOW - 15 * MIN);
  const s = board(workerLastAt(hungMeta));
  assert.equal(s.kind, 'stopped');
  assert.equal(s.reason, 'idle');
  // 真正有子活动心跳或新执行事件进来时，立刻回到在干活
  noteWorkerActivity('w2', NOW - 10_000);
  assert.equal(board(workerLastAt(hungMeta)).kind, 'working');
});
