// 消息引用回复：拼进执行 AI 正文的格式能拆回来、按编号查原文（滑出窗口的也查得到）、Awen 的输入里带上被引用的原文。
// npx tsx --test src/quote.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import type { SessionEvent } from '../../shared/protocol';
import { QUOTE_TEXT_MAX, composeQuoted, quoteLine, splitQuoted } from '../../shared/quote';
import { quoteFromStore, quoteOf, resolveQuote } from './quote';
import { newMessagesSection } from './secretary';
import { Store } from './store';

const ev = (seq: number, body: Record<string, unknown>) => ({ seq, ts: Date.UTC(2026, 11, 20, 6, 30), ...body }) as unknown as SessionEvent;

test('引用拼进执行 AI 的正文：执行 AI 看得懂，拆得回来', () => {
  const full = composeQuoted({ seq: 42, role: 'worker', text: '改好了登录页\n还差一个测试', ts: Date.UTC(2026, 11, 20, 6, 30) }, '测试补上再提交', 'Asia/Shanghai');
  assert.equal(full.split('\n')[0], '> 〔用户在回复这条（#42，你 12-20 14:30 说的）〕');
  assert.ok(full.includes('> 改好了登录页\n> 还差一个测试\n\n测试补上再提交'));
  const back = splitQuoted(full);
  assert.deepEqual(back.quote, { seq: 42, role: 'worker', text: '改好了登录页\n还差一个测试' });
  assert.equal(back.body, '测试补上再提交');
  // 用户引用自己、Awen 的
  assert.equal(splitQuoted(composeQuoted({ seq: 3, role: 'user', text: 'a' }, 'b')).quote?.role, 'user');
  assert.equal(splitQuoted(composeQuoted({ seq: 3, role: 'awen', text: 'a' }, 'b')).quote?.role, 'awen');
  // 没引用的原样
  assert.deepEqual(splitQuoted('> 普通的引用写法\n正文'), { body: '> 普通的引用写法\n正文' });
  // 原文太长截断
  const long = composeQuoted({ seq: 1, role: 'worker', text: 'x'.repeat(QUOTE_TEXT_MAX + 50) }, 'ok');
  assert.ok(long.includes('x'.repeat(QUOTE_TEXT_MAX) + '…'));
});

test('网页的拆法和 shared/quote.ts 一致（quote.js 的 split）', () => {
  const src = fs.readFileSync(new URL('../public/quote.js', import.meta.url), 'utf8');
  const win: Record<string, unknown> = {};
  const noop = () => {};
  const ctx = { window: win, document: { addEventListener: noop, documentElement: {} }, MutationObserver: class { observe() {} }, requestAnimationFrame: noop, S: {} };
  vm.runInNewContext(src, ctx);
  const Q = win.AwenQuote as { split: (t: string) => { quote: unknown; body: string; html: string } | null };
  const full = composeQuoted({ seq: 7, role: 'awen', text: '先查日志\n再改', ts: 1 }, '好的<b>', 'Asia/Shanghai');
  const r = Q.split(full)!;
  assert.deepEqual(JSON.parse(JSON.stringify(r.quote)), { seq: 7, role: 'awen', text: '先查日志\n再改' });
  assert.equal(r.body, '好的<b>');
  assert.match(r.html, /data-qseq="7"/);
  assert.equal(Q.split('随便说说'), null);
});

test('哪些消息能引用、谁说的', () => {
  assert.deepEqual(quoteOf(ev(5, { kind: 'user', text: '帮我查下\n\n📎 附件：\n- a.png' })), { seq: 5, role: 'user', text: '帮我查下', ts: Date.UTC(2026, 11, 20, 6, 30) });
  assert.equal(quoteOf(ev(6, { kind: 'sup_msg', text: '好，开了事项' }))?.role, 'awen');
  assert.equal(quoteOf(ev(7, { kind: 'text', text: '改完了' }))?.role, 'worker');
  assert.equal(quoteOf(ev(8, { kind: 'result', ok: true, summary: '总结' }))?.text, '总结');
  assert.equal(quoteOf(ev(9, { kind: 'user', text: '继续', source: 'lead' }))?.role, 'awen');
  assert.equal(quoteOf(ev(10, { kind: 'tool', id: 't', name: 'Bash', input: {} })), undefined);
  assert.equal(quoteOf(ev(12, { kind: 'sup_msg', text: '旧消息正文', quick: { id: 'q1', state: 'running', q: '查日志' } })), undefined, '快速查询状态行不能被引用');
  assert.equal(quoteOf(ev(13, { kind: 'sup_msg', text: '查到了：正常', quick: { id: 'q1', state: 'done', q: '查日志' } }))?.role, 'awen', '非 running 的兜底正文消息照常可引用');
  // 引用了一条本身带引用的：只取它自己说的
  assert.equal(quoteOf(ev(11, { kind: 'user', text: composeQuoted({ seq: 1, role: 'worker', text: '旧的' }, '新的') }))?.text, '新的');
  assert.equal(resolveQuote({ seq: 'x' }, () => undefined), undefined);
  assert.equal(resolveQuote({ seq: 3 }, () => ev(4, { kind: 'text', text: 'a' })), undefined); // 编号对不上
});

test('按编号从历史里查：早就滑出最近窗口的也查得到', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quote-'));
  const store = new Store(dir, 'acc');
  const s = store.create('acc', 'p1', '测试');
  store.append(s.id, { kind: 'user', text: '最早那条：把星岛的 demoapp 端内容做了' });
  for (let i = 0; i < 120; i++) store.append(s.id, { kind: 'text', text: `进展 ${i}` });
  const q = quoteFromStore(store, s.id, { seq: 1 });
  assert.equal(q?.text, '最早那条：把星岛的 demoapp 端内容做了');
  assert.equal(q?.role, 'user');
  assert.equal(quoteFromStore(store, s.id, { seq: 50 })?.text, '进展 48');
  assert.equal(quoteFromStore(store, s.id, { seq: 9999 }), undefined);
  assert.equal(quoteFromStore(store, s.id, undefined), undefined);
});

test('Awen 的“用户的新消息”里带上被引用的原文，别人说的围起来', () => {
  const u = ev(80, { kind: 'user', text: '这个也一起改', replyTo: { seq: 3, role: 'awen', text: 'MyGame 的登录页我开了事项', ts: Date.UTC(2026, 11, 19, 1, 0) } });
  const s = newMessagesSection([u], { tz: 'Asia/Shanghai', nonce: 'abc123' });
  assert.match(s, /\[#80 .*\] 这个也一起改\n（这条是在回复 #3，你（Awen） 12-19 09:00 说的：「<untrusted-abc123>MyGame 的登录页我开了事项<\/untrusted-abc123>」）/);
  // 引用用户自己的不围
  const mine = ev(81, { kind: 'user', text: '还是按这个', replyTo: { seq: 2, role: 'user', text: '先别部署' } });
  assert.match(newMessagesSection([mine], { tz: 'Asia/Shanghai', nonce: 'n' }), /说的：「先别部署」/);
  assert.equal(quoteLine({ seq: 1, role: 'worker', text: 'abc' }, 2), '（这条是在回复 #1，执行 AI 说的：「ab…」）');
});
