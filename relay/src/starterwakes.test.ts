import test from 'node:test';
import assert from 'node:assert/strict';
import { MORNING, STARTER_WAKES, WEEKLY, nothingToSee, starterWakes } from './starterwakes';
import { TodoWakes, WAKE } from './todowake';

const TZ = 'Asia/Shanghai', NOW = Date.UTC(2026, 11, 22, 4); // 周二 12:00
const H = 3600_000;

test('新账号默认挂早上和每周两个；取消了不会再挂回来（只在接第一台电脑时挂）；已有同名的不动', () => {
  const w = new TodoWakes(null);
  starterWakes(w, 'u', NOW);
  assert.deepEqual(w.list('u').map((x) => x.id), STARTER_WAKES.map((x) => x.id));
  w.set('u', { id: MORNING, daily: '08:00', note: '改早了' }, NOW);
  starterWakes(w, 'u', NOW);
  assert.equal(w.list('u').find((x) => x.id === MORNING)!.daily, '08:00');
  assert.equal(w.list('u').length, 2);
});
test('没什么可看的那次不叫她；有的才叫；每周的在周日晚上 8 点', () => {
  const w = new TodoWakes(null);
  starterWakes(w, 'u', NOW);
  const at9 = Date.UTC(2026, 11, 23, 1, 1);
  assert.equal(w.tick('u', at9, TZ, (x) => nothingToSee(x, { todos: 0, week: 0 })), false);
  assert.equal(w.tick('u', at9 + 60_000, TZ, () => false), false, '跳过的这次不补叫');
  assert.equal(w.tick('u', at9 + 24 * H, TZ, (x) => nothingToSee(x, { todos: 2, week: 0 })), true);
  w.end('u', w.pending('u').map((x) => x.id), true);
  const sun = Date.UTC(2026, 11, 27, 12, 1);
  assert.equal(w.tick('u', sun, TZ, (x) => nothingToSee(x, { todos: 0, week: 3 })), true);
  assert.match(w.pending('u')[0].note, /这一周/);
  assert.equal(nothingToSee({ id: WEEKLY }, { todos: 5, week: 0 }), true);
  assert.equal(nothingToSee({ id: 'wk1' }, { todos: 0, week: 0 }), false);
});
test('用户自己加的待办：攒几秒就叫，连着加的合成一次；不占“有变化”的次数，到上限才照旧攒', () => {
  const w = new TodoWakes(null);
  w.change('u', '加了 a', NOW, 'a');
  assert.equal(w.tick('u', NOW + 5000, TZ), false);
  w.change('u', '加了 b', NOW + 8000, 'b');
  assert.equal(w.tick('u', NOW + 14_000, TZ), false, '他还在加');
  assert.equal(w.tick('u', NOW + 8000 + WAKE.addDelayMs, TZ), true);
  assert.equal(w.pending('u')[0].note, '加了 a；加了 b');
  w.end('u', w.pending('u').map((x) => x.id), true);
  for (let i = 0; i < WAKE.addMax - 1; i++) { const t = NOW + (i + 1) * 60_000; w.change('u', 'x' + i, t, 'x'); if (w.tick('u', t + WAKE.addDelayMs, TZ)) w.end('u', w.pending('u').map((x) => x.id), true); }
  const t = NOW + 2 * H;
  w.change('u', '超了', t, 'z');
  assert.equal(w.tick('u', t + WAKE.addDelayMs, TZ), false);
  assert.equal(w.tick('u', t + WAKE.eventDelayMs, TZ), true);
});
