import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QueuedMessage, RelayToAgent, SessionEventBody, SessionMeta } from '../../shared/protocol';
import { autoInject, clearStaleNow, injectNow, onInjectResult, TURN_ENDED, type InjectDeps } from './injectnow';
import { AUTO_NOW_DEFAULT_MS, autoNowDue, autoNowMs, deliveryInfo, headBatch, mergedSource, mergeText, nowBatch } from './workqueue';

const fmt = (ts: number) => `T${ts}`;
const q = (id: string, ts: number, text: string, source?: QueuedMessage['source']): QueuedMessage => ({ id, ts, text, ...(source ? { source } : {}) });

test('自动插话阈值：默认 2 分钟，WQ_AUTO_NOW_MS 可改，0 关掉，乱写回默认', () => {
  assert.equal(AUTO_NOW_DEFAULT_MS, 2 * 60_000);
  assert.equal(autoNowMs({}), 2 * 60_000);
  assert.equal(autoNowMs({ WQ_AUTO_NOW_MS: '300000' }), 300_000);
  assert.equal(autoNowMs({ WQ_AUTO_NOW_MS: '0' }), 0);
  assert.equal(autoNowMs({ WQ_AUTO_NOW_MS: 'abc' }), 2 * 60_000);
  assert.equal(autoNowMs({ WQ_AUTO_NOW_MS: '-5' }), 2 * 60_000);
});

