// 设置 › 自动唤醒：定时分类（待办 / 提醒）、三处并成一张表、按 id 取消；醒来那一节的标题按类型分
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TodoWakes, wakeKindOf, wakeSection } from './todowake';
import { wakeBoard, wakeCancel } from './wakeboard';

const NOW = Date.UTC(2026, 11, 21, 2, 0);

test('分类：显式 kind 为准；没写时挂在待办上的算 todo，否则 other；同 id 改时保留原来的', () => {
  const w = new TodoWakes(null);
  assert.equal(w.set('u', { daily: '20:00', note: '居家健身提醒' }, NOW).kind, 'other');
  assert.equal(w.set('u', { daily: '09:00', note: '过一遍待办', kind: 'todo' }, NOW).kind, 'todo');
  assert.equal(w.set('u', { at: NOW + 3600_000, todoId: 't1', note: '备材料' }, NOW).kind, 'todo');
  const x = w.set('u', { daily: '21:00', note: '收尾', kind: 'todo' }, NOW);
  assert.equal(w.set('u', { id: x.id, daily: '21:30', note: '收尾' }, NOW).kind, 'todo');
  assert.throws(() => w.set('u', { daily: '10:00', note: 'x', kind: 'life' }, NOW), /kind 只能是 todo、watch 或 other/);
});

test('旧数据没 kind：读盘时按待办 / 其他归好（线上 12-21 那三条）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
  fs.writeFileSync(path.join(dir, 'u.json'), JSON.stringify({ wakes: [
    { id: 'a', daily: '09:00', note: '早 9 点例行看待办：排好今天先后', createdAt: 1 },
    { id: 'b', daily: '21:00', note: '晚 9 点待办收尾', createdAt: 1 },
    { id: 'c', daily: '20:00', note: '每晚 20:00 居家健身提醒（哑铃+哑铃凳+高位下拉）', createdAt: 1 },
  ], due: [], changes: [], events: { day: '', n: 0 }, seq: 3 }));
  const w = new TodoWakes(dir);
  assert.deepEqual(w.list('u').map((x) => x.kind), ['todo', 'todo', 'other']);
  assert.equal(wakeKindOf({ note: '随便' }), 'other');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('醒来那一节：全是待办写“来看待办”，全是提醒不写待办，混着两样都写；每行标类型', () => {
  const fmt = () => '20:00', D = (x: unknown) => String(x);
  const todo = { id: 'd1', kind: 'timer' as const, about: 'todo' as const, at: NOW, note: '排待办', tries: 0 };
  const other = { id: 'd2', kind: 'timer' as const, about: 'other' as const, at: NOW, note: '健身提醒', tries: 0 };
  assert.match(wakeSection([todo], fmt, D), /^## 叫醒你来看待办（1 件）/);
  const o = wakeSection([other], fmt, D);
  assert.match(o, /^## 你挂的定时到点了（1 件）/);
  assert.doesNotMatch(o.split('\n')[0], /待办/);
  assert.match(o, /你挂的定时 · 提醒\] 健身提醒/);
  assert.match(wakeSection([todo, other], fmt, D), /^## 你挂的定时到点了 \/ 来看待办（2 件）/);
  // 到点时带上归属
  const w = new TodoWakes(null);
  w.set('u', { at: NOW + 60_000, note: '喝水提醒' }, NOW);
  w.tick('u', NOW + 61_000, 'Asia/Shanghai');
  assert.equal(w.pending('u')[0].about, 'other');
});

test('一张表：Awen 挂的、待办上没叫过的叫醒、没关的事项回头看；每天的在前', () => {
  const v = wakeBoard({
    wakes: [{ id: 'k2', daily: '21:00', note: '收尾', kind: 'todo', createdAt: 1 }, { id: 'k1', daily: '20:00', note: '健身', createdAt: 1 }],
    todos: [
      { id: 't1', title: '定狼王 Boss 方案', wake: { at: NOW + 5000, note: '备材料' } },
      { id: 't2', title: '叫过了', wake: { at: NOW - 5000, firedAt: NOW - 5000 } },
      { id: 't3', title: '做完了', done: true, wake: { at: NOW + 5000 } },
    ],
    tasks: [
      { id: 'x1', no: 7, title: '自动唤醒管理页', status: 'working', followUps: [{ id: 'f1', at: NOW, note: '核对新进程', after: 'restart', due: NOW + 900_000, machineName: 'MacBook' }] },
      { id: 'x2', title: '关了的', status: 'closed', followUps: [{ id: 'f2', at: NOW, note: 'x', after: 'minutes', due: NOW + 60_000 }] },
    ],
  });
  assert.deepEqual(v.map((x) => x.id), ['w:k1', 'w:k2', 't:t1', 'f:x1:f1']);
  assert.deepEqual(v.map((x) => x.kind), ['other', 'todo', 'todo', 'follow']);
  assert.equal(v[2].todoTitle, '定狼王 Boss 方案');
  assert.equal(v[3].after, 'restart');
  assert.equal(v[3].taskNo, 7);
});

test('取消：按前缀交给对应那处；认不出的报错', () => {
  const got: string[] = [];
  const d = { awen: (id: string) => (got.push('a:' + id), true), todo: (id: string) => (got.push('t:' + id), true), follow: (t: string, f: string) => (got.push(`f:${t}/${f}`), true) };
  wakeCancel('w:k1', d);
  wakeCancel('t:t1', d);
  wakeCancel('f:task-1:abc-def', d);
  assert.deepEqual(got, ['a:k1', 't:t1', 'f:task-1/abc-def']);
  assert.throws(() => wakeCancel('zz', d), /认不出/);
});

test('撤销取消：原样放回，不重复叫', () => {
  const w = new TodoWakes(null);
  const x = w.set('u', { daily: '20:00', note: '健身' }, NOW);
  w.cancel('u', x.id);
  assert.equal(w.list('u').length, 0);
  w.restore('u', x);
  w.restore('u', x);
  assert.deepEqual(w.list('u').map((y) => y.id), [x.id]);
});
