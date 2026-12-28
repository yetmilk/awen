// 收件箱的归类：有真实结果的才算办好（按 12-22 线上那 6 条的真实情形，内容换成示例）
import test from 'node:test';
import assert from 'node:assert/strict';
import { didWork, Inbox, inboxSection, settledAs, type RefState } from './inbox';
import { InboxHub, type InboxHubDeps } from './inboxhub';

const T0 = 1_700_000_000_000;
const put = (ib: Inbox, text: string) => ib.add('a', { via: 'hook', trust: 'external', source: '示例来源', text }, T0).id;
const st = (ib: Inbox, id: string, refState?: RefState) => ib.view(ib.get('a', id)!, { askOpen: () => false, refState }).status;
function round(ib: Inbox, id: string, at: number, kind: string, text = '写一句', ref?: string) {
  ib.begin('a', [id], 'r' + at, 'd', at);
  ib.mark('a', id, { kind, text, ref }, at + 1);
  ib.end('a', [id], true, at + 2);
}

test('挂过卡、用户说先不处理、卡撤了：先放着，不算办好（旧数据没有卡的 id 也一样）', () => {
  const ib = new Inbox(null);
  const id = put(ib, '申请开通权限');
  round(ib, id, T0 + 10, 'ask', '要你拍板，已挂进待你处理');
  assert.equal(st(ib, id), 'hold');
  ib.mark('a', id, { kind: 'note', text: '你说先不处理，已撤下。没批也没拒，没回复对方' }, T0 + 20);
  assert.equal(st(ib, id), 'hold');
});

test('只写过说明：只记了一句；补一条 question 就回到要你定', () => {
  const ib = new Inbox(null);
  const id = put(ib, '技术提问');
  round(ib, id, T0 + 10, 'note', '没有查证，你决定要不要回');
  round(ib, id, T0 + 20, 'note', '还是先留着');
  assert.equal(st(ib, id), 'note');
  ib.mark('a', id, { kind: 'question', text: '要不要回对方？' }, T0 + 30);
  assert.equal(st(ib, id), 'decide');
  ib.mark('a', id, { kind: 'hold', text: '你说先放着' }, T0 + 40);
  assert.equal(st(ib, id), 'hold');
});

test('写了 done 才算办好；转成待办 / 事项的看它办没办完', () => {
  const ib = new Inbox(null);
  const id = put(ib, 'x');
  round(ib, id, T0 + 10, 'done', '查到了：是版本不对');
  assert.equal(st(ib, id), 'done');
  const t = put(ib, 'y');
  round(ib, t, T0 + 20, 'task', '开了事项', 'tk1');
  assert.equal(st(ib, t, () => 'open'), 'doing');
  ib.mark('a', t, { kind: 'note', text: '补一句' }, T0 + 30);
  assert.equal(st(ib, t, () => 'open'), 'doing', '后面补说明不改变');
  assert.equal(st(ib, t, () => 'done'), 'done');
  assert.equal(st(ib, t, () => 'gone'), 'note', '事项没了、关了没结果：不算办好');
  assert.equal(settledAs([{ kind: 'todo', text: '没写 id', at: 1, by: 'awen' }], () => 'done'), 'note');
  assert.equal(settledAs([{ kind: 'note', text: '出错了', at: 1, by: 'system' }]), undefined);
});

test('这一轮没查也没办过什么：写不了 done', () => {
  const ib = new Inbox(null);
  const hub = new InboxHub({ inbox: ib, tokens: {}, tz: () => 'Asia/Shanghai', fmt: String, broadcast() {}, wake() {}, awenMachine: () => undefined,
    askOpen: () => false, todoOpen: () => false, askSince: () => undefined, closeAsk() {}, ref: () => undefined, refState: () => 'open', active: () => true, fence: String, push: async () => '',
    suggest: () => true, results: () => true, rule: () => undefined, ruleOp: () => 1 } as unknown as InboxHubDeps);
  const id = put(ib, 'x');
  ib.begin('a', [id], 'r', 'd', T0 + 1);
  const mark = (outcome: string, worked: boolean) => hub.tool('a', 'mark_inbox', { id, outcome, text: 't' }, '', undefined, undefined, worked);
  assert.throws(() => mark('done', false), /写不了 done/);
  mark('done', true);
  assert.ok(!didWork('mark_inbox') && !didWork('post_message') && !didWork('read_inbox'));
  assert.ok(didWork('read_task') && didWork('relay_to_task') && didWork('quick_query'));
});

test('电脑端不认 done / hold 时，输入里不提', () => {
  const ib = new Inbox(null);
  const x = ib.get('a', put(ib, 'x'))!;
  const f = (done: boolean, nod = false) => inboxSection([x], String, String, !nod, { suggest: true, done, nod });
  assert.match(f(true), /done 写查到或办成的结果/);
  assert.doesNotMatch(f(false), /done/);
  assert.match(f(true, true), /用 mark_inbox 的 done/);
  assert.doesNotMatch(f(false, true), /done/);
});
