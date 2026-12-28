import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { SessionEvent } from '../../shared/protocol';
import { SupPushTags, applyRead, countUnread, nextReadSeq, unreadable } from './supread';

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

const tail = [ev(11, 'sup_msg'), ev(12, 'user'), ev(13, 'sup_msg'), ev(14, 'sup_msg'), ev(15, 'sup_round')];

test('跳着看的单独记下，前面补齐了并进已读位置', () => {
  const a = applyRead({ readSeq: 10, seen: [] }, 10, [14], 15, tail)!;
  assert.deepEqual(a, { readSeq: 10, seen: [14] });
  assert.equal(countUnread(tail, a.readSeq, a.seen), 2);
  const b = applyRead(a, 10, [11], 15, tail)!;
  assert.deepEqual(b, { readSeq: 12, seen: [14] }); // 13 之前都看过了
  assert.deepEqual(applyRead(b, 12, [13, 14], 15, tail), { readSeq: 15, seen: [] }); // 全看过 = 读到最后
});

test('重复上报、乱填的不改；旧网页只报位置照旧', () => {
  assert.equal(applyRead({ readSeq: 10, seen: [14] }, 9, [14], 15, tail), null);
  assert.equal(applyRead({ readSeq: 10, seen: [] }, 10, [12, 99, 'x'], 15, tail), null); // 不是 Awen 的话 / 还没发生
  assert.equal(applyRead({ readSeq: 10, seen: [] }, undefined, [99], 15, tail), null); // 带了 seen 就不是“全部已读”
  assert.deepEqual(applyRead({ readSeq: 10, seen: [14] }, 13, undefined, 15, tail), { readSeq: 15, seen: [] });
  assert.deepEqual(applyRead({ readSeq: 10, seen: [14] }, undefined, undefined, 15, tail), { readSeq: 15, seen: [] });
});

test('不算未读的：“正在查…”、灰字回执、聊天里的确认卡；网页和 relay 口径一致', () => {
  const m = (o: object) => ({ seq: 1, ts: 1, kind: 'sup_msg', text: 'x', ...o }) as unknown as SessionEvent;
  const cases: [SessionEvent, boolean][] = [
    [m({}), true], [ev(1, 'user'), false], [ev(1, 'notice'), false],
    [m({ quick: { id: 'q', state: 'running', q: 'a' } }), false], [m({ quick: { id: 'q', state: 'done', q: 'a' } }), true],
    [m({ uask: { key: 'k', kind: 'decision' } }), true],
    [m({ title: '更新', text: '自动执行：更新' }), false], [m({ text: '自动执行：更新', taskCards: ['t'] }), true],
    [m({ text: '✓ 已重启' }), false], [m({ title: '好', text: '✓ 已重启' }), true], [m({ text: '✓ 两段\n\n第二段' }), true],
  ];
  const noop = () => {};
  const win: Record<string, any> = { addEventListener: noop };
  const js = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/supread.js'), 'utf8');
  vm.runInNewContext(js, { window: win, document: { addEventListener: noop } });
  for (const [e, want] of cases) {
    assert.equal(unreadable(e), want, JSON.stringify(e));
    assert.equal(win.awenSupRead.countable(e), want, '网页：' + JSON.stringify(e));
  }
});
