import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent } from '../../shared/protocol';
import { SupPushTags, countUnread, nextReadSeq } from './supread';

const ev = (seq: number, kind: string): SessionEvent => ({ seq, ts: seq, kind, text: 'x' }) as unknown as SessionEvent;

test('未读数只数已读位置之后 Awen 说的话', () => {
  const list = [ev(1, 'user'), ev(2, 'sup_msg'), ev(3, 'notice'), ev(4, 'sup_msg'), ev(5, 'user'), ev(6, 'sup_msg'), ev(7, 'sup_round')];
  assert.equal(countUnread(list, 0), 3);
  assert.equal(countUnread(list, 2), 2);
  assert.equal(countUnread(list, 4), 1);
  assert.equal(countUnread(list, 6), 0);
  assert.equal(countUnread([], 0), 0);
});

test('已读位置只往前挪，不超过最新一条', () => {
  assert.equal(nextReadSeq(undefined, 3, 10), 3);
  assert.equal(nextReadSeq(5, 3, 10), null); // 旧设备上报的旧位置不倒退
  assert.equal(nextReadSeq(5, 5, 10), null);
  assert.equal(nextReadSeq(5, 8, 10), 8);
  assert.equal(nextReadSeq(5, 99, 10), 10); // 还没发生的不算
  assert.equal(nextReadSeq(5, undefined, 10), 10); // 全部标为已读
  assert.equal(nextReadSeq(10, undefined, 10), null);
  assert.equal(nextReadSeq(5, 'abc', 10), null);
  assert.equal(nextReadSeq(0, '7', 10), 7);
});

test('推送过的 Awen 消息读到了才清', () => {
  const t = new SupPushTags();
  t.note('a', 'd:t1', 5);
  t.note('a', 'alert:k', 9);
  t.note('b', 'd:t2', 3);
  assert.deepEqual(t.takeRead('a', 4), []);
  assert.deepEqual(t.takeRead('a', 5), ['d:t1']);
  assert.deepEqual(t.takeRead('a', 5), []); // 清过的不再清
  assert.deepEqual(t.takeRead('a', 20), ['alert:k']);
  assert.deepEqual(t.takeRead('b', 3), ['d:t2']);
});
