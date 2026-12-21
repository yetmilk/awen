import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESULT_QUIET, resultGate } from './resultquiet';

test('同样的结果不发第二遍（12-19 #232 10:48 / 10:53）', () => {
  const t = '12-19 10:48 核对：03:45 之后游戏 SDK 没有新发版批次。';
  const a = resultGate(undefined, t, '2026/12/19', 1, false);
  assert.ok(a.send);
  if (!a.send) return;
  const b = resultGate(a.next, t + '\n', '2026/12/19', 2, false);
  assert.deepEqual(b, { send: false, why: 'same' });
  assert.ok(resultGate(a.next, t, '2026/12/19', 3, true).send, '做完了：内容一样也要说一声');
});

test('同一事项一天最多几条“有结果了”，做完了 / 办不成不受限，第二天重新算', () => {
  let prev;
  for (let i = 0; i < RESULT_QUIET.dayMax; i++) {
    const r = resultGate(prev, '结果 ' + i, '2026/12/19', i, false);
    assert.ok(r.send);
    if (r.send) prev = r.next;
  }
  assert.deepEqual(resultGate(prev, '又一条', '2026/12/19', 9, false), { send: false, why: 'cap' });
  assert.ok(resultGate(prev, '做完了', '2026/12/19', 9, true).send);
  assert.ok(resultGate(prev, '又一条', '2026/12/20', 9, false).send);
});

test('同一段（开始 / 重新打开以来）只在聊天里交一次差，后面的只在事项里；关掉 / 办不成、转进去的话照发；重新打开算新的一段', () => {
  const a = resultGate(undefined, '核对完了', '2026/12/19', 1, false, 100);
  assert.ok(a.send);
  if (!a.send) return;
  assert.equal(a.next.ep, 100);
  assert.deepEqual(resultGate(a.next, '又核对了一次，没变化', '2026/12/19', 2, false, 100), { send: false, why: 'again' });
  assert.ok(resultGate(a.next, '关掉了', '2026/12/19', 3, true, 100).send, '关掉时的做完了照发');
  const asked = resultGate(a.next, '你在聊天里问的：查到了', '2026/12/19', 4, false);
  assert.ok(asked.send, '你在聊天里转进去的话要回你');
  if (asked.send) assert.equal(asked.next.ep, 100, '不按段算的那条不改段');
  assert.ok(resultGate(a.next, '重新打开后做完了', '2026/12/19', 5, false, 200).send);
});
