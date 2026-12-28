import test from 'node:test';
import assert from 'node:assert/strict';
import { processTasks, wakeTasks } from './chatprocess';

const byNo = (n: number) => (n === 484 ? 't484' : n === 500 ? 't500' : undefined);
const w = (o: object) => wakeTasks({ kind: 'timer', about: 'other', note: '', ...o }, byNo);

test('定时属于哪个事项：写了 taskId 的、只提到一个编号的算；待办、每天的安排、提醒你的不算', () => {
  assert.deepEqual(w({ taskId: 't1', note: '看看合了没' }), ['t1']);
  assert.deepEqual(w({ note: '看 #484 部署完没有' }), ['t484']);
  assert.deepEqual(w({ note: '对比 #484 和 #500' }), []);
  assert.deepEqual(w({ note: '每天 9:00 排今天的待办' }), []);
  assert.deepEqual(w({ about: 'todo', taskId: 't1', note: '看待办' }), []);
  assert.deepEqual(w({ kind: 'todo', note: '#484' }), []);
  assert.deepEqual(w({ taskId: 't1', note: '提醒用户 #484 今天要签字' }), []);
  assert.deepEqual(w({ taskId: 't1', note: '看语音卡顿，结果在聊天里告诉用户' }), [], '旧定时：备注写了要在聊天里说');
  assert.deepEqual(w({ taskId: 't1', note: '看部署好没有', user: true }), [], '用户让她到点告诉他的');
  assert.deepEqual(w({ taskId: 't1', note: '给用户发一条', user: false }), ['t1']);
  assert.deepEqual(w({ note: '#99 不存在' }), []);
});

test('过程话写哪：后台轮、每个来源都属于事项的才写事项页', () => {
  assert.deepEqual(processTasks({ userMsgs: 0, from: [['a']] }), ['a']);
  assert.deepEqual(processTasks({ userMsgs: 1, from: [['a']] }), [], '你说了话的那一轮照常在聊天里回');
  assert.deepEqual(processTasks({ userMsgs: 0, from: [['a'], []] }), [], '有一个是要在聊天里说的（你问的查询 / 收件箱 / 每天的安排）');
  assert.deepEqual(processTasks({ userMsgs: 0, from: [] }), []);
  assert.deepEqual(processTasks({ userMsgs: 0 }), []);
  assert.deepEqual(processTasks({ userMsgs: 0, from: [['a']] }, { final: true }), [], '交差留在聊天');
  assert.deepEqual(processTasks({ userMsgs: 0, from: [['a']] }, { media: true }), [], '验收视频留在聊天');
});

test('几个事项一起看的：说到哪个写哪个，没说清的都写', () => {
  const r = { userMsgs: 0, from: [['a'], ['b'], ['a']] };
  assert.deepEqual(processTasks(r, { cited: ['b', 'c'] }), ['b']);
  assert.deepEqual(processTasks(r, { cited: ['c'] }), ['a', 'b']);
});
