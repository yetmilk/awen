// 给“替你定的”点赞（decisions.ts 的 like、together.ts 的 streak）。npx tsx --test src/minelike.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DecisionLog, pendingRef } from './decisions';
import { Together, classKey, type TogetherDeps } from './together';

function rig(name = '换图') {
  const w = { now: Date.parse('2026-12-24T04:00:00Z'), doc: '# 项目：官网\n- 乙\n', marks: 0 };
  const log = new DecisionLog(null, () => ({ project: '官网' }), () => w.now);
  const d = { dataDir: null, now: () => w.now, doc: () => w.doc, setDoc: (_a: string, t: string) => { w.doc = t; }, post: () => ({ seq: 1 }), decisions: (a: string) => log.list(a),
    setClass: (a: string, i: string, k: string) => log.setClass(a, i, k), names: (_a: string, p: string) => [p], changed: () => {} } as unknown as TogetherDeps;
  const t = new Together(d);
  log.onUser = (a, r) => t.onUser(a, r);
  log.onOverturned = (a, r) => t.onOverturned(a, r);
  log.onMarks = () => { w.marks++; };
  t.init([{ id: 'u', legacy: true }]);
  const key = classKey('官网', name);
  let n = 0;
  const dec = (o = {}) => { w.now += 1000; return log.decided('u', { kind: 'decision', via: 'pending', question: '用哪张' + ++n, options: ['用 A', '用 B'], chosen: '用 A', option: '用 A', sessionId: 's1', taskId: 't1', cls: key, ...o })!; };
  const like = (r: { id: string }, on = true) => { w.now += 1000; log.like('u', 't1', r.id, on); };
  const pass = (...xs: { id: string }[]) => { w.now += 1000; log.accepted('u', log.list('u').filter((r) => xs.some((x) => x.id === r.id))); };
  const c = () => t.classes('u').find((x) => x.key === key)!;
  const row = (r: { id: string }) => log.list('u').find((x) => x.id === r.id)!;
  return { w, log, t, key, dec, like, pass, c, row };
}

test('赞一条算一次，够三次问放不放；取消跟着撤，问的也收回', () => {
  const r = rig(), [a, b, d] = [r.dec(), r.dec(), r.dec()];
  r.like(a); r.like(a); assert.equal(r.c().n, 1, '重复点不多算');
  r.like(b); r.like(d);
  assert.deepEqual([r.c().n, r.c().offer], [3, true]);
  r.like(d, false);
  assert.deepEqual([r.c().n, r.c().offer], [2, undefined]);
  assert.equal(r.w.marks, 4, '真变了才推');
  assert.deepEqual(r.log.marks('u'), { liked: [a.id, b.id], changed: [] });
});

test('同一条又赞又验收只算一次，先后都一样；取消赞以后验收那次还算', () => {
  const r = rig(), a = r.dec(), b = r.dec();
  r.like(a); r.pass(a); assert.equal(r.c().n, 1);
  r.pass(b); assert.equal(r.c().n, 2);
  r.like(b); assert.equal(r.c().n, 2);
  r.like(b, false); assert.equal(r.c().n, 2);
});

test('赞过又改主意：按推翻算，赞没了，也不能再赞', () => {
  const r = rig(), a = r.dec(), b = r.dec();
  r.like(a); r.like(b);
  r.log.changed('u', b.id, '用 B');
  assert.equal(r.c().n, 0);
  assert.equal(r.row(b).outcome, 'overturned');
  assert.equal(r.row(b).like, undefined);
  assert.deepEqual(r.log.marks('u'), { liked: [a.id], changed: [b.id] });
  assert.throws(() => r.like(b), /已经改过/);
  // 不走弹层、直接在事项里说改选别的也一样
  const d = r.dec(); r.like(d); assert.equal(r.c().n, 1);
  r.log.userSaid('u', 's1', '用 B');
  assert.equal(r.row(d).outcome, 'overturned'); assert.equal(r.c().n, 0);
});

test('说过“还是先问我”重新数：以前算过的取消再赞、验收过再赞都不重算', () => {
  const r = rig(), xs = [r.dec(), r.dec(), r.dec()];
  r.like(xs[0]); r.like(xs[1]); r.pass(xs[2]);
  assert.equal(r.c().n, 3);
  r.w.now += 1000; r.t.decide('u', r.key, false);
  assert.equal(r.c().n, 0);
  r.like(xs[0], false); r.like(xs[0]); r.like(xs[2]); r.pass(xs[1]);
  assert.equal(r.c().n, 0);
  r.like(r.dec()); assert.equal(r.c().n, 1);
});

