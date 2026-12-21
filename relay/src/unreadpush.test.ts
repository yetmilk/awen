import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unreadLines, unreadPush, UNREAD_TAG } from './unreadpush';

const orig = { title: '「把未读消息加回来」做完了', body: '已部署并核验', url: '/#/t/x', tag: 'd:x' };

test('普通消息、Awen 聊天有未读：合成一条“N 条未读消息”，正文是最新那条，展开列最近几条', () => {
  const lines = ['「事项 289」做完了', 'Gemini 改用 Antigravity CLI 做完了', '还在等你', '第四条'];
  assert.deepEqual(unreadPush(orig, 3, lines), {
    title: '3 条未读消息',
    body: '「事项 289」做完了',
    url: '/#/sup',
    tag: UNREAD_TAG,
    level: 'info',
    lines: lines.slice(0, 3),
    count: 3,
  });
});

test('没给几行：正文退回“你有 N 条未读消息”', () => {
  const m = unreadPush(orig, 2);
  assert.equal(m.body, '你有 2 条未读消息');
  assert.deepEqual(m.lines, []);
});

test('等你处理的：不合进未读，照原样单独推', () => {
  const ask = { title: '合并「小米通知适配」？', body: '回同意就开始做', url: '/#/t/y', tag: 'ts:y', level: 'ask' as const };
  assert.deepEqual(unreadPush(ask, 5, ['x']), ask);
});

test('没有未读（这件事没进 Awen 聊天）：照原样推、算普通消息，不说 0 条', () => {
  assert.deepEqual(unreadPush(orig, 0), { ...orig, level: 'info' });
  assert.deepEqual(unreadPush(orig, NaN), { ...orig, level: 'info' });
});

test('很多条：99+', () => {
  const m = unreadPush(orig, 250);
  assert.equal(m.title, '99+ 条未读消息');
  assert.equal(m.count, 250);
});

test('unreadLines：只取已读之后的 Awen 消息，最新的在前，有标题用标题', () => {
  const ev = [
    { seq: 1, kind: 'sup_msg', title: '旧的', text: '旧' },
    { seq: 2, kind: 'sup_msg', title: '甲', text: '甲正文' },
    { seq: 3, kind: 'user', text: '我说的' },
    { seq: 4, kind: 'sup_msg', text: '\n乙第一行\n乙第二行' },
  ];
  assert.deepEqual(unreadLines(ev, 1), ['乙第一行', '甲']);
  assert.deepEqual(unreadLines(ev, 4), []);
});
