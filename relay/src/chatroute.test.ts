import assert from 'node:assert/strict';
import { test } from 'node:test';
import { machineOpInChat, remindInChat, resultEpisode } from './chatroute';

test('在等你的提醒：事项 / 会话在等你、内存紧张不进聊天；电脑端更新失败、磁盘不足照说', () => {
  assert.equal(remindInChat('t:abc'), false);
  assert.equal(remindInChat('s:abc'), false);
  assert.equal(remindInChat('mem:mac'), false);
  assert.equal(remindInChat('m:mac'), true);
  assert.equal(remindInChat('d:mac'), true);
  assert.equal(remindInChat('a:mac'), true);
});

test('事项的段：重新打开过的按重新打开的时间，没有就按开始时间', () => {
  assert.equal(resultEpisode({ createdAt: 5 }), 5);
  assert.equal(resultEpisode({ createdAt: 5, reopened: { at: 9 } }), 9);
});

test('更新 / 重启电脑端：Awen 发起的成功了不进聊天，没成才说；你确认的照说结果', () => {
  assert.equal(machineOpInChat({ byAwen: true, ok: true }), false);
  assert.equal(machineOpInChat({ byAwen: true, ok: false }), true);
  assert.equal(machineOpInChat({ byAwen: false, ok: true }), true);
});
