// 事项停住时系统自动推进：负责 AI 没处理的工人结果 / 你的消息、被电脑断开打断的轮次接上、你不在线时再推一次。
// npx tsx --test src/stall-auto.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { STALL, STALL_AWAY, awayStep, awayText, detectStall, stallStep, type AwayView, type StallView, type StallWorker } from './stall';
import { LEAD_RESUME, hasInputs, requeueRound, roundInterrupted, type ResumeState, type RoundInputs } from './leadresume';

const MIN = 60_000;
const HOUR = 60 * MIN;
const cfg = { ...STALL, workerSilentMs: 10 * MIN, leadIdleMs: 5 * MIN, nudgeBaseMs: 15 * MIN, maxNudges: 3, watchMs: 24 * HOUR };
const T0 = 1_000_000_000_000;

const task = (extra: Partial<TaskInfo> = {}): TaskInfo => ({ id: 'T', title: '事项', status: 'in_progress', sessionIds: ['W'], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L', ...extra });
const worker = (extra: Partial<StallWorker> = {}): StallWorker => ({ id: 'W', title: '修登录', running: false, lastAt: T0, seq: 10, ...extra });
const view = (extra: Partial<StallView> = {}): StallView => ({
  now: T0,
  task: task(),
  workers: [worker()],
  leadRunning: false,
  leadQueued: false,
  lastRoundAt: T0 - 10 * MIN,
  lastOkRoundAt: T0 - 10 * MIN,
  leadEverRan: true,
  userSeq: 5,
  ...extra,
});

// ---------- 1. 工人做完 / 出错 / 在等回复，负责 AI 没处理 ----------

test('工人做完了、负责 AI 一直没处理：催负责 AI，并把这个工人的结果再带上', () => {
  const v = view({ now: T0 + 6 * MIN, workers: [worker({ finishedAt: T0, outcome: 'done' })] });
  const s = detectStall(v, cfg);
  assert.equal(s?.kind, 'lead_idle');
  assert.equal(s?.key, 'idle', '和原来的“负责 AI 没接着做”共用一个卡点：计数 / 间隔 / 限次都共用');
  assert.deepEqual(s?.workers, ['W']);
  assert.match(s!.where, /「修登录」做完了，负责 AI 还没处理它的结果/);
  const r = stallStep(v, undefined, cfg);
  assert.equal(r.act?.type, 'nudge');
  assert.equal(r.act?.n, 1);
});

test('工人出错 / 在等回答也算；还没到 5 分钟不催', () => {
  const failed = detectStall(view({ now: T0 + 6 * MIN, workers: [worker({ finishedAt: T0, outcome: 'failed' })] }), cfg);
  assert.match(failed!.where, /出错了/);
  const asking = detectStall(view({ now: T0 + 6 * MIN, workers: [worker({ finishedAt: T0, outcome: 'asking', asking: true })] }), cfg);
  assert.match(asking!.where, /在等回答/);
  assert.equal(detectStall(view({ now: T0 + 3 * MIN, workers: [worker({ finishedAt: T0, outcome: 'done' })] }), cfg), undefined);
});

test('负责 AI 上一轮出错 / 被打断：工人结果不算处理过（按上一次成功的轮算）', () => {
  // 工人 T0 做完，负责 AI T0+1 那一轮失败（被打断），之后没人管
  const v = view({ now: T0 + 7 * MIN, lastRoundAt: T0 + MIN, lastOkRoundAt: T0 - 10 * MIN, workers: [worker({ finishedAt: T0, outcome: 'done' })] });
  const s = detectStall(v, cfg);
  assert.deepEqual(s?.workers, ['W']);
  assert.match(s!.where, /上一轮出错或被打断/);
  // 成功处理过（成功的一轮在工人做完之后）：只是普通的“没接着做”，不再重带结果
  const handled = detectStall(view({ now: T0 + 7 * MIN, lastRoundAt: T0 + MIN, lastOkRoundAt: T0 + MIN, workers: [worker({ finishedAt: T0, outcome: 'done' })] }), cfg);
  assert.equal(handled?.kind, 'lead_idle');
  assert.equal(handled?.workers, undefined);
  assert.match(handled!.where, /没有接着做/);
});

test('你的消息负责 AI 还没回复（那一轮丢了）：催的时候写出来', () => {
  const v = view({ now: T0 + 7 * MIN, lastRoundAt: T0 + MIN, lastOkRoundAt: T0 - 10 * MIN, lastUser: { at: T0, text: '接着把测试补上' }, workers: [] });
  const s = detectStall(v, cfg);
  assert.match(s!.where, /用户的消息（接着把测试补上）负责 AI 还没回复/);
  // 已经回复过了（成功的一轮在你的消息之后）
  const ok = detectStall(view({ now: T0 + 7 * MIN, lastRoundAt: T0 + MIN, lastOkRoundAt: T0 + MIN, lastUser: { at: T0, text: 'x' }, workers: [] }), cfg);
  assert.doesNotMatch(ok!.where, /还没回复/);
});

test('限次：同一个卡点催满 3 次后通知你一次，之后不再催', () => {
  const ws = [worker({ finishedAt: T0, outcome: 'done' })];
  let prev = undefined as ReturnType<typeof stallStep>['next'];
  const acts: string[] = [];
  for (let m = 6; m <= 6 * 60; m++) {
    const r = stallStep(view({ now: T0 + m * MIN, workers: ws }), prev, cfg);
    prev = r.next;
    if (r.act) acts.push(`${r.act.type}${r.act.n}@${m}`);
  }
  assert.deepEqual(acts, ['nudge1@6', 'nudge2@21', 'nudge3@51', 'notify3@111']);
});

test('排除：在等你回答 / 确认、先放着、自动推进暂停、做完待关闭、观察中、关闭了', () => {
  const ws = [worker({ finishedAt: T0, outcome: 'done' })];
  const excl: Partial<TaskInfo>[] = [
    { awaiting: { text: '选哪个？', since: T0 } },
    { confirm: { id: 'c', action: 'ship', sessionId: 'W', text: '合并', at: T0 } },
    { leadHold: { since: T0, reason: '烧额度' } },
    { done: { id: 'd', text: '好了', since: T0 } },
    { watch: { id: 'w', since: T0, until: T0 + 24 * HOUR, days: 1, result: '修好了', kinds: [], relapses: 0 } },
    { status: 'closed' },
  ];
  for (const e of excl) assert.equal(stallStep(view({ now: T0 + 30 * MIN, task: task(e), workers: ws }), undefined, cfg).act, undefined, JSON.stringify(e));
  // 另一个工人还在干活：不催
  assert.equal(detectStall(view({ now: T0 + 30 * MIN, workers: [...ws, worker({ id: 'W2', running: true, lastAt: T0 + 29 * MIN })] }), cfg), undefined);
  // 负责 AI 在跑 / 马上要跑：不催
  assert.equal(detectStall(view({ now: T0 + 30 * MIN, workers: ws, leadQueued: true }), cfg), undefined);
  // 看板不说已停：不催
  assert.equal(detectStall(view({ now: T0 + 30 * MIN, workers: ws, boardStopped: false }), cfg), undefined);
});

// ---------- 2. 被电脑断开 / 重启打断的负责 AI 轮接上 ----------

const state = (extra: Partial<ResumeState> = {}): ResumeState => ({ batch: new Set(), batchDue: false, relays: [], ...extra });
const inputs = (extra: Partial<RoundInputs> = {}): RoundInputs => ({ trigger: 'worker', workers: ['W'], relays: [], ...extra });

test('算不算被打断：电脑断开 / 重启中报回来的失败才算；负责 AI 自己出错、超时不算', () => {
  assert.equal(roundInterrupted({ ok: false, disconnected: true }), true);
  assert.equal(roundInterrupted({ ok: false, machineRestarting: true }), true);
  assert.equal(roundInterrupted({ ok: false }), false);
  assert.equal(roundInterrupted({ ok: true, disconnected: true }), false);
});

test('工人结果的轮被打断：工人放回待办，电脑回来接着处理', () => {
  const st = state();
  const r = requeueRound(st, inputs({ workers: ['W', 'W2'] }), T0);
  assert.equal(r.resumed, true);
  assert.deepEqual([...st.batch], ['W', 'W2']);
  assert.equal(st.batchDue, true);
});

test('你说话的轮被打断：重新要回复你，你的消息照样算新消息', () => {
  const st = state({ lastUserSeq: 99 }); // 开那一轮时已经挪到了最后
  requeueRound(st, inputs({ trigger: 'user', workers: [], userAfter: 40 }), T0);
  assert.equal(st.wantUser, T0);
  assert.equal(st.lastUserSeq, 40);
});

test('秘书转来的话、催办 / 观察的说明都放回去；和期间新来的合在一起', () => {
  const st = state({ relays: ['新来的'], stall: '新的催办', batch: new Set(['W3']) });
  requeueRound(st, inputs({ trigger: 'relay', workers: [], relays: ['旧的'], relayHops: 2, stall: '旧的催办', watch: '观察到期' }), T0);
  assert.deepEqual(st.relays, ['旧的', '新来的']);
  assert.equal(st.relayHops, 2);
  assert.equal(st.stall, '新的催办', '期间有新的催办就用新的');
  assert.equal(st.watch, '观察到期');
  assert.deepEqual([...st.batch], ['W3']);
  assert.equal(st.batchDue, false, '没有被打断的工人结果：不提前触发合批');
});

test('限次：一小时内最多自动接上 2 次，超了交给催办；过了一小时又可以', () => {
  const st = state();
  assert.equal(requeueRound(st, inputs(), T0, LEAD_RESUME).resumed, true);
  assert.equal(requeueRound(st, inputs(), T0 + 10 * MIN, LEAD_RESUME).resumed, true);
  const third = requeueRound(st, inputs({ workers: ['X'] }), T0 + 20 * MIN, LEAD_RESUME);
  assert.equal(third.resumed, false);
  assert.ok(!st.batch.has('X'), '没接上时什么都不改');
  assert.equal(requeueRound(st, inputs(), T0 + 61 * MIN, LEAD_RESUME).resumed, true);
});

test('没东西要处理的轮（例如只是空的催办）不算接上', () => {
  assert.equal(hasInputs(inputs({ workers: [] })), false);
  assert.equal(requeueRound(state(), inputs({ workers: [] }), T0).resumed, false);
});

// ---------- 3. 你不在线、事项停了很久：再推一次 ----------

const stallNotice = (since: number): NonNullable<TaskInfo['awaiting']> => ({ text: '这个事项卡住了：工人都停了', since, id: 'a1', stall: 'idle' });
const away = (extra: Partial<AwayView> = {}): AwayView => ({ now: T0 + 5 * HOUR, task: task({ awaiting: stallNotice(T0) }), userSeenAt: T0, leadRunning: false, leadQueued: false, ...extra });

test('你不在线、“卡住了”的通知挂了 4 小时以上：推一次；同一条通知不再推', () => {
  const hit = awayStep(away(), STALL_AWAY);
  assert.ok(hit);
  assert.equal(hit!.since, T0);
  assert.match(awayText(away().task, T0 + 5 * HOUR), /唯一一次/);
  // 推过了（记在 stallAway 上）
  assert.equal(awayStep(away({ task: task({ awaiting: stallNotice(T0), stallAway: { key: hit!.key, at: T0 + 5 * HOUR } }) }), STALL_AWAY), undefined);
  // 换了一条新通知：可以再推（新的一轮卡住，已经又催满 3 次了）
  const t2 = task({ awaiting: { ...stallNotice(T0 + HOUR), id: 'a2' }, stallAway: { key: hit!.key, at: T0 } });
  assert.ok(awayStep(away({ task: t2, now: T0 + 6 * HOUR }), STALL_AWAY));
});

test('不推：你刚在线过、通知还不够久、太老的通知、负责 AI 在跑', () => {
  assert.equal(awayStep(away({ userSeenAt: T0 + 5 * HOUR - 10 * MIN }), STALL_AWAY), undefined);
  assert.equal(awayStep(away({ now: T0 + 3 * HOUR, userSeenAt: 0 }), STALL_AWAY), undefined);
  assert.equal(awayStep(away({ now: T0 + 4 * 24 * HOUR }), STALL_AWAY), undefined);
  assert.equal(awayStep(away({ leadRunning: true }), STALL_AWAY), undefined);
  assert.equal(awayStep(away({ leadQueued: true }), STALL_AWAY), undefined);
});

test('不推：负责 AI 自己问你的问题、要你确认、先放着、自动推进暂停、做完待关闭、观察中、关闭了', () => {
  const a = stallNotice(T0);
  const excl: Partial<TaskInfo>[] = [
    { awaiting: { text: '选哪个方案？', since: T0, id: 'q' } }, // 不是系统的卡住通知
    { awaiting: a, confirm: { id: 'c', action: 'deploy', sessionId: 'W', text: '部署', at: T0 } },
    { awaiting: a, parked: { since: T0, at: T0 } },
    { awaiting: a, leadHold: { since: T0, reason: 'x' } },
    { awaiting: a, done: { id: 'd', text: '好了', since: T0 } },
    { awaiting: a, watch: { id: 'w', since: T0, until: T0 + 24 * HOUR, days: 1, result: '好了', kinds: [], relapses: 0 } },
    { awaiting: a, status: 'closed' },
    { awaiting: a, leadId: undefined },
  ];
  for (const e of excl) assert.equal(awayStep(away({ task: task(e) }), STALL_AWAY), undefined, JSON.stringify(e));
});