test('headBatch：队首一串普通消息一起发；系统授权消息单独发、保持先后', () => {
  const a = q('a', 1, 'A', 'lead'), b = q('b', 2, 'B'), c = q('c', 3, 'C', 'user-confirmed'), d = q('d', 4, 'D', 'lead');
  assert.deepEqual(headBatch([a, b, c, d]).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(headBatch([c, d]).map((x) => x.id), ['c']);
  assert.deepEqual(headBatch([c, c]).map((x) => x.id), ['c']);
  assert.deepEqual(headBatch([]), []);
});

test('nowBatch：所有还没在送的普通消息（跳过系统授权、已在送的）', () => {
  const a = q('a', 1, 'A', 'lead'), c = q('c', 2, 'C', 'user-confirmed'), d = { ...q('d', 3, 'D'), now: { since: 9 } }, e = q('e', 4, 'E', 'secretary');
  assert.deepEqual(nowBatch([a, c, d, e]).map((x) => x.id), ['a', 'e']);
});

test('mergeText：一条原样；多条有说明、编号、时间、来源，按先后', () => {
  assert.equal(mergeText([q('a', 1, '只有一条', 'lead')], fmt), '只有一条');
  const t = mergeText([q('a', 1, '先做 A', 'lead'), q('b', 2, '不对，做 B'), q('c', 3, '编译失败了', 'artifact-check')], fmt);
  assert.match(t, /^以下是你忙的时候收到的 3 条消息，冲突时以后面的为准：/);
  assert.ok(t.indexOf('【1】T1 来自事项负责 AI：\n先做 A') > 0);
  assert.ok(t.indexOf('【2】T2 来自用户：\n不对，做 B') > t.indexOf('【1】'));
  assert.ok(t.indexOf('【3】T3 来自系统（交互稿编译失败）') > t.indexOf('【2】'));
});

test('mergedSource：同来源照旧；混着用户的算用户；有负责 AI 的算负责 AI', () => {
  assert.equal(mergedSource([q('a', 1, '', 'lead'), q('b', 2, '', 'lead')]), 'lead');
  assert.equal(mergedSource([q('a', 1, ''), q('b', 2, '')]), undefined);
  assert.equal(mergedSource([q('a', 1, '', 'lead'), q('b', 2, '')]), undefined);
  assert.equal(mergedSource([q('a', 1, '', 'artifact-check'), q('b', 2, '', 'lead')]), 'lead');
  assert.equal(mergedSource([q('a', 1, '', 'artifact-check'), q('b', 2, '', 'deliver-limit')]), 'artifact-check');
});

test('autoNowDue：普通消息（不是用户自己打的）排够阈值、没在送、没自动试过才触发', () => {
  const now = 10 * 60_000, ms = 2 * 60_000;
  assert.equal(autoNowDue([q('a', now - ms, 'x', 'lead')], now, ms), true);
  assert.equal(autoNowDue([q('a', now - ms + 1, 'x', 'lead')], now, ms), false, '没到 2 分钟');
  assert.equal(autoNowDue([q('a', 0, 'x')], now, ms), false, '用户自己打的字不触发');
  assert.equal(autoNowDue([q('a', 0, 'x', 'user-confirmed')], now, ms), false, '系统授权不触发');
  assert.equal(autoNowDue([{ ...q('a', 0, 'x', 'lead'), autoNow: true }], now, ms), false, '试过一次不再试');
  assert.equal(autoNowDue([{ ...q('a', 0, 'x', 'lead'), now: { since: 1 } }], now, ms), false, '在送');
  assert.equal(autoNowDue([q('a', 0, 'x', 'lead')], now, 0), false, '阈值 0 = 关掉');
});

test('deliveryInfo：最早入队时间、合并条数', () => {
  assert.deepEqual(deliveryInfo('direct'), { via: 'direct' });
  assert.deepEqual(deliveryInfo('queue', [{ ts: 5 }]), { via: 'queue', queuedAt: 5 });
  assert.deepEqual(deliveryInfo('now', [{ ts: 5 }, { ts: 3 }]), { via: 'now', queuedAt: 3, merged: 2 });
});

/** 假的 relay：一个会话 + 电脑端 */
function fake(opts: { running?: boolean; features?: string[]; online?: boolean } = {}) {
  const meta = { id: 'sess-0001-xxxx', state: opts.running === false ? 'idle' : 'running', queued: [] as QueuedMessage[], accountId: 'acc' } as unknown as SessionMeta;
  const sent: RelayToAgent[] = [];
  const appended: SessionEventBody[] = [];
  const delivered: { q: QueuedMessage; info: unknown }[] = [];
  const d: InjectDeps = {
    find: (m, id) => m.queued?.find((x) => x.id === id),
    patch: (m, id, p) => {
      const x = m.queued?.find((y) => y.id === id);
      if (!x) return;
      Object.assign(x, p);
      for (const k of Object.keys(p) as (keyof QueuedMessage)[]) if (x[k] === undefined) delete x[k];
    },
    take: (m, id) => {
      const i = m.queued!.findIndex((x) => x.id === id);
      return i < 0 ? null : m.queued!.splice(i, 1)[0];
    },
    machine: () => (opts.online === false ? { features: opts.features ?? ['inject_now'] } : { features: opts.features ?? ['inject_now'], send: (msg) => void sent.push(msg) }),
    running: (m) => m.state === 'running',
    append: (_m, b) => void appended.push(b),
    changed: () => {},
    delivered: (_m, x, info) => void delivered.push({ q: x, info }),
    fmt: (_m, ts) => fmt(ts),
  };
  return { meta, d, sent, appended, delivered };
}

test('插话：整个队列（普通消息）合成一条插进去，整批标同一个 group；系统授权的留在排队', () => {
  const { meta, d, sent } = fake();
  meta.queued!.push(q('a', 1, '先做 A', 'lead'), q('c', 2, '部署', 'user-confirmed'), q('b', 3, '改做 B', 'lead'));
  assert.deepEqual(injectNow(d, meta, 'b'), { ok: true });
  assert.equal(sent.length, 1);
  const inj = sent[0] as Extract<RelayToAgent, { t: 'inject' }>;
  assert.equal(inj.id, 'a', '插话 id 是这一批第一条');
  assert.equal(inj.source, 'lead');
  assert.match(inj.text, /收到的 2 条消息[\s\S]*先做 A[\s\S]*改做 B/);
  assert.ok(!/部署/.test(inj.text));
  assert.deepEqual(meta.queued!.filter((x) => x.now).map((x) => [x.id, x.now!.group]), [['a', 'a'], ['b', 'a']]);
  assert.ok(!meta.queued!.find((x) => x.id === 'c')!.now);
  // 已经在送的再点：不重发
  assert.deepEqual(injectNow(d, meta, 'a'), { ok: true });
  assert.equal(sent.length, 1);
});

test('插话送达：整批从排队拿掉，合成一条记进时间线（via now、最早入队时间、合并条数）', () => {
  const { meta, d, delivered } = fake();
  meta.queued!.push(q('a', 10, '先做 A', 'lead'), q('b', 20, '改做 B', 'lead'), q('c', 30, '部署', 'user-confirmed'));
  injectNow(d, meta, 'a');
  onInjectResult(d, meta, { kind: 'inject', id: 'a', ok: true });
  assert.deepEqual(meta.queued!.map((x) => x.id), ['c']);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].q.text, /收到的 2 条消息/);
  assert.equal(delivered[0].q.source, 'lead');
  assert.deepEqual(delivered[0].info, { via: 'now', queuedAt: 10, merged: 2 });
});

