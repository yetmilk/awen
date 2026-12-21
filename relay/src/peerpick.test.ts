import test from 'node:test';
import assert from 'node:assert/strict';
import { peerModelsSection, pickBorrowed } from './peerpick';
import type { Borrowable } from './collaboration';

const b = (x: Partial<Borrowable>): Borrowable => ({ id: 'o1', owner: 'yetmilk', model: 'gpt-5.5', machine: '家里Mac', expires: null, automatic: true, ...x });
const D = (t: unknown) => String(t);

test('没有授权就不列', () => {
  assert.equal(peerModelsSection([], D), '');
});

test('列出谁的哪个型号、能不能用', () => {
  const s = peerModelsSection([b({}), b({ id: 'o2', model: 'claude-opus-5-5', problem: '对方电脑离线' })], D);
  assert.match(s, /yetmilk · gpt-5\.5 · 对方电脑「家里Mac」 · 持续到对方撤销 · 改文件、跑测试要用户在事项里点允许 · 现在能用/);
  assert.match(s, /claude-opus-5-5 .* 现在用不了：对方电脑离线/);
});

test('按用户名和型号挑授权', () => {
  const list = [b({}), b({ id: 'o2', model: 'claude-opus-5-5' })];
  assert.equal(pickBorrowed(list, 'yetmilk', 'claude-opus-5-5').id, 'o2');
  assert.equal(pickBorrowed(list, 'o1').id, 'o1');
  assert.throws(() => pickBorrowed(list, 'yetmilk'), /不止一个.*gpt-5\.5、claude-opus-5-5/);
  assert.throws(() => pickBorrowed(list, 'yetmilk', 'gpt-5.4'), /没有授权 gpt-5\.4/);
  assert.throws(() => pickBorrowed(list, 'bob'), /没有「bob」.*yetmilk/);
});

test('不写型号时只有一个能用的就用它', () => {
  const list = [b({ problem: '对方电脑现在没有这个型号（可能没登录对应的订阅）' }), b({ id: 'o2', model: 'claude-opus-5-5' })];
  assert.equal(pickBorrowed(list, 'yetmilk').id, 'o2');
});

test('用不了就报原因、不开', () => {
  assert.throws(() => pickBorrowed([b({ problem: '对方电脑离线' })], 'yetmilk', 'gpt-5.5'), /现在用不了：对方电脑离线。没有开事项/);
});
