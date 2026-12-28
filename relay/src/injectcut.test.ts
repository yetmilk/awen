// 「立即发送」的打断标记和“正在打断”状态（injectnow.ts）：npx tsx --test src/injectcut.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QueuedMessage, SessionMeta } from '../../shared/protocol';
import { autoInject, injectNow, onInjectCutting, onInjectResult, type InjectDeps } from './injectnow';

function fake(...ids: string[]) {
  const meta = { id: 'sess-0001', state: 'running', queued: ids.map((id, i) => ({ id, ts: i + 1, text: id })) } as unknown as SessionMeta;
  const sent: any[] = [];
  const find = (id: string) => meta.queued!.find((x) => x.id === id);
  const d: InjectDeps = {
    find: (_m, id) => find(id), patch: (_m, id, p) => void Object.assign(find(id) ?? {}, p),
    take: (_m, id) => { const i = meta.queued!.findIndex((x) => x.id === id); return i < 0 ? null : meta.queued!.splice(i, 1)[0]; },
    machine: () => ({ features: ['inject_now'], send: (m) => void sent.push(m) }), running: () => true,
    append: () => {}, changed: () => {}, delivered: () => {}, fmt: String,
  };
  return { meta, d, sent, q: (id: string) => find(id) as QueuedMessage };
}

test('点立即发送带打断；没点的、系统自动插的不带', () => {
  const f = fake('a');
  injectNow(f.d, f.meta, 'a', { single: true, cut: true });
  assert.equal(f.sent[0].cut, true);
  const g = fake('b');
  injectNow(g.d, g.meta, 'b', { single: true });
  assert.ok(!('cut' in g.sent[0]));
  const h = fake('c');
  h.q('c').source = 'supervisor';
  autoInject(h.d, [h.meta], 1e9, 1000);
  assert.ok(h.sent.length === 1 && !('cut' in h.sent[0]));
});

test('正在打断：记在排队消息上，送达后拿掉；不认识的 id 不管', () => {
  const f = fake('a');
  injectNow(f.d, f.meta, 'a', { single: true, cut: true });
  onInjectCutting(f.d, f.meta, { kind: 'inject_cutting', id: 'x', what: 'command' });
  assert.equal(f.q('a').now!.cutting, undefined);
  onInjectCutting(f.d, f.meta, { kind: 'inject_cutting', id: 'a', what: 'command' });
  assert.equal(f.q('a').now!.cutting, 'command');
  onInjectResult(f.d, f.meta, { kind: 'inject', id: 'a', ok: true });
  assert.equal(f.meta.queued!.length, 0);
});

test('连着点两条：第二条等第一条送到再打断；第一条不打断时第二条不等', () => {
  const f = fake('a', 'b');
  injectNow(f.d, f.meta, 'a', { single: true, cut: true });
  injectNow(f.d, f.meta, 'b', { single: true, cut: true });
  assert.equal(f.sent.length, 1);
  onInjectResult(f.d, f.meta, { kind: 'inject', id: 'a', ok: true });
  assert.deepEqual([f.sent[1].id, f.sent[1].cut], ['b', true]);
  const g = fake('a', 'b');
  injectNow(g.d, g.meta, 'a', { single: true });
  injectNow(g.d, g.meta, 'b', { single: true, cut: true });
  assert.deepEqual(g.sent.map((m) => m.id), ['a', 'b']);
});