test('插话失败：整批放回排队写原因、时间线提示；这一轮结束还没结果的按失败算', () => {
  const { meta, d, appended } = fake();
  meta.queued!.push(q('a', 1, 'A', 'lead'), q('b', 2, 'B', 'lead'));
  injectNow(d, meta, 'b');
  onInjectResult(d, meta, { kind: 'inject', id: 'a', ok: false, reason: '工人这一轮刚好结束了' });
  assert.ok(meta.queued!.every((x) => !x.now && x.nowFail === '工人这一轮刚好结束了'));
  assert.ok(appended.some((e) => e.kind === 'notice' && /本轮未送达/.test(e.text)));
  injectNow(d, meta, 'a');
  assert.ok(meta.queued!.every((x) => x.now && !x.nowFail));
  clearStaleNow(d, meta);
  assert.ok(meta.queued!.every((x) => !x.now && x.nowFail === TURN_ENDED));
});

test('插话失败（relay 这边）：旧电脑端、电脑离线、系统授权消息都写明原因，不发 inject', () => {
  let f = fake({ features: [] });
  f.meta.queued!.push(q('a', 1, 'A', 'lead'));
  assert.equal(injectNow(f.d, f.meta, 'a').ok, false);
  assert.match(f.meta.queued![0].nowFail!, /版本旧/);
  assert.equal(f.sent.length, 0);
  f = fake({ online: false });
  f.meta.queued!.push(q('a', 1, 'A', 'lead'));
  assert.equal(injectNow(f.d, f.meta, 'a').ok, false);
  assert.match(f.meta.queued![0].nowFail!, /不在线/);
  f = fake();
  f.meta.queued!.push(q('c', 1, '部署', 'user-confirmed'));
  assert.equal(injectNow(f.d, f.meta, 'c').ok, false);
  assert.match(f.meta.queued![0].nowFail!, /系统授权/);
  assert.equal(f.sent.length, 0);
  f = fake({ running: false });
  f.meta.queued!.push(q('a', 1, 'A', 'lead'));
  assert.deepEqual(injectNow(f.d, f.meta, 'a'), { ok: false, reason: '工人没在跑' });
});

test('自动插话：排够 2 分钟插一次；失败后不再自动重试；用户自己打的字不触发', () => {
  const ms = AUTO_NOW_DEFAULT_MS;
  const { meta, d, sent } = fake();
  meta.queued!.push(q('u', 0, '用户的话'));
  assert.equal(autoInject(d, [meta], ms * 10, ms), 0, '只有用户的话：不自动插');
  meta.queued!.push(q('a', 1000, '负责 AI 的话', 'lead'));
  assert.equal(autoInject(d, [meta], 1000 + ms - 1, ms), 0, '还没到 2 分钟');
  assert.equal(autoInject(d, [meta], 1000 + ms, ms), 1);
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as Extract<RelayToAgent, { t: 'inject' }>).text, '负责 AI 的话');
  assert.ok(!meta.queued![0].now && meta.queued![1].autoNow);
  assert.equal(autoInject(d, [meta], 1000 + ms * 2, ms), 0, '在送：不重发');
  onInjectResult(d, meta, { kind: 'inject', id: 'a', ok: false, reason: '工人这一轮刚好结束了' });
  assert.equal(autoInject(d, [meta], 1000 + ms * 3, ms), 0, '失败后不再自动重试');
  assert.equal(sent.length, 1);
  // 新来的消息排够了还能再自动试一次（每条只试一次）
  meta.queued!.push(q('b', 1000 + ms * 3, '新的', 'lead'));
  assert.equal(autoInject(d, [meta], 1000 + ms * 4, ms), 1);
  assert.equal(sent.length, 2);
  // 暂停的、不在跑的不插
  const s2 = fake({ running: false });
  s2.meta.queued!.push(q('a', 0, 'x', 'lead'));
  assert.equal(autoInject(s2.d, [s2.meta], ms * 10, ms), 0);
});

