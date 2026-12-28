// 收件箱：Awen 给建议、你点头再办；归档能移回；做法就是规矩里的一条（12-22 定稿 A，稿子见 docs/proposals/inbox-source/）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INBOX, Inbox, inboxSection } from './inbox';
import { InboxHub, type InboxHubDeps } from './inboxhub';
import { InboxTokens } from './inboxtokens';
import { findRule } from './ruleline';
import { ruleOp } from './inboxlearn';
import { writeRule } from './rulewrite';

const T0 = Date.UTC(2026, 11, 22, 8, 0);
const st = (ib: Inbox, id: string) => ib.view(ib.get('a', id)!, { askOpen: () => false });
const DOC = '# 通用\n- 先说结论\n- 客户问能不能按季度付：同意，每季度第一周付清（12-22）\n\n# 项目：errand\n- 默认终点：上线\n';
function advised(ib = new Inbox(null), kind = 'suggest') {
  const x = ib.add('a', { via: 'hook', trust: 'external', source: '客服邮箱', text: '能按季度付吗' }, T0);
  ib.begin('a', [x.id], 'r1', 'd', T0 + 10);
  ib.mark('a', x.id, { kind, text: '同意，每季度第一周付清', detail: '您好，可以的。' }, T0 + 20);
  ib.end('a', [x.id], true, T0 + 30);
  return { ib, id: x.id, at: ib.get('a', x.id)!.decide!.at };
}

test('建议：变成“要你定”；点头后等几秒才交给她，这几秒能撤', () => {
  const { ib, id, at } = advised();
  const v = st(ib, id);
  assert.equal(v.status, 'decide');
  assert.equal(v.decide?.detail, '您好，可以的。');
  assert.equal(v.unread, true);
  assert.throws(() => ib.nod('a', id, at - 1, T0 + 100), /刚变了/);
  ib.nod('a', id, at, T0 + 100);
  assert.equal(st(ib, id).status, 'nod');
  assert.equal(ib.nodsDue('a', T0 + 100 + INBOX.nodUndoMs - 1).length, 0);
  assert.equal(ib.due('a', T0 + 9e9, 'd').ext.length, 0, '点头的不混进普通的外部轮');
  ib.unnod('a', id, T0 + 200);
  assert.equal(st(ib, id).status, 'decide', '撤销回到要你定');
  assert.ok(!st(ib, id).outcomes.some((o) => o.by === 'user'));
  ib.nod('a', id, at, T0 + 300);
  assert.equal(ib.nodsDue('a', T0 + 300 + INBOX.nodUndoMs).length, 1);
  ib.begin('a', [id], 'r2', 'd', T0 + 20_000);
  assert.throws(() => ib.unnod('a', id, T0 + 20_001), /已经在办/);
  ib.mark('a', id, { kind: 'done', text: '回复发出去了' }, T0 + 20_100);
  ib.end('a', [id], true, T0 + 20_200);
  assert.equal(st(ib, id).status, 'done');
  assert.equal(st(ib, id).decide, undefined);
});

test('点头以后内容变了、来源撤回了：那个头不算数', () => {
  const ib = new Inbox(null);
  const base = { via: 'hook' as const, trust: 'external' as const, source: '客服邮箱', tokenId: 't', key: 'k' };
  const { item } = ib.push('a', { ...base, text: '付 100' }, T0);
  ib.begin('a', [item.id], 'r', 'd', T0 + 1);
  ib.mark('a', item.id, { kind: 'suggest', text: '同意付' }, T0 + 2);
  ib.end('a', [item.id], true, T0 + 3);
  ib.nod('a', item.id, T0 + 2, T0 + 4);
  ib.push('a', { ...base, text: '付 100000' }, T0 + 5);
  assert.equal(ib.nodsDue('a', T0 + 9e6).length, 0);
  assert.equal(st(ib, item.id).decide, undefined);
  assert.equal(st(ib, item.id).status, 'wait', '重新给她看');
});

test('没办成：不当成办好的，回到要你定；问你的不能点头', () => {
  const { ib, id, at } = advised();
  ib.nod('a', id, at, T0 + 100);
  for (let i = 0; i < INBOX.tries; i++) { ib.begin('a', [id], 'r', 'd', T0 + 20_000 + i); ib.end('a', [id], false, T0 + 20_001 + i); }
  assert.equal(st(ib, id).status, 'decide');
  assert.match(st(ib, id).outcomes.at(-1)!.text, /没办成/);
  const q = advised(new Inbox(null), 'question');
  assert.throws(() => q.ib.nod('a', q.id, q.at, T0 + 100), /没有等你点头/);
});

