// npx tsx --test src/ledger.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEDGER, closeAsks, dueNudge, ledgerAdd, ledgerLines, markNudged, openAsks, replyText } from './ledger';

const w0 = { actions: [] } as any;

test('转过去的话欠一个回音；回过音就关；只关那一轮之前转进来的', () => {
  let w = ledgerAdd(w0, { by: 'chat', text: '催一下进度', open: true, at: 100 });
  w = ledgerAdd(w, { by: 'awen', text: '推它：接着做', at: 150 });
  w = ledgerAdd(w, { by: 'chat', text: '顺便看下日志', open: true, at: 300 });
  assert.equal(openAsks(w).length, 2);
  w = closeAsks(w, 250, 200);
  assert.deepEqual(openAsks(w).map(e => e.text), ['顺便看下日志']);
  const lines = ledgerLines(w, ts => String(ts));
  assert.equal(lines[0], '100 你在聊天里说：催一下进度（已回）');
  assert.equal(lines[1], '150 Awen：推它：接着做');
  assert.equal(lines[2], '300 你在聊天里说：顺便看下日志（还没回你）');
});

test('太久没回音：巡查说一声在办，同一句只说一次', () => {
  let w = ledgerAdd(w0, { by: 'chat', text: '催一下', open: true, at: 0 });
  assert.equal(dueNudge(w, LEDGER.nudgeMs - 1), undefined);
  assert.ok(dueNudge(w, LEDGER.nudgeMs));
  w = markNudged(w, LEDGER.nudgeMs);
  assert.equal(dueNudge(w, LEDGER.nudgeMs * 2), undefined);
  assert.equal(openAsks(w).length, 1, '说了在办还是欠回音');
});

test('最多留 30 条；回你的那句', () => {
  let w = w0;
  for (let i = 0; i < 40; i++) w = ledgerAdd(w, { by: 'awen', text: 'x' + i, at: i });
  assert.equal(w.ledger.length, LEDGER.max);
  assert.equal(w.ledger[0].text, 'x10');
  assert.equal(replyText('查日志', '找到了原因').text, '「查日志」回你：找到了原因');
  assert.equal(replyText('查日志', '在等构建', true).title, '「查日志」还在办');
});
