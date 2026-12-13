// 工人“没说清楚就停了”（界面上的“等你（没说清楚）”）不是在等用户：自动推进照样催负责 AI，说明里写清楚不是等用户。
// npx tsx --test src/stall-unclear.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionMeta, TaskInfo, TaskStall } from '../../shared/protocol';
import { STALL, detectStall, stallStep, type StallView, type StallWorker } from './stall';
import { UNCLEAR_STATUS, workerResult, workerStatus } from './supervisor';

const MIN = 60_000;
const cfg = { ...STALL, workerSilentMs: 10 * MIN, leadIdleMs: 5 * MIN, nudgeBaseMs: 15 * MIN, maxNudges: 3, watchMs: 24 * 3600_000 };
// 12-12 17:48:00（台北）= 工人「归尘均衡内容续做」停下的时间
const T = Date.parse('2026-12-12T09:48:00Z');
const task = (extra: Partial<TaskInfo> = {}): TaskInfo => ({ id: 'T', title: '事项', status: 'in_progress', sessionIds: ['W'], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L', ...extra });
const view = (w: Partial<StallWorker>, extra: Partial<StallView> = {}): StallView => ({
  now: T,
  task: task(),
  workers: [{ id: 'W', title: '归尘均衡内容续做', running: false, lastAt: T, seq: 357, finishedAt: T, outcome: 'asking', unclear: true, ...w }],
  leadRunning: false,
  leadQueued: false,
  lastRoundAt: T + 29_000,
  lastOkRoundAt: T + 29_000,
  leadEverRan: true,
  userSeq: 2,
  ...extra,
});

test('真实情形 1：「归尘均衡内容续做」17:48 没说清楚就停，负责 AI 17:48:29 看过没动 → 5 分钟后自动催', () => {
  // 线上的催办记录：15:23 催过第 1 次（卡点 idle，指纹已经变了）
  const prev: TaskStall = { key: 'idle', sig: 'old', count: 1, since: T - 145 * MIN, nextAt: T - 130 * MIN, lastNudgeAt: T - 145 * MIN };
  assert.equal(stallStep(view({}, { now: T + 4 * MIN }), prev, cfg).act, undefined, '负责 AI 刚处理过，不到 5 分钟不催');
  const r = stallStep(view({}, { now: T + 6 * MIN }), prev, cfg);
  assert.equal(r.act?.type, 'nudge');
  assert.equal(r.act?.n, 1);
  assert.match(r.act!.stall.where, /「归尘均衡内容续做」这一轮没说清楚就停了（不是在等用户回答/);
  assert.doesNotMatch(r.act!.stall.where, /在等回答/);
  assert.doesNotMatch(r.act!.stall.userTodo, /回答它/);
});

test('真实情形 2：「接入模型入口交互稿」17:46 “Now rewriting routing.ts…”后停，17:13 催过第 2 次 → 照原计数接着催', () => {
  const fin = Date.parse('2026-12-12T09:46:16Z');
  const lead = Date.parse('2026-12-12T09:46:51Z');
  const prev: TaskStall = { key: 'idle', sig: 'old', count: 2, since: fin - 48 * MIN, nextAt: fin + 27 * MIN, lastNudgeAt: fin - 33 * MIN };
  const v = (now: number) => view({ title: '接入模型入口交互稿', finishedAt: fin, lastAt: fin }, { now, lastRoundAt: lead, lastOkRoundAt: lead });
  assert.equal(stallStep(v(lead + 4 * MIN), prev, cfg).act, undefined);
  const r = stallStep(v(lead + 5 * MIN + 30_000), prev, cfg);
  assert.equal(r.act?.type, 'nudge', '指纹变了：重新计数，离上次催已过 15 分钟，马上催');
  assert.equal(r.act?.n, 1);
});

test('负责 AI 还没处理过的“没说清楚”：照样算没处理的工人结果，催的时候把结果带上', () => {
  const s = detectStall(view({}, { now: T + 6 * MIN, lastRoundAt: T - 10 * MIN, lastOkRoundAt: T - 10 * MIN }), cfg);
  assert.deepEqual(s?.workers, ['W']);
  assert.match(s!.where, /没说清楚就停了（不是在等用户）/);
});

test('只有负责 AI 用 say(awaitUser) 挂起的问题算等用户；工人自己的“等你 / 没说清楚”不排除', () => {
  assert.equal(stallStep(view({}, { now: T + 30 * MIN, task: task({ awaiting: { text: '选哪个？', since: T } }) }), undefined, cfg).act, undefined);
  assert.equal(stallStep(view({}, { now: T + 30 * MIN }), undefined, cfg).act?.type, 'nudge');
  // 工人真的在问问题（needs_decision）：也交给负责 AI，照样催
  assert.equal(stallStep(view({ unclear: undefined, asking: true }, { now: T + 30 * MIN }), undefined, cfg).act?.type, 'nudge');
});

test('不和“工人在干活”冲突：另一个工人在跑且有输出时不催', () => {
  const busy: StallWorker = { id: 'W2', title: '别的', running: true, lastAt: T + 29 * MIN, seq: 1 };
  const v = view({}, { now: T + 30 * MIN });
  assert.equal(detectStall({ ...v, workers: [...v.workers, busy] }, cfg), undefined);
});

test('给负责 AI 看的状态：没说清楚不写成“等你”，真正要用户决定的照旧', () => {
  const meta = (pending: SessionMeta['pending']) => ({ id: 'W', title: 'x', state: 'idle', pending, lastSeq: 3 }) as unknown as SessionMeta;
  const unclear = meta({ kind: 'unreported', text: 'Now rewriting routing.ts…', since: T });
  assert.equal(workerStatus(unclear), UNCLEAR_STATUS);
  assert.doesNotMatch(workerStatus(unclear), /^等你/);
  assert.match(workerStatus(meta({ kind: 'decision', text: '选哪个', since: T })), /^等你（需要你决定）/);
  const r = workerResult({ meta: unclear, project: 'p', events: [] } as never, 'abc123');
  assert.doesNotMatch(r, /\n {2}等你：/);
  assert.match(r, /用户不用管，由你决定让它接着做还是收尾/);
});