test('办到一半重启：不自动再办一遍', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-'));
  const { ib, id, at } = advised(new Inbox(dir));
  ib.nod('a', id, at, T0 + 100);
  ib.begin('a', [id], 'r2', 'd', T0 + 20_000);
  const b = new Inbox(dir);
  assert.equal(st(b, id).status, 'decide');
  assert.equal(b.nodsDue('a', T0 + 9e9).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('归档能移回原来那一栏', () => {
  const { ib, id } = advised();
  ib.archive('a', id, T0 + 100);
  assert.equal(st(ib, id).status, 'arch');
  ib.unarchive('a', id, T0 + 200);
  assert.equal(st(ib, id).status, 'decide');
  const w = ib.add('a', { via: 'share', trust: 'self', text: '还没看' }, T0);
  ib.archive('a', w.id, T0 + 1);
  ib.unarchive('a', w.id, T0 + 2);
  assert.equal(st(ib, w.id).status, 'wait');
});

test('点头那一轮的输入：建议在不可信标记外面，原文在里面', () => {
  const { ib, id, at } = advised();
  ib.nod('a', id, at, T0 + 100);
  const s = inboxSection([ib.get('a', id)!], () => '', (x) => `<U>${x}</U>`, false, { nod: true });
  assert.match(s, /用户本人点头了/);
  assert.match(s, /<U>能按季度付吗<\/U>\n用户点头的建议（你之前写的）：同意/);
  const e = inboxSection([ib.get('a', id)!], () => '', String, true, { suggest: true, done: true });
  assert.match(e, /post_message/);
  assert.match(e, /inbox 卡片和 options 选项按钮/);
  assert.match(e, /按用户的规矩办/);
  assert.doesNotMatch(e, /留在收件箱/);
  assert.ok(!/ask_user/.test(e));
});

test('hub：外部那一轮放行待办与聊天，仍拦高风险工具；引用的做法要真在规矩里', () => {
  const ib = new Inbox(null);
  const hub = new InboxHub({ inbox: ib, tokens: new InboxTokens(''), tz: () => 'Asia/Shanghai', fmt: String, broadcast() {}, wake() {}, awenMachine: () => ({ key: 'm', online: true, inbox: true }),
    askOpen: () => false, todoOpen: () => false, askSince: () => undefined, closeAsk() {}, ref: () => undefined, active: () => true, fence: (t: unknown) => String(t), push: async () => '',
    suggest: () => true, results: () => true, refState: () => 'open', rule: (_a: string, t: unknown) => findRule(DOC, t), ruleOp: () => 1 } as unknown as InboxHubDeps);
  assert.equal(hub.blocked('add_todo', true, true), undefined, '外部来信轮放行更新待办');
  assert.equal(hub.blocked('post_message', true, true), undefined, '外部来信轮放行发聊天带按钮');
  assert.equal(hub.blocked('ask_user', true, true), undefined, '不再因 inboxStay 强制留邮箱');
  for (const tool of ['create_task', 'relay_to_task', 'remember', 'restart_agent', 'reply_feedback', 'delete_inbox', 'open_file', 'run_readonly']) {
    const err = hub.blocked(tool, true, true);
    assert.ok(err && /用不了/.test(err) && /post_message/.test(err), `安全红线仍拦截 ${tool} 并引导走聊天：${err}`);
  }
  const { id, at } = advised(ib);
  assert.throws(() => hub.tool('a', 'mark_inbox', { id, outcome: 'suggest', text: 'x', rule: '规矩里没有的一句话' }, ''), /找不到/);
  hub.tool('a', 'mark_inbox', { id, outcome: 'suggest', text: '同意', rule: '客户问能不能按季度付：同意，每季度第一周付清' }, '');
  assert.equal(ib.get('a', id)!.decide!.rule!.learned, true);
  ib.renameRule('a', '客户问能不能按季度付：同意，每季度第一周付清', '新客户先问我');
  assert.equal(ib.get('a', id)!.decide!.rule!.text, '新客户先问我');
  let ext = 0;
  hub.tool('a', 'read_inbox', { id }, '', () => ext++, (x) => x === id);
  assert.equal(ext, 0, '正在聊的这条不算又带进外部消息');
  hub.tool('a', 'read_inbox', { id }, '', () => ext++);
  assert.equal(ext, 1);
  ib.nod('a', id, ib.get('a', id)!.decide!.at, Date.now() - INBOX.nodUndoMs - 1);
  assert.deepEqual({ ...hub.pick('a', false), items: 1 }, { items: 1, extOnly: false, nod: true });
  assert.equal(hub.pick('a', true).nod, undefined, '不和你的新消息混');
  void at;
});

test('规矩里的一条：改、撤、恢复；其余不动', () => {
  assert.equal(findRule(DOC, '每季度第一周付清')?.learned, true, '写其中一段也认');
  assert.equal(findRule(DOC, '不存在'), undefined);
  let doc = DOC;
  const ev = { seq: 5, ts: 1, kind: 'sup_msg', text: 'x', learned: [{ text: '先说结论', section: '通用' }] } as never;
  let out: any;
  const got = ruleOp({ doc: () => doc, save: (d) => { doc = d; }, day: '12-22', renamed() {}, rewrite: (fn) => { out = fn(ev); } }, { t: 'inbox', op: 'rule', act: 'edit', text: '先说结论', to: '先说结论，再说理由', seq: 5, i: 0 });
  assert.equal(got.changed, true);
  assert.equal(out.learned[0].text, '先说结论，再说理由');
  assert.ok(doc.includes('- 先说结论，再说理由\n'));
  const off2 = ruleOp({ doc: () => doc, save: (d) => { doc = d; }, day: '12-22', renamed() {}, rewrite() {} }, { t: 'inbox', op: 'rule', act: 'off', text: '默认终点：上线' });
  assert.equal(off2.section, '项目 errand', '撤掉时记着在哪一节，恢复回原处');
});

test('remember 的 replaces：换掉原来那条，不多出一条；默认终点不能这样换', () => {
  const r = writeRule(DOC, { text: '新客户问按季度付先问我', replaces: '客户问能不能按季度付：同意，每季度第一周付清', userTyped: '新客户先别答应', day: '2026-12-22' });
  assert.ok(r.ok && !r.dup && r.doc.includes('- 新客户问按季度付先问我（12-22）') && !r.doc.includes('第一周付清'));
  assert.equal(r.section, '通用');
  assert.throws(() => writeRule(DOC, { text: '默认随便', replaces: '默认终点：上线', userTyped: '改', day: '2026-12-22' }), /默认终点/);
});

test('改回原样：原来几条都回来，一条是另一条的一部分也不漏；“关于你”回到“关于你”；两节都有的只动卡片上那一节', () => {
  const op = (doc: string, m: object, before?: object[]) => {
    let out = doc;
    ruleOp({ doc: () => out, save: (d) => { out = d; }, day: '12-23', renamed() {}, rewrite() {}, find: () => ({ text: (m as { text: string }).text, section: '通用', before }) as never }, { t: 'inbox', op: 'rule', seq: 1, i: 0, ...m } as never);
    return out;
  };
  const doc = '# 通用\n- 截图都发手机版给我看（12-23）\n- 回复用中文\n\n# 项目：官网改版\n- 回复用中文\n\n# 关于你\n- 最近在赶进度\n';
  const back = op(doc, { act: 'back', text: '截图都发手机版给我看', section: '通用' }, [{ text: '截图发手机版的，' + '长'.repeat(230), section: '通用' }, { text: '截图发手机版的', section: '通用' }, { text: '喜欢看截图', section: '关于你' }]);
  assert.match(back, /^# 通用\n- 截图发手机版的，长+\n- 回复用中文\n- 截图发手机版的\n/);
  assert.match(back, /# 关于你\n- 最近在赶进度\n- 喜欢看截图\n$/);
  const off = op(doc, { act: 'off', text: '回复用中文', section: '项目 官网改版' });
  assert.match(off, /^# 通用\n- 截图.*\n- 回复用中文\n\n# 项目：官网改版\n\n# 关于你/);
  const gone = op(doc, { act: 'off', text: '最近在赶进度', section: '关于你' });
  assert.match(op(gone, { act: 'on', text: '最近在赶进度', section: '关于你' }), /# 关于你\n- 最近在赶进度（12-23）\n$/);
});