test('同一个问题后来他自己照推荐选了、或她回了两次：都只算一次', () => {
  const r = rig(), a = r.dec({ question: '用哪张？' });
  r.w.now += 1000;
  r.log.open('u', { ref: pendingRef('s1'), kind: 'decision', via: 'pending', question: '用哪张？', options: ['用 A', '用 B'], recommend: '用 A', sessionId: 's1', cls: r.key });
  r.log.answer('u', pendingRef('s1'), '用 A');
  assert.equal(r.c().n, 1);
  r.like(a); assert.equal(r.c().n, 1);
  const x = r.dec({ via: 'ask', ref: 'ua:s1:q', question: '要不要' }), y = r.dec({ via: 'ask', ref: 'ua:s1:q', question: '要不要' });
  r.like(x); r.like(y); assert.equal(r.c().n, 2);
});

test('赞了很久、验收看过以后再说改选别的，都按改主意算；同一问题他又自己写了回复，赞也去掉', () => {
  const r = rig(), a = r.dec();
  r.w.now += 10 * 86400_000; r.like(a);
  r.log.userSaid('u', 's1', '顺便问下进度'); assert.equal(r.row(a).outcome, undefined);
  r.log.userSaid('u', 's1', '用 B'); assert.equal(r.row(a).outcome, 'overturned'); assert.equal(r.c().n, 0);
  const b = r.dec(); r.log.userSaid('u', 's1', '亮一点'); r.pass(b); assert.equal(r.c().n, 0);
  r.like(b); assert.equal(r.c().n, 1);
  r.log.userSaid('u', 's1', '用 B'); assert.equal(r.row(b).outcome, 'overturned');
  const d = r.dec({ question: '用哪张？' }); r.like(d);
  r.w.now += 1000;
  r.log.open('u', { ref: pendingRef('s1'), kind: 'decision', via: 'pending', question: '用哪张？', options: ['用 A', '用 B'], sessionId: 's1' });
  r.log.answer('u', pendingRef('s1'), '两张拼一起');
  assert.deepEqual(r.log.marks('u').liked, []);
});

test('没点赞的验收计数和以前一样；点赞只会加不会减', () => {
  const r = rig(), ask = () => r.dec({ via: 'ask', ref: 'ua:s1:q', question: '要不要' });
  const xs = [ask(), ask(), ask()];
  for (const x of xs) r.pass(x);
  assert.equal(r.c().n, 3);
  r.like(xs[1]); assert.equal(r.c().n, 3);
});

test('花钱、对外、授权的赞再多也不问；没点不影响统计', () => {
  for (const name of ['花钱买素材', '给权限', '对外发公告']) {
    const r = rig(name);
    for (let i = 0; i < 7; i++) r.like(r.dec());
    assert.deepEqual([r.c().state, r.c().offer], ['guard', undefined], name);
  }
  const r = rig();
  for (let i = 0; i < 4; i++) r.like(r.dec({ kind: 'auth' }));
  assert.deepEqual([r.c().n, r.c().offer], [0, undefined], '授权类的');
});

test('日志里看得到；说不准的赞了算认可，取消恢复原样；存盘重读还在', () => {
  const r = rig(), a = r.dec(), b = r.dec();
  r.log.userSaid('u', 's1', '颜色再亮点');
  const rep = () => r.log.report('u', { from: '2026-12-01', to: '2026-12-31' }, 'Asia/Shanghai') as unknown as { awenDecided: Record<string, number>; records: object[] };
  assert.equal(rep().awenDecided.uncertain, 2);
  r.like(a);
  assert.deepEqual([rep().awenDecided.uncertain, rep().awenDecided.confirmed], [1, 1]);
  const v = rep().records.filter((x) => 'liked' in x);
  assert.equal(v.length, 1);
  assert.equal(r.log.forHabits('u', r.w.now - 500, String).length, 1, '回看规矩时带上刚赞的');
  r.like(a, false);
  assert.equal(rep().awenDecided.uncertain, 2);
  assert.throws(() => r.log.like('u', 't2', b.id, true), /没找到/);
  assert.throws(() => r.log.like('u', 't1', r.dec({ via: 'close' }).id, true), /没找到/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minelike-'));
  const one = new DecisionLog(dir), x = one.decided('u', { kind: 'decision', via: 'ask', question: 'q', chosen: 'c', taskId: 't1' })!;
  one.like('u', 't1', x.id, true);
  assert.deepEqual(new DecisionLog(dir).marks('u').liked, [x.id]);
  fs.rmSync(dir, { recursive: true, force: true });
});