test('Codex 本轮只排队：不自动重试，不混入授权消息，换轮后再判断插话能力', () => {
  const { meta, d, sent } = fake();
  const ms = AUTO_NOW_DEFAULT_MS;
  meta.injectBlocked = 'Codex 不支持中途插话';
  meta.queued!.push(q('a', 0, '补充', 'lead'), q('b', 1, '授权操作', 'user-confirmed'), q('c', 2, '追加'));
  assert.equal(autoInject(d, [meta], ms * 2, ms), 0);
  assert.equal(injectNow(d, meta, 'a').ok, false);
  assert.match(meta.queued![0].nowFail!, /Codex/);
  assert.equal(meta.queued![1].nowFail, undefined);
  assert.equal(injectNow(d, meta, 'b').ok, false);
  assert.match(meta.queued![1].nowFail!, /系统授权/);
  assert.equal(autoInject(d, [meta], ms * 3, ms), 0);
  assert.equal(sent.length, 0);
  assert.ok(meta.queued!.every(x => !x.now && !x.autoNow));
  assert.deepEqual(headBatch(meta.queued!).map(x => x.id), ['a']);
  d.take(meta, 'a');
  assert.deepEqual(headBatch(meta.queued!).map(x => x.id), ['b']);
  d.take(meta, 'b');
  meta.injectBlocked = undefined;
  assert.equal(injectNow(d, meta, 'c').ok, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].t === 'inject' && sent[0].text === '追加');
});

test('自动插话：旧电脑端失败也只试一次', () => {
  const ms = AUTO_NOW_DEFAULT_MS;
  const { meta, d, sent } = fake({ features: [] });
  meta.queued!.push(q('a', 0, 'x', 'lead'));
  assert.equal(autoInject(d, [meta], ms, ms), 1);
  assert.ok(meta.queued![0].autoNow && /版本旧/.test(meta.queued![0].nowFail!));
  assert.equal(autoInject(d, [meta], ms * 5, ms), 0);
  assert.equal(sent.length, 0);
});

test('Codex 明确报告不支持后保留原消息，本轮不再发插话', () => {
  const { meta, d, sent } = fake();
  meta.steerTurnId = 'turn';
  meta.queued!.push(q('a', 1, '下轮再做'), q('b', 2, '改方向'));
  injectNow(d, meta, 'b', { single: true });
  assert.ok(sent[0].t === 'inject' && sent[0].steerTurnId === 'turn' && sent[0].text === '改方向');
  onInjectResult(d, meta, { kind: 'inject', id: 'b', ok: false, unsupported: true, reason: '此版本 Codex 不支持插话' });
  assert.equal(meta.steerTurnId, undefined);
  assert.match(meta.injectBlocked!, /不支持/);
  assert.ok(meta.queued!.length === 2 && meta.queued!.every(x => !x.now));
  assert.equal(injectNow(d, meta, 'b', { single: true }).ok, false);
  assert.equal(sent.length, 1);
});

test('连续发送等前一条回执，保留顺序和后续编辑，不重复送达', () => {
  const { d, meta, sent, delivered } = fake();
  for (const id of ['a', 'b', 'c']) {
    meta.queued!.push(q(id, 1, id));
    injectNow(d, meta, id, { single: true });
  }
  assert.equal(sent.length, 1);
  assert.ok(meta.queued![1].afterReceipt && !meta.queued![1].now);
  d.patch(meta, 'b', { text: '修改后' });
  d.take(meta, 'c');
  for (const id of ['a', 'a', 'b']) onInjectResult(d, meta, { kind: 'inject', id, ok: true });
  assert.equal(sent.length, 2);
  assert.deepEqual(delivered.map(e => e.q.text), ['a', '修改后']);
});

test('前条失败、停止或轮次结束，不继续向旧轮次发送后续消息', () => {
  for (const end of ['fail', 'stopped', 'ended']) {
    const { d, meta, sent } = fake();
    for (const id of ['a', 'b']) {
      meta.queued!.push(q(id, 1, id));
      injectNow(d, meta, id, { single: true });
    }
    if (end === 'fail') onInjectResult(d, meta, { kind: 'inject', id: 'a', ok: false, reason: '失败' });
    else {
      meta.queuePaused = end === 'stopped';
      clearStaleNow(d, meta);
      onInjectResult(d, meta, { kind: 'inject', id: 'a', ok: true });
    }
    assert.equal(sent.length, 1);
    assert.equal(meta.queued!.length, 2);
    assert.ok(meta.queued!.every(x => !x.now && !x.afterReceipt));
  }
});
