import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InjectTracker, injectRefusal } from './inject';
import { InputChannel } from './turnend';

test('插话送达：新一轮第一条 assistant 带的 uuid 对上才算', () => {
  const t = new InjectTracker();
  t.add('a');
  t.add('b');
  assert.deepEqual(t.onMessage({ type: 'assistant', user_message_uuid: 'x' }), []);
  // 子代理的消息不算
  assert.deepEqual(t.onMessage({ type: 'assistant', parent_tool_use_id: 't1', user_message_uuid: 'a' }), []);
  assert.deepEqual(t.onMessage({ type: 'result' }), []);
  // 几条合成一轮时看 user_message_uuids
  assert.deepEqual(t.onMessage({ type: 'assistant', user_message_uuid: 'b', user_message_uuids: ['a', 'b'] }), ['a', 'b']);
  assert.equal(t.size, 0);
  // 同一条不重复报
  assert.deepEqual(t.onMessage({ type: 'assistant', user_message_uuid: 'a' }), []);
});

test('进程结束：没送达的全部取出（报失败、放回排队）', () => {
  const t = new InjectTracker();
  t.add('a');
  assert.deepEqual(t.onMessage({ type: 'assistant', user_message_uuid: 'a' }), ['a']);
  t.add('c');
  assert.deepEqual(t.drain(), ['c']);
  assert.equal(t.size, 0);
});

test('不能插话的情况', () => {
  const ok = { live: true, parked: false, ended: false, canResume: true, sameModel: true };
  assert.equal(injectRefusal(ok), undefined);
  assert.match(injectRefusal({ ...ok, parked: true })!, /结束/);
  assert.match(injectRefusal({ ...ok, ended: true })!, /结束/);
  assert.match(injectRefusal({ ...ok, live: false })!, /结束/);
  assert.match(injectRefusal({ ...ok, canResume: false })!, /系统的执行消息/);
  assert.match(injectRefusal({ ...ok, sameModel: false })!, /模型/);
});

test('输入流：插话带 priority now 和 uuid', async () => {
  const ch = new InputChannel();
  ch.push('第一条');
  ch.push('插话', { priority: 'now', uuid: '00000000-0000-0000-0000-000000000001' });
  ch.end();
  const got = [];
  for await (const m of ch) got.push(m);
  assert.equal(got.length, 2);
  assert.equal(got[0].priority, undefined);
  assert.equal(got[1].priority, 'now');
  assert.equal(got[1].uuid, '00000000-0000-0000-0000-000000000001');
  assert.equal(ch.push('关了'), false);
});
