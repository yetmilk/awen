import test from 'node:test';
import assert from 'node:assert/strict';
import type { Decision } from './decisions';
import type { SessionEvent } from '../../shared/protocol';
import { DecisionLog } from './decisions';
import { parseDecision } from './manager';
import { changeQuote, changeText, ctxFrom, mineFacts, mineItems, mineRows, mineSince, openRows, pickFacts, saidOf, whereOf } from './mine';

const NOW = Date.UTC(2026, 11, 22), D = 86400_000;
const u = (o: Partial<Decision>): Decision => ({ id: 'u', at: NOW - D, who: 'user', kind: 'decision', via: 'card', question: '改价更新上去？', recommend: '可以', choice: '可以', result: 'picked', project: '官网改版', ...o });
const a = (o: Partial<Decision>): Decision => ({ id: 'a', at: NOW - D, who: 'awen', kind: 'decision', via: 'pending', question: '用哪个字号？', chosen: '用 16', ...o });

test('最近几次怎么选的：只给同一个项目、点过 / 回过的，标出照推荐的', () => {
  const r = pickFacts([u({}), u({ project: '别的' }), u({ result: 'dismissed' }), u({ choice: '先不', at: NOW - 40 * D, doneAt: NOW - 40 * D }), u({ result: 'replied', choice: '改成 2980 再上' })], ['site', '官网改版'], NOW, () => '12-21');
  assert.equal(r.length, 1);
  assert.match(r[0], /最近的 2 次/);
  assert.match(r[0], /点了「可以」（照推荐）/);
  assert.match(r[0], /用户回「改成 2980 再上」$/);
  assert.deepEqual(pickFacts([u({})], [undefined], NOW, String), []);
  assert.deepEqual(pickFacts([], ['site', '官网改版'], NOW, String), []);
});
test('这件事里替你定的：只列这个事项的、本来要你管的；同一件回了几次只留最后一次；推翻的标出来', () => {
  const t = (o: Partial<Decision>) => a({ taskId: 't', ...o });
  const list = [t({ id: '1', at: NOW - 40 * D }), t({ id: '2', via: 'close' }), t({ id: '3', taskId: 'x' }), t({ id: '4', outcome: 'overturned' }), t({ id: '5', outcome: 'replaced' }),
    t({ id: '6', kind: 'stuck', via: 'ask' }), t({ id: '7', kind: 'stuck', via: 'ask', options: ['A', 'B'] }), t({ id: '8', kind: 'machine', via: 'ask' }), t({ id: '9', kind: 'config', via: 'config' }),
    t({ id: 'c', kind: 'act', via: 'ask', ref: 'ua:s:k', question: '同一个 id 问的别的事' }), t({ id: 'a', kind: 'act', via: 'ask', ref: 'ua:s:k' }), t({ id: 'b', kind: 'act', via: 'ask', ref: 'ua:s:k' })];
  const r = mineItems(mineRows(list, 't'));
  assert.deepEqual(r.map((x) => x.id), ['1', '4', '7', 'c', 'b'], '多久以前的都在，按先后');
  assert.equal(r[1].changed, true);
  assert.equal(changeText('用 18'), '改主意：用 18');
  assert.equal(changeQuote({ ...r[1], seq: 7 }).text, '替用户定的：「用哪个字号？」→「用 16」');
  assert.deepEqual(mineFacts(list, 't', NOW).recent, { days: 30, decided: 5, overturned: 1 });
  assert.deepEqual(mineFacts([], 't', NOW).decided, []);
});
test('结项时列的：已经告诉过他的、他改过的不再列', () => {
  const rows = [a({ id: '1', at: 10, taskId: 't', pick: '两列' }), a({ id: '2', at: 30, taskId: 't', plain: { did: '用三列' } })];
  assert.deepEqual(mineSince(rows).map((x) => x.did), ['按「两列」办', '用三列']);
  assert.deepEqual(mineSince(rows, 20), [{ taskId: 't', id: '2', did: '用三列' }]);
  assert.deepEqual(mineSince(rows, 40), []);
  assert.deepEqual(mineSince([{ ...rows[0], outcome: 'overturned' }]), []);
});
test('当时的位置：落在那次交的稿上；中途交给 Awen 的落在那次调用；对不上就落在之前最后一句；之后的不算', () => {
  const ev = (o: object) => o as SessionEvent;
  const html = (id: string) => ({ kind: 'html', id, version: 2, title: id, name: id });
  const evs = [ev({ seq: 1, ts: 1, kind: 'user', text: '做' }), ev({ seq: 2, ts: 2, kind: 'deliver', items: [html('手机'), { kind: 'image', id: 'i', name: 'i' }] }), ev({ seq: 3, ts: 2, kind: 'report', status: 'needs_decision', text: '两列还是三列？' }),
    ev({ seq: 4, ts: 4, kind: 'text', text: '接着做' }), ev({ seq: 5, ts: 5, kind: 'tool', id: 'tu', name: 'mcp__errand__ask_awen', input: { id: 'k:1' } }), ev({ seq: 6, ts: 9, kind: 'deliver', items: [html('后来的')] }), ev({ seq: 7, ts: 9, kind: 'report', status: 'needs_decision', text: '两列还是三列？' })];
  const drafts = [{ id: '手机', v: 2, title: '手机' }];
  assert.deepEqual(whereOf(evs, { at: 3, question: '两列还是三列？' }), { seq: 2, drafts });
  assert.deepEqual(whereOf(evs, { at: 6, question: 'x', ref: 'ua:s:k:1' }), { seq: 5, toolId: 'tu', drafts });
  assert.deepEqual(whereOf(evs, { at: 6, question: '改写过的' }), { seq: 4, drafts });
  assert.deepEqual(whereOf([evs[1], ev({ seq: 3, ts: 2, kind: 'user', text: '下一件' }), ev({ seq: 4, ts: 3, kind: 'report', status: 'needs_decision', text: '要不要上？' })], { at: 5, question: '要不要上？' }), { seq: 4 }, '他说过话以后没再交稿：不拿以前的稿子');
  assert.deepEqual(whereOf([], { at: 6, question: 'x' }), {});
});

