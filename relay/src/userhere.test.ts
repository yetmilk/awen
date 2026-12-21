// 你本人正在事项里（userhere.ts）：开着哪个事项页、在事项里刚说过什么，给 Awen 的事实
import assert from 'node:assert/strict';
import test from 'node:test';
import { HERE, UserHere } from './userhere';

const hm = (ts: number) => `t${ts}`;

test('开着事项页：有事实；切走 / 断开就没了', () => {
  const u = new UserHere();
  const ws = {};
  u.view(ws, 'a', 'T1', 100);
  assert.equal(u.viewingSince('a', 'T1', 100), 100);
  assert.deepEqual(u.facts('a', 'T1', hm, 200), ['用户本人现在正开着这个事项的页面（t100 打开的）']);
  u.view(ws, 'a', 'T1', 150); // 同一个事项再报一次：不改开始时间
  assert.equal(u.viewingSince('a', 'T1', 150), 100);
  assert.equal(u.viewingSince('b', 'T1', 150), undefined, '别的账号不算');
  assert.equal(u.viewingSince('a', 'T1', 150 + HERE.viewTtlMs + 1), undefined, '网页很久没再报：不算开着');
  u.view(ws, 'a', null);
  assert.equal(u.viewingSince('a', 'T1', 160), undefined);
  u.view(ws, 'a', 'T1', 300);
  u.drop(ws);
  assert.deepEqual(u.facts('a', 'T1', hm, 400), []);
});

test('在事项里说过的话：最近的才给她看，只留最后几句', () => {
  const u = new UserHere();
  for (let i = 0; i < 5; i++) u.spoke('a', 'T1', `第${i}句\n换行`, 1000 + i);
  const f = u.facts('a', 'T1', hm, 2000);
  assert.equal(f.length, HERE.keep);
  assert.match(f[0], /t1002 在这个事项页里直接对执行 AI 说：「第2句 换行」/);
  assert.deepEqual(u.facts('a', 'T1', hm, 1004 + HERE.recentMs + 1), [], '过了“最近”就不算');
});

test('这段停顿里你动过这个事项（兜底用）', () => {
  const u = new UserHere();
  u.spoke('a', 'T1', '做完先给我看', 5000);
  assert.equal(u.activeSince('a', 'T1', 4000, 6000), true);
  assert.equal(u.activeSince('a', 'T1', 5001, 6000), false, '停顿开始以前说的不算');
  assert.equal(u.activeSince('a', 'T1', 4000, 5000 + HERE.recentMs + 1), false, '过了“最近”照常兜底');
  u.view({}, 'a', 'T1', 7000);
  assert.equal(u.activeSince('a', 'T1', 9000, 9500), true, '正开着也算');
});
