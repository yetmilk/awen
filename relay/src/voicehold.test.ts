import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceHold } from './voicehold';

test('接着说：拦住旧的几句，新的一句到了就放开', () => {
  const h = new VoiceHold(() => assert.fail('不该到期'));
  h.hold('a', 't1');
  h.hold('a', 't2');
  assert.ok(h.active('a') && h.covers('a', 't1') && h.covers('a', 't2'));
  assert.ok(!h.covers('a', 't3') && !h.covers('a', undefined) && !h.active('b'));
  assert.equal(h.release('a'), true);
  assert.equal(h.release('a'), false);
  assert.ok(!h.active('a') && !h.covers('a', 't1'));
  assert.ok(h.late('a', 't1') && !h.late('a', 't3')); // 放开后才转完的那句还认得出来
  h.forget('a');
  assert.ok(!h.late('a', 't1'));
});

test('新的一句一直没来：到时间自己放开，旧的照常处理', async () => {
  const fired: string[] = [];
  const h = new VoiceHold((acc) => fired.push(acc), 20);
  h.hold('a', 't1');
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(fired, ['a']);
  assert.equal(h.active('a'), false);
});
