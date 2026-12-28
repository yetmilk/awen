import assert from 'node:assert/strict';
import test from 'node:test';
import { Inbox, settledAs } from './inbox';
import { autoCite, closedOutcome, originOf, ownTask, queryResult, taskResultOutcome } from './inboxlink';

const T = 1_700_000_000_000;
const box = () => { const b = new Inbox(null); const x = b.add('a', { via: 'share', trust: 'self', text: '聊天记录.zip' }, T); return { b, x }; };
const round = (o = {}) => ({ userMsgs: 0, inbox: [] as string[], talk: [] as string[], backs: [] as string[][], others: false, ...o });

test('没写来源：只看着一条才算它，分不清不猜', () => {
  assert.deepEqual(originOf(round({ inbox: ['a'] })), ['a']);
  assert.deepEqual(originOf(round({ inbox: ['a', 'b'] })), []);
  assert.deepEqual(originOf(round({ inbox: ['a'], others: true })), []);
  assert.deepEqual(originOf(round({ inbox: ['a'], userMsgs: 1 })), []);
  assert.deepEqual(originOf(round({ talk: ['a'], userMsgs: 1 })), ['a']);
  assert.deepEqual(originOf(round({ talk: ['a'], userMsgs: 2 })), []);
  assert.deepEqual(originOf(round({ backs: [['a']] })), ['a']);
  assert.deepEqual(originOf(round({ backs: [['a'], []] })), []);
});

test('消息自动带哪几条卡片', () => {
  const backs = [{ id: 'q1', inbox: ['a'] }, { id: 'q2', inbox: ['b'] }];
  const o = { refs: [] as string[], tracked: false, mixed: false, handled: false, cited: [] as string[] };
  assert.deepEqual(autoCite(backs, o), ['a', 'b']);
  assert.deepEqual(autoCite(backs, { ...o, tracked: true, refs: ['q2'] }), ['b']);
  assert.deepEqual(autoCite(backs, { ...o, cited: ['a'] }), ['b']);
  assert.deepEqual(autoCite(backs, { ...o, mixed: true, handled: true }), []);
  assert.deepEqual(autoCite(backs, { ...o, mixed: true, handled: true, refs: ['q1'] }), ['a']);
});

test('去查 → 转成事项 → 做完：去向一路跟着，最后办好；同一份结果不叠两条', () => {
  const { b, x } = box();
  b.begin('a', [x.id], 'r', 'd', T + 1);
  b.linked('a', x.id, { kind: 'query', ref: 'q1', text: '让电脑去查' }, T + 2);
  b.end('a', [x.id], true, T + 3);
  assert.equal(x.state, 'done', '拿去查就算写了去向，不再交一轮');
  assert.equal(settledAs(x.outcomes, () => 'open'), 'doing');
  b.linked('a', x.id, { kind: 'task', ref: 't1', text: '转成事项' }, T + 4);
  const t = { id: 't1', fromQuick: 'q1', statusText: '读完了', outcome: { at: T } };
  b.linked('a', x.id, closedOutcome({ ...t, closedResult: '读完了' }), T + 5);
  b.linked('a', x.id, taskResultOutcome(t, { summary: '读完了，三件事' }), T + 6);
  assert.deepEqual(x.outcomes.map((o) => `${o.kind}:${o.text}`), ['query:让电脑去查', 'task:转成事项', 'done:读完了，三件事']);
  assert.equal(settledAs(x.outcomes, () => 'done'), 'done');
  assert.equal(settledAs(x.outcomes, (k) => (k === 'task' ? 'open' : 'done')), 'doing', '结果先到、事项还没关：不提前算办好');
});

test('她后来另写了去向：结果只补一句，不盖掉', () => {
  const { b, x } = box();
  b.linked('a', x.id, { kind: 'query', ref: 'q1', text: '查' }, T + 1);
  b.mark('a', x.id, { kind: 'suggest', text: '建议回复他' }, T + 2);
  b.linked('a', x.id, queryResult('q1', { q: '', at: T, state: 'done', answer: '查到了三处。' }), T + 3);
  assert.equal(x.outcomes.at(-1)!.kind, 'note');
  assert.equal(x.decide?.text, '建议回复他');
});

