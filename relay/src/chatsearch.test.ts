import test from 'node:test';
import assert from 'node:assert/strict';
import { readChat } from './chatsearch';

const ev = (seq: number, kind: 'user' | 'sup_msg' | 'notice', text: string) => ({ seq, ts: seq * 1000, kind, text }) as never;
const events = [
  ev(1, 'user', '我在想要不要给 Awen 加个语音输入'), ev(2, 'sup_msg', '可以，手机上打字确实慢'), ev(3, 'notice', '系统提示'),
  ev(4, 'user', '今天好累'), ev(5, 'sup_msg', '辛苦了'), ev(6, 'user', '语音输入还是用系统自带的吧'), ev(7, 'sup_msg', '好，那就不自己做识别'),
];
const fmt = (ts: number) => String(ts / 1000);

test('按关键词找：命中的带上前一句，只看聊天本身', () => {
  const r = readChat(events, { query: '语音 输入', fmt });
  assert.equal(r.matches, 2);
  assert.deepEqual(r.lines.map(l => [l.seq, !!l.hit]), [[1, true], [5, false], [6, true]]);
});

test('没写关键词就往前翻一页，next_before 接着翻', () => {
  const r = readChat(events, { limit: 2, fmt });
  assert.deepEqual(r.lines.map(l => l.seq), [6, 7]);
  const r2 = readChat(events, { limit: 2, before: r.next_before, fmt });
  assert.deepEqual(r2.lines.map(l => l.seq), [4, 5]);
  assert.equal(readChat(events, { limit: 10, fmt }).next_before, undefined);
});
