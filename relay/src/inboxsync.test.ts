// 收件箱跟着事项走（12-23）：来源认得准、不猜；事项重开跟着回来；她后来又读了附件的再交一次
import assert from 'node:assert/strict';
import test from 'node:test';
import { Inbox, settledAs } from './inbox';
import { mentioned, originHint, originOf, pickOrigin, reopenedOutcome, taskResultOutcome } from './inboxlink';

const T = 1_700_000_000_000;
const P = '/Users/x/uploads/2026-12-23/002850-聊天记录.zip';
const items = [{ id: 'ibau85', files: [{ line: `- 文件 \`${P}\`` }] }, { id: 'ib98o7', files: [{ line: '- 图片 `/tmp/up/a.png`' }] }, { id: 'ibk3k5', files: [] }];

test('参数里写着哪几条：认 id 和完整路径，不认文件名、不认半截 id', () => {
  assert.deepEqual(mentioned(items, { question: `只读查看：${P}，别解压` }), { ids: [], files: ['ibau85'] });
  assert.deepEqual(mentioned(items, { text: '收件箱 ib98o7 那条', nest: [{ a: 'ibk3k5' }] }), { ids: ['ib98o7', 'ibk3k5'], files: [] });
  assert.deepEqual(mentioned(items, { text: 'ib98o7x、xib98o7、a.png、聊天记录.zip' }), { ids: [], files: [] });
  assert.deepEqual(mentioned(items, undefined), { ids: [], files: [] });
});

test('认来源的先后：写着的在这一轮里 → 只看着的那条 → 写着的', () => {
  assert.deepEqual(pickOrigin({ ids: ['a'], files: [] }, ['a', 'b'], []), ['a'], '一起看两条，写着哪条就是哪条');
  assert.deepEqual(pickOrigin({ ids: [], files: ['old'] }, ['a'], ['a']), ['a'], '顺带提到别的条目，不算');
  assert.deepEqual(pickOrigin({ ids: [], files: ['old'] }, [], []), ['old'], '你说话的那一轮，靠写着的路径认');
  assert.deepEqual(pickOrigin({ ids: ['old'], files: [] }, [], []), [], '只是顺嘴提到编号，不算');
  assert.deepEqual(originOf({ userMsgs: 1, inbox: [], talk: ['a', 'b'], backs: [], others: false }), ['a', 'b'], '点的那张卡管着两条');
  assert.equal(originHint([], 't'), '');
  assert.match(originHint(['a', 'a'], 't1'), /收件箱 a，.*t1/);
});

test('事项重新打开：跟着回到在办；再做完又办好；你归档了的不动', () => {
  const b = new Inbox(null), x = b.add('a', { via: 'share', trust: 'self', text: 'x' }, T);
  let st: 'open' | 'done' = 'open';
  const s = () => settledAs(x.outcomes, () => st);
  b.linked('a', x.id, { kind: 'task', ref: 't1', text: '开了事项' }, T + 1);
  st = 'done'; b.linked('a', x.id, taskResultOutcome({ id: 't1' }, { summary: '做完了' }), T + 2);
  assert.equal(s(), 'done');
  st = 'open'; b.linked('a', x.id, reopenedOutcome({ id: 't1' }), T + 3);
  assert.equal(s(), 'doing'); assert.match(x.outcomes.at(-1)!.text, /重新打开/);
  st = 'done'; b.linked('a', x.id, taskResultOutcome({ id: 't1' }, { summary: '改好了' }), T + 4);
  assert.equal(s(), 'done');
  b.archive('a', x.id, T + 5); b.linked('a', x.id, reopenedOutcome({ id: 't1' }), T + 6);
  assert.equal(x.state, 'arch');
});

test('写着“读不了”、后来又打开过附件：再交一次，只一次；等你点头的、转出去的、这一轮写过的不动', () => {
  const b = new Inbox(null);
  const mk = (kind: string, ref?: string) => { const x = b.add('a', { via: 'share', trust: 'self', text: kind }, T); b.mark('a', x.id, { kind, ref, text: '读不了' }, T + 1); return x; };
  const q = mk('question');
  assert.equal(b.recheck('a', q.id, T, T + 5), false, '这一轮刚写过');
  assert.equal(b.recheck('a', q.id, T + 2, T + 5), true);
  assert.deepEqual([q.state, q.now, q.looked], ['wait', true, true]);
  b.begin('a', [q.id], 'r', 'd', T + 6);
  assert.equal(b.end('a', [q.id], true, T + 7), false, '没更新也不再交');
  assert.deepEqual([q.state, q.looked, q.decide?.kind], ['done', undefined, 'question']);
  assert.equal(b.recheck('a', q.id, T + 8, T + 9), false, '每条只再交一次');
  for (const [k, ref] of [['suggest'], ['task', 't1'], ['todo', 'td1'], ['done']] as [string, string?][]) assert.equal(b.recheck('a', mk(k, ref).id, T + 2, T + 5), false, k);
});

test('页面上的事项：取最近能指到事项的那条去向', () => {
  const b = new Inbox(null), x = b.add('a', { via: 'share', trust: 'self', text: 'x' }, T);
  b.linked('a', x.id, { kind: 'task', ref: 't1', text: '开了' }, T + 1);
  b.mark('a', x.id, { kind: 'done', ref: '#463', text: '已转给 #463' }, T + 2);
  b.mark('a', x.id, { kind: 'note', text: '补一句' }, T + 3);
  const v = b.view(x, { askOpen: () => false, task: (_k, r) => ({ id: r, title: r, own: false, closed: false, state: '在办' }) });
  assert.equal(v.task?.id, '#463');
  // 一条拆成两件：旧的那件结果后到（补成一句 note），显示还没做完的那件
  const y = b.add('a', { via: 'share', trust: 'self', text: 'y' }, T);
  for (const t of ['t1', 't2']) b.linked('a', y.id, { kind: 'task', ref: t, text: t }, T + 1);
  const view = (open: string) => b.view(y, { askOpen: () => false, task: (_k, r) => ({ id: r, title: r, own: true, closed: r !== open, state: '' }) }).task?.id;
  assert.equal(view('t1'), 't1');
  b.linked('a', y.id, taskResultOutcome({ id: 't1' }, { summary: '完' }), T + 2);
  assert.equal(y.outcomes.at(-1)!.kind, 'note');
  assert.equal(view('t2'), 't2');
  // 事项还开着，她先写了 done：还是在办
  b.mark('a', y.id, { kind: 'done', ref: 't2', text: '好了' }, T + 3);
  assert.equal(settledAs(y.outcomes, () => 'open'), 'doing');
});