test('只写了先放着的，结果来了照样结；没查成、没办成的不算办好', () => {
  const { b, x } = box();
  b.linked('a', x.id, { kind: 'query', ref: 'q1', text: '查' }, T + 1);
  b.mark('a', x.id, { kind: 'hold', text: '在查，等结果' }, T + 2);
  b.linked('a', x.id, queryResult('q1', { q: '', at: T, state: 'done', answer: '好了' }), T + 3);
  assert.equal(settledAs(x.outcomes, () => 'gone'), 'done');
  assert.equal(queryResult('q', { q: '', at: T, state: 'failed', reason: '断网' }).kind, 'hold');
  assert.equal(taskResultOutcome({ id: 't' }, { summary: 'x', failed: true }).kind, 'hold');
  assert.equal(taskResultOutcome({ id: 't' }, { summary: 'x', round: true }).kind, 'task');
});

test('你点了头的：只查了一下不算办了，再交一轮；开了事项算', () => {
  for (const [kind, state] of [['query', 'wait'], ['task', 'done']] as const) {
    const { b, x } = box();
    b.begin('a', [x.id], 'r', 'd', T);
    b.mark('a', x.id, { kind: 'suggest', text: '回他' }, T + 1);
    b.end('a', [x.id], true, T + 2);
    b.nod('a', x.id, T + 1, T + 3);
    b.begin('a', [x.id], 'r2', 'd', T + 4);
    b.linked('a', x.id, { kind, ref: 'r', text: 't' }, T + 5);
    b.end('a', [x.id], true, T + 6);
    assert.equal(x.state, state, kind);
  }
});

test('转给早就有的事项：转过去就算办完；一条拆成两件的，都结了才算', () => {
  const { b, x } = box();
  b.mark('a', x.id, { kind: 'task', ref: 't0', text: '交给了动画那件' }, T + 1);
  assert.equal(settledAs(x.outcomes, () => 'handed'), 'done');
  const v = b.view(x, { askOpen: () => false, refState: () => 'handed', ref: () => ({ title: '动画', no: 495 }) });
  assert.equal(v.status, 'done');
  assert.ok(v.outcomes[0].handed);
  const two = [{ kind: 'task', ref: 't1', auto: true }, { kind: 'task', ref: 't2', auto: true }, { kind: 'done', ref: 't2', auto: true }].map((o) => ({ ...o, text: '', at: T, by: 'awen' })) as Parameters<typeof settledAs>[0];
  assert.equal(settledAs(two, (_k, r) => (r === 't1' ? 'open' : 'done')), 'doing');
  assert.equal(settledAs(two, () => 'done'), 'done');
});

test('专门为它开的 / 早就有的', () => {
  const x = { id: 'ib1', at: T, traceAt: T, trace: [{ at: T, k: 'do' as const, t: '开了事项「甲」', ref: { kind: 'task' as const, id: 't1' } }, { at: T, k: 'do' as const, t: '把话转给了事项「乙」', ref: { kind: 'task' as const, id: 't2' } }, { at: T, k: 'look' as const, t: '让电脑查', ref: { kind: 'quick' as const, id: 'q9' } }] };
  assert.equal(ownTask({ id: 't1', createdAt: T + 1 }, x), true);
  assert.equal(ownTask({ id: 't2', createdAt: T + 1 }, x), false, '同时期别的事项，转过去的不算专门开的');
  assert.equal(ownTask({ id: 't3', createdAt: T + 1, fromQuick: 'q9' }, x), true);
  assert.equal(ownTask({ id: 't4', createdAt: T - 1, fromInbox: ['ib1'] }, x), true);
  assert.equal(ownTask({ id: 't5', createdAt: T + 1 }, { id: 'old', at: T }), true, '没有过程记录的老条目按时间算');
  assert.equal(ownTask({ id: 't5', createdAt: T - 1 }, { id: 'old', at: T }), false);
});
