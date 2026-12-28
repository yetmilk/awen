import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEvent } from '../../shared/protocol';
import { EXT_BLOCKED_TOOLS, Inbox } from './inbox';
import { deleteBlocked, scrubEvent } from './inboxdelete';
import { InboxHub, type InboxHubDeps } from './inboxhub';

const T0 = Date.UTC(2026, 11, 23, 8, 0);
const ext = (key: string, text: string, more = {}) => ({ via: 'hook' as const, trust: 'external' as const, source: '订单系统', tokenId: 't1', key, text, ...more });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ibdel-'));
const hubOf = (ib: Inbox, d: Record<string, unknown> = {}) => new InboxHub({ inbox: ib, tz: () => 'Asia/Shanghai', fmt: String, broadcast() {}, askOpen: () => true, closeAsk() {}, ref: () => ({}), refState: () => 'done', fence: String, ...d } as unknown as InboxHubDeps);

test('删掉：条目和附件都没了，重启后也没有；别的条目不动', () => {
  const dir = tmp(), ib = new Inbox(dir);
  const a = ib.push('a', ext('1', '登录页打不开', { files: [{ name: 'x.png', data: Buffer.from('png') }] }), T0).item;
  const b = ib.push('a', ext('2', '另一条', { files: [{ name: 'y.png', data: Buffer.from('yy') }] }), T0).item;
  ib.archive('a', a.id, T0 + 1);
  assert.equal(ib.remove('a', [a.id, 'ib没有'], T0 + 2).length, 1);
  assert.deepEqual(fs.readdirSync(ib.fileDir('a')!), [b.files[0].blob]);
  const again = new Inbox(dir);
  assert.deepEqual(again.list('a').map((x) => x.id), [b.id]);
  assert.ok(!fs.readFileSync(path.join(dir, 'a.json'), 'utf8').includes('登录页打不开'), '盘上不留原文');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('来源原样重推：不会又冒出来；有新内容、重新打开才当新的一条', () => {
  const dir = tmp();
  let ib = new Inbox(dir);
  const file = () => ({ files: [{ name: 'x.png', data: Buffer.from('png') }] });
  const a = ib.push('a', ext('1', '登录页打不开', { title: '登录', ...file() }), T0).item;
  ib.remove('a', [a.id], T0 + 1);
  ib = new Inbox(dir); // 重启也记得
  assert.equal(ib.push('a', ext('1', '登录页打不开', { title: '登录', ...file() }), T0 + 2).result, 'duplicate');
  assert.equal(ib.push('a', { ...ext('1', ''), text: undefined, state: 'done' }, T0 + 3).result, 'duplicate', '标处理完也不报错');
  assert.equal(ib.list('a').length, 0);
  assert.equal(ib.push('a', ext('1', '登录页打不开', { tokenId: 't2' }), T0 + 4).result, 'added', '别的来源的同一个编号不受影响');
  assert.throws(() => ib.push('a', { ...ext('1', ''), text: undefined, title: '改了标题' }, T0 + 5), /没有内容/);
  assert.equal(ib.push('a', ext('1', '登录页打不开', { state: 'open' }), T0 + 6).result, 'added', '处理完又重新打开');
  const c = ib.push('a', ext('9', '老内容'), T0 + 7).item;
  ib.remove('a', [c.id], T0 + 8);
  const n = ib.push('a', ext('9', '新内容'), T0 + 9);
  assert.equal(n.result, 'added');
  assert.equal(ib.push('a', ext('9', '新内容'), T0 + 10).item.id, n.item.id, '回来以后照常去重');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('按来源删：含归档的，不碰别的来源和你自己投的；来源写错退回', () => {
  const ib = new Inbox(null), hub = hubOf(ib);
  const a = ib.push('a', ext('1', '一'), T0).item; ib.push('a', ext('2', '二'), T0);
  ib.archive('a', a.id, T0);
  const o = ib.push('a', { ...ext('1', '三'), source: '每日构建', tokenId: 't2' }, T0).item;
  const me = ib.add('a', { via: 'share', trust: 'self', source: '订单系统', text: '我投的' }, T0);
  assert.equal((hub.tool('a', 'delete_inbox', { source: '订单系统' }, '') as { count: number }).count, 2);
  assert.deepEqual(ib.list('a').map((x) => x.id).sort(), [o.id, me.id].sort());
  assert.throws(() => hub.tool('a', 'delete_inbox', { source: '订单系统' }, ''), /没有「订单系统」/);
  assert.throws(() => hub.tool('a', 'delete_inbox', {}, ''), /写一个/);
  assert.throws(() => hub.tool('a', 'delete_inbox', { ids: [o.id], source: '每日构建' }, ''), /写一个/);
  assert.deepEqual(hub.tool('a', 'delete_inbox', { ids: [o.id, 'ibxxxx'] }, ''), { deleted: [o.id], count: 1, missing: ['ibxxxx'] });
  assert.ok(EXT_BLOCKED_TOOLS.has('delete_inbox'), '只有外部消息的那一轮，别人的话删不了东西');
});

test('为它挂的待你处理跟着撤；还有别的条目指着的、不是专门挂的不撤；附件还在用的先留', () => {
  const ib = new Inbox(null), closed: string[] = [], dropped: string[] = [], forgot: string[] = [];
  const hub = hubOf(ib, { closeAsk: (_a: string, id: string) => closed.push(id), dropUpload: (_a: string, l: string) => dropped.push(l), forget: (_a: string, s: Set<string>) => forgot.push(...s), task: (_a: string, _k: string, r: string) => ({ closed: r !== 'open' }) });
  const mk = (key: string, outs: object[]) => { const x = ib.push('a', ext(key, key, { files: [{ name: 'f', data: Buffer.from(key) }] }), T0).item; x.files[0].line = 'L' + key; x.outcomes = outs as never; return x.id; };
  const a = mk('1', [{ kind: 'ask', ref: 'own', own: true, by: 'awen' }, { kind: 'ask', ref: 'both', own: true, by: 'awen' }, { kind: 'ask', ref: 'old', by: 'awen' }]);
  mk('2', [{ kind: 'ask', ref: 'both', own: true, by: 'awen' }]);
  const c = mk('3', [{ kind: 'task', ref: 'open', by: 'awen' }]);
  hub.remove('a', { ids: [a, c] });
  assert.deepEqual([closed, dropped, forgot.sort()], [["own"], ["L1"], [a, c].sort()]);
});

test('聊天里的引用摘掉，话还在', () => {
  const ids = new Set(['ib1']);
  const two = scrubEvent({ kind: 'sup_msg', text: '看了', inboxCards: [{ id: 'ib1', title: 'x', source: 's' }, { id: 'ib2', title: 'y', source: 's' }] } as unknown as SessionEvent, ids) as { text: string; inboxCards: { id: string }[] };
  assert.deepEqual([two.text, two.inboxCards.map((c) => c.id)], ['看了', ['ib2']]);
  assert.ok(!('inbox' in scrubEvent({ kind: 'user', text: '这条', inbox: { id: 'ib1', title: 'x', source: 's', note: '原文' } } as unknown as SessionEvent, ids)!));
  assert.equal(scrubEvent({ kind: 'user', text: '别的' } as unknown as SessionEvent, ids), null);
});

test('用户没发话的轮次：点头的只能删那几条；带着交回的结果删不了；用户说了话、执行 AI 转来的照常', () => {
  assert.ok(deleteBlocked({ quickBacks: ['q'] }, { source: '订单系统' }));
  assert.ok(deleteBlocked({ inboxKnown: ['ib1'] }, { source: '订单系统' }));
  assert.ok(deleteBlocked({ inboxKnown: ['ib1'] }, { ids: ['ib1', 'ib2'] }));
  assert.equal(deleteBlocked({ inboxKnown: ['ib1'] }, { ids: ['ib1'] }), undefined);
  assert.equal(deleteBlocked({ userTyped: '删了', quickBacks: ['q'] }, { source: '订单系统' }), undefined);
  assert.equal(deleteBlocked({}, { ids: ['ib1'] }), undefined);
});
