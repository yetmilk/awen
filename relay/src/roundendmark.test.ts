// 话说完就收工（userturn.ts leftIfEndNow / endMark）：回过话、消息都有着落才 end；几条消息没标的列出来让她接着标。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endMark, leftIfEndNow } from './userturn';

const msg = (seq: number, text = '帮我看看') => ({ seq, text, at: 0 }) as any;


test('只带一条消息：回了话就收工', () => {
  const turn = { items: [msg(5)], marked: new Map(), supported: true };
  assert.deepEqual(endMark(leftIfEndNow(turn, { replied: true, acted: false })), { end: true });
});

test('带了两条、只标了一条：不收工，列出没着落的', () => {
  const turn = { items: [msg(5), msg(6, '另外把 12 号停了')], marked: new Map([[5, 'reply' as const]]), supported: true };
  assert.deepEqual(endMark(leftIfEndNow(turn, { replied: true, acted: false })), { notMarkedYet: ['#6'] });
  turn.marked.set(6, 'relay' as never);
  assert.deepEqual(endMark(leftIfEndNow(turn, { replied: true, acted: true })), { end: true });
});
