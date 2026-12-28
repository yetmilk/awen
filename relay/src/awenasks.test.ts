// npx tsx --test src/awenasks.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AASK, AwenAsks, awenAskOf, cleanSpec, fallbackDue, userAskFrom, type AwenAsk } from './awenasks';

const ev = (o: Record<string, unknown> = {}) => ({ kind: 'awen_ask' as const, id: 'auth-1', ask: 'auth' as const, title: '打开 DemoApp 授权页', url: 'https://b.example/auth', code: 'AB12', expiresInSec: 420, options: ['我已授权'], ...o });

test('交来的一件：清洗、同 id 更新沿用起始时间、推回后再交算一次', () => {
  const a = awenAskOf(ev(), 's1', 't1', 1000) as AwenAsk;
  assert.equal(a.state, 'judging');
  assert.equal(a.expiresAt, 1000 + 420_000);
  assert.equal(a.bounces, 0);
  assert.ok(a.dueAt! > 1000);
  assert.deepEqual(awenAskOf(ev({ title: ' ' }), 's1', 't1', 1), { error: 'title 不能为空' });
  assert.equal((awenAskOf(ev({ ask: 'nope', url: 'javascript:x' }), 's1', undefined, 1) as AwenAsk).kind, 'stuck');
  assert.equal((awenAskOf(ev({ url: 'javascript:x' }), 's1', undefined, 1) as AwenAsk).url, undefined);
  const b = awenAskOf(ev({ code: 'CD34' }), 's1', 't1', 5000, { ...a, state: 'handled' }) as AwenAsk;
  assert.equal(b.since, 1000);
  assert.equal(b.bounces, 1);
  assert.equal(b.code, 'CD34');
  assert.equal((awenAskOf(ev({ recommend: '不在选项里' }), 's1', 't1', 1) as AwenAsk).recommend, undefined);
});

test('兜底时间：平常一分钟；有时效的不超过剩余时间的 1/3', () => {
  assert.equal(fallbackDue(0), AASK.fallbackMs);
  assert.equal(fallbackDue(0, 90_000), 30_000);
  assert.equal(fallbackDue(0, 3_000), AASK.fallbackMinMs);
  assert.equal(fallbackDue(0, 3600_000), AASK.fallbackMs);
});

test('挂进待你处理：链接、码、倒计时、截图视频从原件拷，不用她写的', () => {
  const src = awenAskOf(ev({ media: ['out/a.png'] }), 's1', 't1', 1000) as AwenAsk;
  const u = userAskFrom({ from: 'auth-1', title: '#272 要你点一下 DemoApp 授权', url: 'https://wrong', code: 'XXXX' }, src, 'awen', 's1', 't1', 2000);
  assert.ok(!('error' in u));
  if ('error' in u) return;
  assert.equal(u.url, 'https://b.example/auth');
  assert.equal(u.code, 'AB12');
  assert.equal(u.expiresAt, src.expiresAt);
  assert.deepEqual(u.files, ['out/a.png']);
  assert.equal(u.title, '#272 要你点一下 DemoApp 授权');
  assert.equal((userAskFrom({ id: 'mine', title: 'x' }, src, 'awen', 's1', 't1', 2000) as { id: string }).id, 'auth-1', '有原件用原件的 id（撤回、刷新对得上）');
  assert.equal(u.kind, 'auth');
  assert.equal(u.by, 'awen');
  assert.deepEqual(u.options, ['我已授权']);
  // 兜底原样转：全部用原件；machine / stuck 变成“要你动手”
  const d = userAskFrom({}, awenAskOf(ev({ ask: 'machine', title: '重启电脑端' }), 's1', 't1', 1) as AwenAsk, 'direct', 's1', 't1', 2);
  assert.ok(!('error' in d) && d.kind === 'act' && d.by === 'direct' && d.title === '重启电脑端');
  // 聊天里她自己挂的（没有原件）
  const c = userAskFrom(cleanSpec({ kind: 'decision', title: '要不要换台式机', options: ['换', '不换'], recommend: '换', expires_in_sec: 60 })!, undefined, 'awen', '', undefined, 0);
  assert.ok(!('error' in c) && c.sessionId === '' && c.recommend === '换' && c.expiresAt === 60_000);
  assert.deepEqual(userAskFrom({}, undefined, 'awen', '', undefined, 0), { error: 'title 不能为空' });
});

test('她写的 user_ask：清洗', () => {
  assert.equal(cleanSpec(null), undefined);
  assert.equal(cleanSpec({ text: '只有说明' }), undefined);
  assert.deepEqual(cleanSpec({ from: 'a', options: ['x', '', 'y', 'z', 'w', 'v'] }), { from: 'a', options: ['x', 'y', 'z', 'w'] });
});

test('表：防失控上限、到点兜底、存盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awenasks-'));
  try {
    const t = new AwenAsks(dir);
    for (let i = 0; i < AASK.perSession; i++) {
      assert.equal(t.admit('acc', 's1', 'a' + i, 1000).ok, true);
      t.put('acc', awenAskOf(ev({ id: 'a' + i }), 's1', 't1', 1000) as AwenAsk);
    }
    const full = t.admit('acc', 's1', 'new', 1000);
    assert.equal(full.ok, false);
    assert.equal(t.admit('acc', 's1', 'a0', 1000).ok, true, '同一件的更新照收');
    for (let i = 0; i < AASK.perHour; i++) t.admit('acc', 's2', 'x', 2000);
    assert.equal(t.admit('acc', 's2', 'x', 2000).ok, false, '一小时交太多次');
    assert.equal(t.admit('acc', 's2', 'x', 2000 + 3600_000).ok, true);
    assert.equal(t.due('acc', 1000).length, 0);
    assert.equal(t.due('acc', 1000 + AASK.fallbackMs).length, AASK.perSession);
    t.mark('acc', 's1', 'a0', 'held', 1001);
    assert.equal(t.due('acc', 1000 + AASK.fallbackMs).length, AASK.perSession - 1, '她看过了先不动的不兜底');
    t.mark('acc', 's1', 'a1', 'forwarded', 1001);
    const again = new AwenAsks(dir);
    assert.equal(again.get('acc', 's1', 'a0')?.state, 'held');
    assert.deepEqual(again.accounts(), ['acc']);
    assert.equal(again.due('acc', 1001 + AASK.keepMs).length, AASK.perSession - 1, '先压着的到点了也算（再叫她看一次）');
    const held = again.get('acc', 's1', 'a0')!;
    assert.equal(held.dueAt, 1001 + AASK.holdMs);
    again.mark('acc', 's1', 'a0', 'judging', 5000);
    assert.equal(again.get('acc', 's1', 'a0')!.looks, 1, '到点再叫：记成看过一次，不算推回');
    assert.equal(again.get('acc', 's1', 'a0')!.bounces, 0);
    assert.equal(again.get('acc', 's1', 'a0')!.updatedAt, 1000, '改状态不动 updatedAt（它只记执行 AI 交 / 更新的时间）');
    assert.equal(again.get('acc', 's1', 'a1'), undefined, '办完太久的拿掉');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
