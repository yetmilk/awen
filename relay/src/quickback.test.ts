import test from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionMeta } from '../../shared/protocol';
import { QBACK, backEvent, backSection, backVerdict, fallbackBody, historyLine, pendingBacks } from './quickback';
import { outcome } from './quickquery';

const D = (x: unknown) => `«${String(x)}»`;
const at = (ts: number) => `t${ts}`;
const meta = (id: string, quick: QuickInfo): SessionMeta => ({ id, quick } as unknown as SessionMeta);

test('结果不按聊天短消息截：长答案完整记下', () => {
  const long = '行'.repeat(5000);
  const o = outcome([{ kind: 'text', text: long }], 'idle');
  assert.equal(o.state, 'done');
  assert.equal(o.answer?.length, 5000);
});

test('交给 Awen 的一节：带完整结果、状态、建议下一步、核对说明', () => {
  const long = 'A'.repeat(4000);
  const s = backSection([
    meta('q1', { q: '有多少行', state: 'done', at: 1, endedAt: 2, answer: long, nextSteps: ['升级 Unity'], back: { at: 2, tries: 0 } }),
    meta('q2', { q: '登录为什么坏', state: 'tasked', at: 3, endedAt: 4, taskId: 'T9', reason: '要改 login.js', answer: '按钮没绑事件', back: { at: 4, tries: 0, was: 'needs_task' } }),
  ], D, at);
  assert.match(s, /快速查询的结果（2 条/);
  assert.ok(s.includes(long), '完整答案');
  assert.match(s, /查询 q1/);
  assert.match(s, /升级 Unity/);
  assert.match(s, /\[task:T9\]/);
  assert.match(s, /要改 login\.js/);
  assert.match(s, /系统把这几条照原样发给用户/);
  assert.ok(s.indexOf('查询 q1') < s.indexOf('查询 q2'), '按顺序');
  assert.equal(backSection([], D, at), '');
});

test('超长的几条加起来有上限，后面的截短但不丢', () => {
  const big = 'B'.repeat(QBACK.answerMax);
  const list = [1, 2, 3, 4].map((i) => meta(`q${i}`, { q: `问${i}`, state: 'done', at: i, answer: big, back: { at: i, tries: 0 } }));
  const s = backSection(list, D, at);
  for (const i of [1, 2, 3, 4]) assert.match(s, new RegExp(`查询 q${i}`));
  assert.ok(s.length < QBACK.totalMax + 6000, String(s.length));
});

test('待交的：只取交出去还没回过的，按交出时间', () => {
  const list = [
    meta('b', { q: 'b', state: 'done', at: 1, back: { at: 20, tries: 0 } }),
    meta('a', { q: 'a', state: 'done', at: 1, back: { at: 10, tries: 1 } }),
    meta('c', { q: 'c', state: 'done', at: 1, back: { at: 5, tries: 0, told: 30 } }),
    meta('d', { q: 'd', state: 'done', at: 1 }),
  ];
  assert.deepEqual(pendingBacks(list).map((x) => x.id), ['a', 'b']);
});

test('她那一轮结束：说了 / 动了算回过；没说没动照模板；出错再交一轮，到上限照模板', () => {
  assert.equal(backVerdict({ ok: true, replied: true, acted: false }, 0), 'told');
  assert.equal(backVerdict({ ok: true, replied: false, acted: true }, 0), 'told');
  assert.equal(backVerdict({ ok: true, replied: false, acted: false }, 0), 'fallback');
  assert.equal(backVerdict({ ok: false, replied: false, acted: false }, 0), 'retry');
  assert.equal(backVerdict({ ok: false, replied: false, acted: false }, QBACK.tries - 1), 'fallback');
});

test('后台/自主查询静默消化：正常结束即使空回也算消化完成，连续出错仍照模板兜底', () => {
  assert.equal(backVerdict({ ok: true, replied: false, acted: false, silent: true }, 0), 'told');
  assert.equal(backVerdict({ ok: false, replied: false, acted: false, silent: true }, 0), 'retry');
  assert.equal(backVerdict({ ok: false, replied: false, acted: false, silent: true }, QBACK.tries - 1), 'fallback');
  const s = backSection([
    meta('qbg', { q: '定时巡检', state: 'done', at: 1, endedAt: 2, answer: '正常', starter: { by: 'awen', via: 'back' }, back: { at: 2, tries: 0 } }),
  ], D, at);
  assert.match(s, /后台 \/ 自主发起的只读查询/);
  assert.match(s, /不调用也不会往聊天发消息/);
});

test('兜底模板：答案按聊天长度截，自动转事项的带事项卡片', () => {
  const info: QuickInfo = { q: 'x', state: 'done', at: 1, answer: 'C'.repeat(5000), back: { at: 1, tries: 0 } };
  const b = fallbackBody('q1', info) as { detail: string; quick: { state: string } };
  assert.equal(b.quick.state, 'done');
  assert.ok(b.detail.length < 2000);
  const t = fallbackBody('q2', { q: 'y', state: 'tasked', at: 1, taskId: 'T1', back: { at: 1, tries: 0, was: 'timeout' } }, { id: 'T1', title: '查：y' }) as { taskCards: string[]; detail: string };
  assert.deepEqual(t.taskCards, ['T1']);
  assert.match(t.detail, /还没查完/);
});

test('看不见的记录：带 id 和状态；聊天记录一行说明用户没看到原文', () => {
  const e = backEvent('q1', { q: '有多少行', state: 'done', at: 1, answer: '7032 行', back: { at: 1, tries: 0 } });
  assert.equal(e.kind, 'quick_back');
  assert.equal(e.id, 'q1');
  assert.match(historyLine(e, '10:00', D), /用户没看到原文.*7032 行/);
});
