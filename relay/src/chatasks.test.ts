import test from 'node:test';
import assert from 'node:assert/strict';
import { askCard, askDone, askInChat, chatSaid, needsNewCard, pendingDone } from './chatasks';
import { ledgerAdd } from './ledger';
import { UserAsks } from './userasks';
import { detachOnClose } from './askdedup';
import type { UserAsk } from '../../shared/userask';

const ask = (o: Partial<UserAsk> = {}): UserAsk => ({ id: 'a', sessionId: '', kind: 'decision', title: '接着修？', since: 1, state: 'open', by: 'awen', ...o });

test('没开事项、正聊着时挂的才进聊天；开了事项的、执行 AI 交来的、后台轮的都进待你处理', () => {
  const chat = { trigger: 'user', turn: { items: [{}] } };
  assert.equal(askInChat(chat, {}), true);
  assert.equal(askInChat(chat, { taskId: 't1' }), false);
  assert.equal(askInChat(chat, { from: 'x' }), false);
  assert.equal(askInChat({ trigger: 'user', turn: { items: [] } }, {}), false); // 系统叫醒的，没有你的话
  assert.equal(askInChat({ ...chat, background: true }, {}), false);
  assert.equal(askInChat({ trigger: 'digest', turn: { items: [{}] } }, {}), false);
});

test('聊天记录里不带码和链接', () => {
  const s = JSON.stringify([askCard(ask({ code: 'E18D', url: 'https://x.example/a' }), 'k'), askDone(ask({ chatKey: 'k', code: 'E18D', url: 'https://x.example/a' }), 'choice', '好')]);
  assert.doesNotMatch(s, /E18D|x\.example/);
});

test('同一件再挂：没说过话原地更新，说过话在下面再放一张', () => {
  const card = { kind: 'sup_msg', uask: { key: 'k' } };
  assert.equal(needsNewCard([{ kind: 'user' }], 'k'), true);
  assert.equal(needsNewCard([{ kind: 'user' }, card, { kind: 'sup_msg' }], 'k'), false);
  assert.equal(needsNewCard([card, { kind: 'user' }], 'k'), true);
});

test('更新、事项关了解绑后还认得聊天里那张', () => {
  const u = new UserAsks(null);
  u.add('acc', ask({ chatKey: 'k' }));
  assert.equal(u.add('acc', ask({ title: '改了', since: 9 })).chatKey, 'k');
  assert.equal(detachOnClose(ask({ chatKey: 'k', sessionId: 's', taskId: 't' }), 'x').chatKey, 'k');
});

test('引用你当时说的哪句：最近写了编号的、或让转话的那条；Awen 说的、分享的、点按钮的不算', () => {
  const t = { no: 51 }, e = (seq: number, text: string, o = {}) => ({ kind: 'user', seq, text, ...o });
  const evs = [e(3, '#51 怎么样了'), e(5, '#51 做快点'), e(6, '#510 呢'), e(7, '标题短点'), e(8, '（来自已关闭的事项 #51）', { source: 'supervisor-button' }), e(9, '#51', { source: 'share' }), { kind: 'sup_msg', seq: 10, text: '**#51 登录**：等你看一眼' }];
  assert.equal(chatSaid(evs, t), 5);
  const workLog = ledgerAdd(ledgerAdd({ actions: [] }, { by: 'chat', text: '标题短点', said: 7 }), { by: 'chat', text: 'Awen 自己转的' });
  assert.equal(chatSaid(evs, { ...t, workLog }), 7);
  assert.equal(chatSaid([], { workLog }), 7);
  assert.equal(chatSaid(evs.slice(2), t), undefined);
  assert.equal(chatSaid(evs, {}), undefined);
  const quote = { seq: 5, role: 'user' as const, text: '#51 做快点', ts: 1 };
  assert.deepEqual((askCard(ask({ quote }), 'k') as { replyTo?: unknown }).replyTo, quote);
  assert.ok(!('replyTo' in askCard(ask(), 'k')));
});

test('以前放进聊天的事项“等你”：结果照决策日志写，没记上的算撤回', () => {
  const p = { kind: 'decision' as const, text: '做完了\n看一眼', since: 1, options: ['验收通过', '要改'], chatKey: 'k' };
  assert.deepEqual(pendingDone(p, { result: 'picked', choice: '验收通过' }), { kind: 'uask_done', key: 'k', outcome: 'choice', title: '做完了', text: '看一眼', choice: '验收通过' });
  assert.equal(pendingDone(p, { result: 'replied', choice: '改一下' }).outcome, 'replied');
  assert.equal(pendingDone(p, undefined).outcome, 'withdrawn');
});
