// 收件箱的处理过程：照系统记的翻成大白话；没查写没查，对不上是哪条的写一起看的，没记到的不补编
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Inbox } from './inbox';
import { splitRound, stepOf, traceView, TRACE, type TraceRound } from './inboxtrace';
import type { InboxOutcome, InboxStep } from '../../shared/inbox';

const T = 1_700_000_000_000;
const ok = (tool: string, args: unknown, data: unknown) => stepOf(tool, args, { data }, T, () => ({ id: 'tk1', title: '登录页白屏' }));
const out = (kind: InboxOutcome['kind'], text: string, at: number, by: InboxOutcome['by'] = 'awen', ref?: string): InboxOutcome => ({ kind, text, at, by, ...(ref ? { ref } : {}) });
const round = (r: Partial<TraceRound>): TraceRound => ({ steps: [], marks: [], inbox: [], talk: [], at: T, ...r });

test('工具翻成大白话：查了什么、结果；看收件箱和说话不算步骤', () => {
  assert.equal(ok('mark_inbox', {}, {}), undefined);
  assert.equal(ok('post_message', {}, {}), undefined);
  assert.deepEqual(ok('read_chat', { query: '按季度' }, { lines: [], matches: 0 }), { at: T, k: 'look', t: '翻了聊天记录，找“按季度”', r: '没找到' });
  assert.deepEqual(ok('read_task', { taskId: 'x' }, { id: 'tk1', title: '退款页修复', status: '上周三上线' }), { at: T, k: 'look', t: '看了事项「退款页修复」', r: '上周三上线', ref: { kind: 'task', id: 'tk1' } });
  assert.deepEqual([ok('quick_query', { question: '查白屏' }, { created: false })!.t, ok('quick_query', { question: '查白屏' }, { id: 'q1' })!.t], ['想让电脑查：查白屏', '让电脑查：查白屏']);
  assert.equal(ok('create_task', {}, { taskId: 'tk2', title: '查白屏' })!.t, '开了事项「查白屏」');
  assert.equal(ok('relay_to_task', { taskId: 'tk1' }, { delivered: true, title: '登录页白屏' })!.t, '把话转给了事项「登录页白屏」');
  const no = ok('relay_to_task', { taskId: 'tk1' }, { delivered: false, title: '登录页白屏', note: '事项已暂停' })!;
  assert.ok(no.fail && /没转成/.test(no.t));
  assert.equal(ok('以后新加的工具', {}, null)!.k, 'do', '不认识的工具也记一步，不漏');
});

test('没成的如实写；被系统拦下的说清为什么', () => {
  const s = stepOf('create_task', {}, { error: '这一轮只是外部推进收件箱的消息，create_task 用不了', blocked: true }, T)!;
  assert.deepEqual([s.t, s.r, s.fail], ['想开事项，系统拦下了', '外部来的消息，要你点头才能办', true]);
  assert.match(stepOf('read_task', {}, { error: '没有这个事项' }, T)!.t, /没查成/);
});

test('一条单独看：步骤全归它；几条一起看：对得上编号的只归那条，对不上的标明一起看的', () => {
  const look: InboxStep = { at: T, k: 'look', t: '看了事项清单' }, card: InboxStep = { at: T + 1, k: 'do', t: '挂了张卡请你定', ref: { kind: 'ask', id: 'ua1' } };
  assert.deepEqual(splitRound(round({ inbox: ['a'], steps: [look] }), () => []).get('a'), [look]);
  const m = splitRound(round({ inbox: ['a', 'b'], steps: [look, card], marks: [{ id: 'a', ref: 'ua1', at: T }, { id: 'b', at: T, detail: '您好，可以的' }] }), () => []);
  assert.deepEqual(m.get('a'), [{ ...look, with: 2 }, card]);
  assert.deepEqual(m.get('b')!.map((s) => s.t), ['看了事项清单', '写好了全文，没发出去']);
});

test('聊天里顺手改了去向：记你说的话和对得上的步骤，别的事不算进来', () => {
  const m = splitRound(round({ marks: [{ id: 'a', at: T }], said: '先不处理', steps: [{ at: T, k: 'do', t: '开了事项「别的」', ref: { kind: 'task', id: 'tk9' } }, { at: T, k: 'do', t: '把请你定的卡撤了', ref: { kind: 'ask', id: 'ua1' } }] }), () => ['ua1']);
  assert.deepEqual(m.get('a')!.map((s) => s.t), ['你说', '把请你定的卡撤了']);
});

test('没查就写没查；还差什么按状态算', () => {
  const v = traceView({ trace: [], traceAt: T, outcomes: [out('question', '要不要查？', T + 5)], from: '小林', external: true, status: 'decide', decide: 'question' })!;
  assert.deepEqual(v.steps.map((s) => s.t), ['没查，也没办']);
  assert.equal(v.left, '等你在聊天里回答');
  const h = traceView({ trace: [{ at: T, k: 'say', t: '你说', r: '先不处理' }], traceAt: T, outcomes: [out('hold', '先放着', T + 5)], from: '小陈', external: true, status: 'hold' })!;
  assert.equal(h.left, '没办，也没回复小陈');
  const d = (steps: InboxStep[], from?: string) => traceView({ trace: steps, traceAt: T, outcomes: [out('done', '好了', T + 5)], from, external: true, status: 'done' })!.left;
  assert.equal(d([{ at: T, k: 'look', t: '看了事项清单' }], '小周'), '没回复小周');
  assert.equal(d([{ at: T, k: 'do', t: '把话转给了事项「x」' }], '小周'), undefined, '转出去办的，可能已经回过，不乱说');
  assert.equal(d([{ at: T, k: 'look', t: '看了事项清单' }]), undefined);
});

test('加上记录之前处理的：说没有过程记录，只摆她写过的；还没看的不显示', () => {
  const v = traceView({ outcomes: [out('ask', '已挂卡', T), out('note', '你说先不处理', T + 9)], external: true, status: 'hold' })!;
  assert.equal(v.gap, 'all');
  assert.deepEqual(v.steps.map((s) => [s.t, s.r]), [['请你在「待你处理」里定', '已挂卡']]);
  assert.equal(traceView({ outcomes: [], external: true, status: 'wait' }), undefined);
  assert.equal(traceView({ trace: [], traceAt: T + 100, outcomes: [out('note', '早先的', T), out('done', '好', T + 200)], external: true, status: 'done' })!.gap, 'early');
});

test('让电脑去查的：答案回来了就摆答案', () => {
  const s: InboxStep = { at: T, k: 'look', t: '让电脑查：x', ref: { kind: 'quick', id: 'q1' } };
  assert.equal(traceView({ trace: [s], traceAt: T, outcomes: [out('note', 'n', T)], external: true, status: 'note' }, () => '旧链接没有跳转')!.steps[0].r, '旧链接没有跳转');
});

test('存得下、重启读得回；看到一半断了写明没记全', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ibtr-'));
  const ib = new Inbox(dir);
  const id = ib.add('a', { via: 'hook', trust: 'external', text: 'x' }, T).id;
  ib.traced('a', id, Array.from({ length: TRACE.perItem + 5 }, (_, i) => ({ at: T + i, k: 'look' as const, t: 's' + i })), T);
  assert.equal(ib.get('a', id)!.trace!.length, TRACE.perItem);
  ib.begin('a', [id], 'r', 'd', T + 99);
  assert.equal(new Inbox(dir).get('a', id)!.trace!.at(-1)!.k, 'gap');
  fs.rmSync(dir, { recursive: true, force: true });
});
