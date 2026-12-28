// 自动引用原话的判断（autoquote.ts）。npx tsx --test src/autoquote.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent } from '../../shared/protocol';
import { answerQuote, answered, midTask, sureSaid } from './autoquote';

const ev = (seq: number, body: Record<string, unknown>) => ({ seq, ts: seq, ...body }) as unknown as SessionEvent;
const user = (seq: number, text = '问题') => ev(seq, { kind: 'user', text });
const awen = (seq: number, more = {}) => ev(seq, { kind: 'sup_msg', text: '话', ...more });
const from = (...list: SessionEvent[]) => (n: number) => list.filter((e) => e.seq > n);
const q = (seq: number, text = '有没有必要加点赞', source?: string) => ({ seq, text, source });

test('紧挨着的不引，隔了别的消息才引', () => {
  assert.equal(answerQuote([q(1)], [1], from(user(1))), undefined);
  assert.equal(answerQuote([q(1)], [1], from(user(1), awen(2))), 1);
  assert.equal(answerQuote([q(1)], [1], from(user(1), user(2))), 1, '你又说了别的');
});

test('“正在查”那行、系统小字不算隔开', () => {
  assert.equal(answerQuote([q(1)], [1], from(user(1), awen(2, { quick: { id: 'q', state: 'running', q: 'x' } }), ev(3, { kind: 'notice', text: '小字' }), ev(4, { kind: 'quick_back' }))), undefined);
});

test('接着回同一句：不算隔开、不重复引；中间又插了别的才再引', () => {
  assert.equal(answerQuote([q(1)], [1], from(user(1), awen(2)), new Map([[2, [1]]])), undefined);
  assert.equal(answerQuote([q(1)], [1], from(user(1), awen(2), awen(3)), new Map([[3, [1]]])), undefined);
  assert.equal(answerQuote([q(1)], [1], from(user(1), awen(2), awen(3)), new Map([[2, [1]]])), 1);
});

test('一起回几句：看最后一句；分开回各引各的', () => {
  const items = [q(1), q(2, '另一件事')];
  assert.equal(answerQuote(items, [1, 2], from(user(1), user(2))), undefined);
  assert.equal(answerQuote(items, [1, 2], from(user(1), user(2), awen(3))), 2);
  assert.equal(answerQuote(items, [1], from(user(1), user(2))), 1);
  assert.equal(answerQuote(items, [2], from(user(1), user(2), awen(3)), new Map([[3, [1]]])), 2);
  assert.equal(answerQuote([q(1), q(2, '好的')], [1, 2], from(user(1), user(2), awen(3))), 1, '不引“好的”');
});

test('不是用户自己说的不引；点按钮算', () => {
  assert.equal(answerQuote([q(1, '一篇文章', 'share')], [1], from(user(1), awen(2))), undefined);
  assert.equal(answerQuote([q(1, '两个都做', 'supervisor-button')], [1], from(user(1), awen(2))), 1);
});

test('没标是回哪句的：只有一句、没别的事等着说才算', () => {
  assert.deepEqual(answered([q(1)], { mixed: false }), [1]);
  assert.deepEqual(answered([q(1)], { mixed: true }), []);
  assert.deepEqual(answered([q(1), q(2, '另一件事')], { mixed: false }), []);
  assert.deepEqual(answered([q(1)], { handled: [1], mixed: true }), [1]);
});

test('说的是哪个事项的中途结果：对不上、说到好几件的不引', () => {
  assert.equal(midTask(['a'], ['a'], false), 'a');
  assert.equal(midTask(['a'], [], true), 'a');
  assert.equal(midTask(['a'], [], false), undefined);
  assert.equal(midTask(['a'], ['b'], true), undefined);
  assert.equal(midTask(['a', 'b'], ['a', 'b'], false), undefined);
});

test('开事项 / 转话记的是哪一句：对不上不记', () => {
  assert.equal(sureSaid([q(1)], '随便'), 1);
  assert.equal(sureSaid([q(2, '好的'), q(1)]), 1);
  assert.equal(sureSaid([q(2, '查登录慢'), q(1, '看下支付失败')], '支付失败'), 1);
  assert.equal(sureSaid([q(2, '查登录慢'), q(1, '看下支付失败')], '查登录慢\n看下支付失败'), undefined);
  assert.equal(sureSaid([]), undefined);
});
