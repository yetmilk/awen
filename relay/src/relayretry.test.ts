// 秘书转话遗漏：协调轮出错时留言重试 / 放弃并告诉用户（relayretry.ts）、认出“让秘书转话”（friction.ts isRelayAsk）。npx tsx --test src/relayretry.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RELAY_RETRY_MAX, relayLostText, relayRoundPlan } from './relayretry';
import { InboxStore } from './lead';
import { isRelayAsk } from './friction';

test('relayRoundPlan：成功了都算处理过', () => {
  assert.deepEqual(relayRoundPlan({ ok: true, touched: true, items: [{ id: 'a' }, { id: 'b', tries: 2 }] }), { done: ['a', 'b'], retry: [], giveUp: [] });
});

test('relayRoundPlan：出错且还没对外做过事（例如电脑断开）→ 放回去重试，次数用完才放弃', () => {
  const p = relayRoundPlan({ ok: false, touched: false, items: [{ id: 'a' }, { id: 'b', tries: RELAY_RETRY_MAX - 2 }, { id: 'c', tries: RELAY_RETRY_MAX - 1 }] });
  assert.deepEqual(p, { done: [], retry: ['a', 'b'], giveUp: ['c'] });
});

test('relayRoundPlan：出错但已经转出去一部分 → 不重来（免得转两次），全部放弃并告诉用户', () => {
  assert.deepEqual(relayRoundPlan({ ok: false, touched: true, items: [{ id: 'a' }, { id: 'b' }] }), { done: [], retry: [], giveUp: ['a', 'b'] });
});

test('relayLostText：写清哪个事项的留言、为什么没处理', () => {
  const s = relayLostText([{ taskTitle: '登录改版', text: '接口改了，告诉支付事项' }], '家里台式机 断开了', false);
  assert.match(s, /家里台式机 断开了/);
  assert.match(s, /1 条负责 AI 的留言/);
  assert.match(s, /「登录改版」：接口改了/);
  assert.match(s, new RegExp(`重试了 ${RELAY_RETRY_MAX} 次`));
  assert.match(relayLostText([{ taskTitle: 'x', text: 'y' }], 'e', true), /转出去一部分/);
});

test('InboxStore.retry：记一次失败、留言还在待处理；markDone 后不再待处理', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-'));
  try {
    const s = new InboxStore(dir);
    s.add('acc', { id: 'a', at: Date.now(), taskId: 't', taskTitle: 'T', text: 'hi' });
    s.retry('acc', ['a']);
    s.retry('acc', ['a']);
    assert.equal(s.pending('acc')[0]?.tries, 2);
    s.markDone('acc', ['a']);
    assert.equal(s.pending('acc').length, 0);
    s.retry('acc', ['a']);
    assert.equal(s.list('acc')[0].tries, 2, '处理过的不再记');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isRelayAsk：让秘书转话认得出，“告诉我”和普通问题不算', () => {
  for (const t of ['帮我告诉登录事项换个颜色', '把这个转给它', '转告支付事项的负责 AI：接口改了', '跟登录事项说一声先别合并', '通知部署那个事项停一下', '把截图转给 A 事项'])
    assert.ok(isRelayAsk(t), t);
  for (const t of ['告诉我登录事项做到哪了', '把结果告诉我', '这个和登录事项有关吗', '开个事项改登录页', '', '转给你看看'])
    assert.ok(!isRelayAsk(t), t);
});
