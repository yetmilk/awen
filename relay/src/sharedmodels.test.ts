import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SharedPush, toShared } from './sharedmodels';
import type { Borrowable } from './collaboration';

const b = (o: Partial<Borrowable> = {}): Borrowable => ({ id: 'o1', owner: '刘玉辰', model: 'claude-opus-5-5', machine: 'MacBook Air', expires: null, automatic: true, ...o });

test('toShared 只留界面要的字段', () => {
  assert.deepEqual(toShared([b({ trusted: true, problem: '对方电脑不在线' })]), [{ id: 'o1', owner: '刘玉辰', model: 'claude-opus-5-5', machine: 'MacBook Air', expires: null, problem: '对方电脑不在线' }]);
});

test('只推给在线、认 local_models 的电脑；没变不重推；连上时强推', () => {
  const sent: string[] = [];
  let list = [b()];
  const ms = [
    { key: 'a/1', accountId: 'a', ws: {}, features: ['local_models'] },
    { key: 'a/2', accountId: 'a', ws: {}, features: [] },
    { key: 'a/3', accountId: 'a', features: ['local_models'] },
  ];
  const p = new SharedPush({ machines: () => ms, accounts: () => ['a'], borrowable: () => list, send: (m, msg) => sent.push(`${m.key}:${msg.shared.length}`) });
  p.push('a');
  assert.deepEqual(sent, ['a/1:1']);
  p.tick();
  assert.deepEqual(sent, ['a/1:1']);
  list = [];
  p.tick();
  assert.deepEqual(sent, ['a/1:1', 'a/1:0']);
  p.push('a', ms[0]);
  assert.deepEqual(sent, ['a/1:1', 'a/1:0', 'a/1:0']);
});
