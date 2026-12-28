import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecision } from './manager';
import { parseWatch, scheduleWatch } from './taskwatch';
import { TodoWakes, wakeSection } from './todowake';
import { wakeBoard } from './wakeboard';

const plan = { reason: '观察缓存', baseline: '10:00 命中率 41%', check: '查命中率', delay_min: 60 };

test('只采纳 done 同轮完整的观察计划，忽略无效时间和缺失基线', () => {
  const decide = (action: string, watch: unknown) => parseDecision(JSON.stringify({ action, watch }));
  assert.deepEqual(decide('done', plan), { action: 'done', reason: '', watch: parseWatch(plan) });
  assert.deepEqual(decide('none', plan), { action: 'none' });
  for (const w of [{ baseline: '' }, { delay_min: 0 }, { delay_min: 1.5 }, { at: '2026-12-23T12:00:00Z' }]) {
    assert.deepEqual(decide('done', { ...plan, ...w }), { action: 'done', reason: '' });
  }
  const at = '2026-12-23T20:30:00+08:00';
  assert.deepEqual(parseWatch({ ...plan, delay_min: undefined, at }), {
    reason: plan.reason,
    baseline: plan.baseline,
    check: plan.check,
    at: Date.parse(at),
  });
});

test('关单后仍可查看、撤回和复查，按账号隔离，唤醒保留原事项和证据', () => {
  const w = new TodoWakes(null);
  const now = Date.now(),
    at = now + 60000;
  const x = scheduleWatch(w, 'a', 'task1', parseWatch(plan)!, at, now);
  assert.equal(w.cancel('b', x.id), false);
  const tasks = [{ id: 'task1', status: 'closed', title: '缓存', no: 3 }];
  assert.deepEqual(wakeBoard({ tasks, wakes: w.list('a'), todos: [] }), [
    {
      id: 'w:' + x.id,
      src: 'awen',
      source: 'awen',
      kind: 'watch',
      taskId: 'task1',
      taskTitle: '缓存',
      taskNo: 3,
      at,
      note: x.note,
    },
  ]);
  assert.ok(w.cancel('a', x.id));
  assert.ok(!w.tick('a', at, 'Asia/Taipei'));
  w.restore('a', x);
  w.set('a', { id: x.id, at, note: x.note }, now);
  assert.ok(w.tick('a', at, 'Asia/Taipei'));
  assert.equal(w.list('a').length, 0);
  const text = wakeSection(w.pending('a'), () => '11:00', String);
  assert.match(text, /事项复查.*task:task1.*基线：10:00 命中率 41%.*核查：查命中率/);
  w.end(
    'a',
    w.pending('a').map((d) => d.id),
    true,
  );
  assert.ok(!w.tick('a', at + 1, 'Asia/Taipei'));
});
