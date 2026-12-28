// Awen 按编号回告反馈人：npx tsx --test src/feedbackreply.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UserAsk } from '../../shared/userask';
import { FeedbackStore } from './feedback';
import { FeedbackHub } from './feedbackhub';
import { REPLY_OK_MS, replyCard, replyFacts, replyFeedback, saysSend } from './feedbackreply';
import { EXT_BLOCKED_TOOLS } from './inbox';

function setup(fail = false) {
  const task = { closed: false, fixed: true };
  const handed: string[] = [];
  const sup: { acc: string; body: Record<string, unknown> }[] = [];
  const pushed: string[] = [];
  const h = new FeedbackHub({
    store: new FeedbackStore(fs.mkdtempSync(path.join(os.tmpdir(), 'fbreply-'))),
    ctx: () => ({}), env: () => ({}), dev: () => false, adminId: () => 'admin', isAdmin: (a) => a === 'admin', forwardUrl: '',
    appendSup: (acc, body) => { if (fail && acc === 'u1') throw new Error('写不进去'); sup.push({ acc, body }); },
    notifyUser: (acc) => void pushed.push(acc),
    taskState: (id) => (id === 't1' ? task : undefined),
    handOver: (_a, _t, text) => { handed.push(text); return true; },
    createTask: (_a, i) => ({ id: 't1', no: 7, title: i.title }),
  });
  const rec = h.send('u1', h.draftFrom('u1', 'quick', { where: 'web', summary: '交互稿意见丢了' }).rec.id);
  sup.length = 0;
  return { h, task, handed, sup, pushed, rec, code: rec.code! };
}
const card = (o: Partial<UserAsk>): UserAsk => ({ id: 'a', sessionId: 's', kind: 'decision', title: '回告反馈人', since: 0, state: 'open', ...o });

test('用户这一轮发了话：按编号标记修好并回告；编号不分大小写；再调一次不重发', () => {
  const { h, sup, pushed, rec, code } = setup();
  const r = replyFeedback(h, 'admin', { code: code.toLowerCase(), reply: '修好了，刷新就行' }, true);
  assert.equal(r.ok, true);
  assert.equal(h.store.getById(rec.id)!.poolStatus, 'resolved');
  assert.equal(sup.length, 1);
  assert.equal(sup[0].acc, 'u1');
  assert.ok(String(sup[0].body.text).includes('修好了，刷新就行') && String(sup[0].body.text).includes(code));
  assert.deepEqual(pushed, ['u1']);
  const again = replyFeedback(h, 'admin', { code, reply: '再发一次' }, true) as { already?: boolean; reply?: string };
  assert.ok(again.already && again.reply === '修好了，刷新就行');
  assert.equal(sup.length, 1);
});

test('没点头不发；不是管理员、编号不对、没写话、话太长都不发', () => {
  const { h, sup, code } = setup();
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: 'x' }, false), /没有发/);
  assert.throws(() => replyFeedback(h, 'u1', { code, reply: 'x' }, true), /管理员/);
  assert.throws(() => replyFeedback(h, 'admin', { code: 'FB-0101-0000', reply: 'x' }, true), /没有编号/);
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: ' ' }, true), /reply 不能为空/);
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: '长'.repeat(301) }, true), /最多 300/);
  assert.equal(sup.length, 0);
});

test('点了卡片上的「发出去」：后台那一轮也能发，卡上的话交给 Awen，发完点头作废', () => {
  const { h, code } = setup();
  assert.deepEqual(replyCard(h, 'admin', card({ text: `${code} 的回告：修好了` }), 'choice', '发出去'), [code]);
  assert.match(replyFacts(h, 'admin')[0], /修好了/);
  assert.equal(replyFeedback(h, 'admin', { code, reply: '修好了' }, false).ok, true);
  assert.deepEqual(replyFacts(h, 'admin'), []);
});

test('先不发、不用了、过期的点头、别人的卡、验收卡都不算点头；后来选不发会撤掉前面的点头', () => {
  const { h, code } = setup();
  const c = card({ text: `${code} 回告：修好了` });
  assert.deepEqual(replyCard(h, 'admin', c, 'choice', '先不发'), []);
  assert.deepEqual(replyCard(h, 'u1', c, 'choice', '发出去'), []);
  assert.deepEqual(replyCard(h, 'admin', card({ title: '验收', text: `修复 ${code} 已上线` }), 'choice', '可以'), []);
  replyCard(h, 'admin', c, 'choice', '发出去', undefined, Date.now() - REPLY_OK_MS - 1);
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: 'x' }, false), /没有发/);
  replyCard(h, 'admin', c, 'choice', '发出去');
  replyCard(h, 'admin', c, 'dismiss', undefined);
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: 'x' }, false), /没有发/);
  for (const x of ['验收通过', '我弄好了', '我自己去发', '改一下再发', '可以发版']) assert.equal(saysSend(x), false, x);
  for (const x of ['发出去', '回告', '可以，发吧']) assert.equal(saysSend(x), true, x);
});

test('卡上没写编号：按反馈转成的事项、事项标题里的编号认', () => {
  const { h, rec, code } = setup();
  assert.deepEqual(replyCard(h, 'admin', card({}), 'choice', '发出去', { id: 'x', title: '别的事' }), []);
  assert.deepEqual(replyCard(h, 'admin', card({}), 'choice', '发出去', { id: 'x', title: `修复 ${code}：意见丢了` }), [code]);
  h.adminTriage('admin', rec.id);
  assert.deepEqual(replyCard(h, 'admin', card({}), 'choice', '发出去', { id: 't1', title: '改过的标题' }), [code]);
});

test('没送到反馈人的聊天：照实说；外部来的那一轮拦掉', () => {
  const { h, code } = setup(true);
  const r = replyFeedback(h, 'admin', { code, reply: '修好了' }, true);
  assert.equal(r.ok, false);
  assert.match(r.note!, /没送到/);
  assert.ok(EXT_BLOCKED_TOOLS.has('reply_feedback'));
});

test('反馈转成的事项关了：交给 Awen，不用点头就能回告；反馈池从处理中变成待回告、再变成已回告', () => {
  const { h, task, handed, sup, rec, code } = setup();
  h.adminTriage('admin', rec.id);
  assert.equal((h.adminList('admin').items[0] as { waitReply?: string }).waitReply, undefined);
  assert.throws(() => replyFeedback(h, 'admin', { code, reply: 'x' }, false), /还没关/);
  task.closed = true;
  h.onTaskClosed('admin', 't1');
  assert.ok(handed.length === 1 && handed[0].includes(code) && handed[0].length <= 300);
  let l = h.adminList('admin');
  assert.equal((l.items[0] as { waitReply?: string }).waitReply, 'fixed');
  assert.deepEqual([l.counts.triaged, l.counts.waiting], [0, 1]);
  assert.equal(replyFeedback(h, 'admin', { code, reply: '修好了' }, false).ok, true);
  assert.equal(sup.filter((x) => x.acc === 'u1').length, 1);
  l = h.adminList('admin');
  assert.deepEqual([(l.items[0] as { waitReply?: string }).waitReply, l.counts.waiting, l.counts.resolved], [undefined, 0, 1]);
  h.onTaskClosed('admin', 't1');
  assert.equal(handed.length, 1, '回告过的不再交');
});