test('你说过的：合并的几条都留，去掉抬头、Awen 补的背景和系统的话', () => {
  assert.equal(saidOf('做吧\n\nAwen 补充背景（不扩大用户授权）：xx'), '做吧');
  assert.equal(saidOf('以下是你忙的时候收到的 3 条消息，冲突时以后面的为准：\n\n【1】12/22 17:57 来自Awen：\n先跑通\n\nAwen 补充背景：a\n\n1. b\n\n【2】12/22 17:58 来自系统（自动继续）：\n继续\n\n【3】12/22 17:58 来自Awen：\n再加记录'), '先跑通；再加记录');
});
test('Awen 自己转达的、引用别人的、像码的都不标成你说的', () => {
  assert.equal(saidOf('以下是你忙的时候收到的 2 条消息，冲突时以后面的为准：\n\n【1】12/22 17:57 来自Awen 转达：\n自拟的\n\n【2】12/22 17:58 来自用户：\n我说的'), '我说的');
  const ev = (o: object) => o as SessionEvent;
  assert.equal(ctxFrom([ev({ kind: 'user', text: '做吧', ts: 1 }), ev({ kind: 'user', text: '839201', source: 'ask-answer', ts: 2 })], { at: 5, question: 'q' }).said, '做吧');
  const log = new DecisionLog(null, () => ({}), () => NOW);
  log.decided('u', { kind: 'decision', via: 'pending', question: 'q', chosen: 'c', ctx: { said: 'hunter2pass9' } });
  assert.equal(log.list('u')[0].ctx?.said, '（内容不记）');
});
test('老记录从会话里找当时的上下文：只看定之前的，Awen 推进的话不算你说的', () => {
  const ev = (o: object) => o as SessionEvent;
  const r = ctxFrom([ev({ kind: 'user', text: '要三列', source: 'secretary', ts: 1 }), ev({ kind: 'user', text: '接着做', source: 'secretary', coordination: { action: 'x' }, ts: 2 }),
    ev({ kind: 'report', status: 'needs_decision', text: '两列还是三列？', brief: { context: '价目表出好了', tradeoffs: ['大', '全'], recommend: '两列', why: '' }, ts: 3 }), ev({ kind: 'user', text: '后来说的', ts: 9 })], { at: 5, question: '两列还是三列？' });
  assert.deepEqual(r, { context: '价目表出好了', tradeoffs: ['大', '全'], said: '要三列' });
});
test('定的时候带上写给用户看的几句和当时的上下文；说了没选里面的就不猜', () => {
  const d = parseDecision('{"action":"continue","text":"用两列，先等等","reason":"r","for_user":{"did":"价目表先不定","why":"等你看","option":"都不是"}}');
  assert.deepEqual(d.forUser, { did: '价目表先不定', why: '等你看', option: '都不是' });
  const log = new DecisionLog(null, () => ({}), () => NOW), o = { kind: 'decision' as const, via: 'pending' as const, question: 'q', options: ['两列', '三列'], chosen: '用两列，先等等', taskId: 't' };
  log.decided('u', { ...o, plain: d.forUser, option: d.forUser!.option, ctx: { context: '看 https://a.com/x', tradeoffs: ['大', '全'], said: '嗯' } });
  const [x] = mineItems(mineRows(log.list('u'), 't'), () => 'done');
  assert.equal(x.pick, undefined);
  assert.deepEqual([x.did, x.why, x.context, x.tradeoffs, x.said, x.state], ['价目表先不定', '等你看', '看 [链接]', ['大', '全'], '嗯', 'done']);
  log.changed('u', x.id, '三列');
  assert.equal(mineItems(mineRows(log.list('u'), 't'))[0].changedTo, '三列');
  log.decided('u', { ...o, chosen: '按方案，用两列：先做', plain: undefined });
  assert.ok(mineItems(mineRows(log.list('u'), 't')).some(i => i.pick === '两列'));
});

test('那类事放给她了没有：没放的、还没给他看过的才算要他看', () => {
  const t = (o: Partial<Decision>) => a({ taskId: 't', ...o });
  const list = [t({ id: '1', cls: '官网｜换图' }), t({ id: '2', cls: '官网｜文案' }), t({ id: '3' }), t({ id: '4', cls: '官网｜换图', outcome: 'overturned' }), t({ id: '5', cls: '官网｜换图', outcome: 'confirmed' })];
  const given = (k: string) => k === '官网｜文案';
  const open = openRows(mineRows(list, 't'), given);
  assert.deepEqual(open.map((x) => x.id), ['1']);
  assert.deepEqual(openRows(list, given, NOW), [], '早就给他看过的不再要他看');
  assert.deepEqual(mineItems(mineRows(list, 't'), undefined, undefined, open).map((x) => x.open), ['换图', undefined, undefined, undefined, undefined]);
  assert.deepEqual(mineFacts(list, 't', NOW, given).decided.map((x) => [x.class, x.owner]), [['换图', '这类还没放给你'], ['文案', '这类用户已经放给你定'], [undefined, undefined], ['换图', '这类还没放给你，这件用户已经看过'], ['换图', '这类还没放给你，这件用户已经看过']]);
});
