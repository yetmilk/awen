import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent, SessionMeta } from '../../shared/protocol';
import { LEGACY_RESUME_MS, cutReport, cutState, finishedAfterCut, isCut, legacyCut, turnWithoutCut } from './restartcut';

const ev = (...xs: object[]) => xs.map((x, i) => ({ seq: i + 1, ts: i, ...x })) as unknown as SessionEvent[];
const LOST = { kind: 'error', message: '电脑端断开连接，任务已中断；电脑重新连上后系统会自动让你接着做' };
const cutMeta = (x: Partial<SessionMeta> = {}) => ({ state: 'error', pending: { kind: 'failed', text: '', since: 1000, sys: 'restart' }, autoResume: { reason: 'restart', attempt: 1, max: 2, at: 2000 }, ...x }) as SessionMeta;

test('断线 / 重启打断的记成 error，不和你亲手停的混在一起', () => {
  assert.equal(cutState('stopped', ev({ kind: 'text', text: 'x' }, LOST)), 'error');
  assert.equal(cutState('stopped', ev({ kind: 'text', text: 'x' })), 'stopped', '你停的照旧');
  assert.equal(cutState('idle', ev(LOST)), 'idle');
  assert.equal(cutState('error', ev({ kind: 'error', message: '别的错' })), 'error');
});

test('你点了停止、还没停下就断线重启：算你停的', () => {
  const turn = ev({ kind: 'text', text: 'x' }, LOST);
  assert.equal(cutState('stopped', turn, true), 'stopped');
  assert.equal(cutState('error', turn, true), 'stopped');
  assert.deepEqual(turnWithoutCut(turn, true).map((e) => e.kind), ['text']);
  assert.equal(isCut(cutMeta({ stopAsked: true })), false);
});

test('断线期间其实做完了：不算打断', () => {
  const turn = ev(LOST, { kind: 'report', status: 'done', text: '好了' }, { kind: 'result', ok: true });
  assert.ok(finishedAfterCut(turn));
  assert.deepEqual(turnWithoutCut(turn).map((e) => e.kind), ['report', 'result']);
  assert.ok(!finishedAfterCut(ev({ kind: 'result', ok: true }, LOST)));
});

test('取消过自动继续、别的原因停的、在跑的，都不是被重启打断', () => {
  assert.ok(isCut(cutMeta()));
  assert.ok(isCut(cutMeta({ autoResume: { reason: 'restart', attempt: 2, max: 2, off: 'exhausted' } })), '次数用完的点一次还能启动');
  assert.ok(!isCut(cutMeta({ autoResume: { reason: 'restart', attempt: 1, max: 2, off: 'cancelled' } })));
  assert.ok(!isCut(cutMeta({ state: 'running' })));
  assert.ok(!isCut(cutMeta({ pending: undefined, state: 'stopped' })));
});

test('升级前误记成已停止的：一天内的照原计划自动接，更早的等你点；你停的不动', () => {
  const s = cutMeta({ state: 'stopped' });
  assert.deepEqual(legacyCut(s, 5000), { state: 'error', autoResume: s.autoResume });
  assert.deepEqual(legacyCut(s, 1000 + LEGACY_RESUME_MS), { state: 'error', autoResume: undefined });
  assert.equal(legacyCut(cutMeta({ state: 'stopped', pending: undefined }), 5000), undefined);
  assert.equal(legacyCut(cutMeta(), 5000), undefined);
});

test('点完的结果：启动的和没启动的分开说', () => {
  const r = cutReport([{ id: 'a', name: '#1 「甲」', ok: true, text: '接着做了' }, { id: 'b', name: '#2 「乙」', ok: false, text: '是你暂停的，没动' }]);
  assert.match(r, /已处理 1 件：#1 「甲」：接着做了/); assert.match(r, /没启动的 1 件：#2 「乙」：是你暂停的/);
});
