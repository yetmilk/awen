import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReplyingUser, movedBy, tailPlace } from './roundtext';

const base = { ok: true, posted: false, userMsgs: 0, text: '这轮没有需要我办的事，我不重复发。' };

test('后台轮没 post_message：最后那段话只记在后台，不进聊天', () => {
  assert.equal(tailPlace(base), 'back');
});
test('用户发消息的轮：照旧发进聊天', () => {
  assert.equal(tailPlace({ ...base, userMsgs: 1 }), 'chat');
});
test('调过 post_message、没写话、这一轮出错：没有要放的', () => {
  for (const userMsgs of [0, 1]) {
    assert.equal(tailPlace({ ...base, userMsgs, posted: true }), undefined);
    assert.equal(tailPlace({ ...base, userMsgs, text: '  ' }), undefined);
    assert.equal(tailPlace({ ...base, userMsgs, ok: false }), undefined);
  }
});
test('哪些工具算办了事', () => {
  for (const t of ['relay_to_task', 'create_task', 'ask_user', 'quick_query', 'update_task', 'follow_up', 'send_to_worker', 'close_task']) assert.equal(movedBy(t), true, t);
  assert.deepEqual([movedBy('quick_query', { ok: false, created: false }), movedBy('quick_query', { ok: true, id: 'q' })], [false, true], '有相近的没开成不算');
  for (const t of ['read_task', 'list_tasks', 'read_chat', 'list_asks', 'list_todos', 'post_message', 'mark_handled']) assert.equal(movedBy(t), false, t);
});
test('isReplyingUser：仅用户消息轮或后台轮期间用户新发消息时为真', () => {
  assert.equal(isReplyingUser(undefined), false, '空闲');
  assert.equal(isReplyingUser({ trigger: 'user', background: false }), true, '用户消息轮');
  assert.equal(isReplyingUser({ trigger: 'user' }), true, '用户消息轮（未显式传 background）');
  assert.equal(isReplyingUser({ trigger: 'user', background: true }), false, '纯后台轮（定时唤醒/事项回传/快查回传/收件箱）');
  assert.equal(isReplyingUser({ trigger: 'consolidate' }), false, '整理记忆轮');
  assert.equal(isReplyingUser({ trigger: 'extract' }), false, '提炼偏好轮');
  assert.equal(isReplyingUser({ trigger: 'user', background: true, userQueued: true }), true, '后台轮跑着时用户刚发了新消息');
  assert.equal(isReplyingUser({ trigger: 'consolidate', userQueued: true }), true, '整理记忆跑着时用户刚发了新消息');
});
