// Awen 聊天降噪（chatack.ts）：例子用 12-23 聊天里的真实说法
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ackSeq, foldable, normalOnly, outdated, receiptCards } from './chatack';

const u = (seq: number, text: string) => ({ seq, text });
const base = { acked: [5], items: [u(5, '你查一下 Server 现在的回流是正常的吗？')], openTasks: 0, plain: true };

test('哪句话的去向：按片段找，对不上算最后一条', () => {
  const items = [u(7, '再把首页改蓝'), u(5, '登录修一下')];
  assert.equal(ackSeq(items, '登录'), 5);
  assert.equal(ackSeq(items, '没有这段'), 7);
  assert.equal(ackSeq(items), 7);
  assert.equal(ackSeq([]), undefined);
});

test('有去向的才只留短话；没有去向、带按钮 / 文件的照常发进聊天', () => {
  assert.equal(foldable(base), true);
  assert.equal(foldable({ ...base, acked: [] }), false);
  assert.equal(foldable({ ...base, plain: false }), false);
});

test('用户在问进度的：说的进度就是回答，整条发', () => {
  for (const q of ['#550 什么进度了？', '额度那个怎么样了', '上线了吗', '到哪一步了', '还要多久'])
    assert.equal(foldable({ ...base, items: [u(5, q)] }), false, q);
});

test('一轮里几句话：每句都有去向才只留短话，寒暄不算', () => {
  assert.equal(foldable({ ...base, items: [u(5, '开个事项修登录'), u(6, '为什么没有 gpt 了？')] }), false);
  assert.equal(foldable({ ...base, items: [u(5, '开个事项修登录'), u(6, '好的')] }), true);
  assert.equal(foldable({ ...base, items: [u(5, '开个事项修登录'), u(6, '首页改蓝')], acked: [5, 6] }), true);
});

test('没有用户新消息的轮次：在看的事项还没办完才不进聊天', () => {
  assert.equal(foldable({ acked: [], items: [], openTasks: 1, plain: true }), true);
  assert.equal(foldable({ acked: [], items: [], openTasks: 0, plain: true }), false);
});

test('记规矩：要有着落的只有一句时算那句有去向', () => {
  assert.deepEqual(normalOnly([u(1, '以后都用中文'), u(2, '好的')]), [1]);
  assert.deepEqual(normalOnly([u(1, '以后都用中文'), u(2, '登录修一下')]), []);
});

test('先扣着的进度话：同一句后来正式回答过才不发；没答、答的是别的、带详情、说不清的照常发', () => {
  assert.equal(outdated({ to: [5] }, [5]), true);
  assert.equal(outdated({ to: [5] }), false);
  assert.equal(outdated({ to: [5] }, [6]), false);
  assert.equal(outdated({ to: [5, 6] }, [5]), false);
  assert.equal(outdated({ to: [5], detail: '上周末是有的' }, [5]), false);
  assert.equal(outdated({}, [5]), false);
});

test('短回执带的卡片：她写的照带，没写的补这一轮开了 / 转了的；对不上哪句的不带', () => {
  const gone = [{ task: 'a', seq: 5 }, { task: 'b', seq: 6 }, { task: 'a', seq: 6 }];
  assert.deepEqual(receiptCards({ gone, all: true }), ['a', 'b']);
  assert.deepEqual(receiptCards({ cited: ['b'], gone, all: true }), ['b', 'a']);
  assert.deepEqual(receiptCards({ gone, to: [5] }), ['a']);
  assert.deepEqual(receiptCards({ gone, to: [7] }), []);
  assert.deepEqual(receiptCards({ gone }), []);
  assert.deepEqual(receiptCards({ cited: ['c'] }), ['c']);
  assert.deepEqual(receiptCards({ all: true }), []);
});
