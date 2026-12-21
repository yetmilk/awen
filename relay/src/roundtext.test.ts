import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movedBy, tailToChat } from './roundtext';

const base = { posted: false, userMsgs: 0, wakeOnly: false, moved: 0, text: '已将排查结果转给 #385，未额外在聊天里打扰用户。' };

test('后台轮办了事（转话）没 post_message：收尾旁白不发', () => {
  assert.equal(tailToChat({ ...base, moved: 1 }), false);
});
test('后台轮什么都没办、只写了话：照旧发', () => {
  assert.equal(tailToChat(base), true);
});
test('用户发消息的轮：办了事也照旧发', () => {
  assert.equal(tailToChat({ ...base, userMsgs: 1, moved: 2 }), true);
});
test('待办叫醒轮：不发', () => {
  assert.equal(tailToChat({ ...base, wakeOnly: true }), false);
});
test('调过 post_message 或没写话：不发', () => {
  assert.equal(tailToChat({ ...base, posted: true }), false);
  assert.equal(tailToChat({ ...base, text: '  ' }), false);
});
test('哪些工具算办了事', () => {
  for (const t of ['relay_to_task', 'create_task', 'ask_user', 'quick_query', 'update_task', 'follow_up', 'send_to_worker', 'close_task']) assert.equal(movedBy(t), true, t);
  for (const t of ['read_task', 'list_tasks', 'read_chat', 'list_asks', 'list_todos', 'post_message', 'mark_handled']) assert.equal(movedBy(t), false, t);
});
