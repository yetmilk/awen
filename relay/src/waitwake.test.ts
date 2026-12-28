// 工人说在等、但没有进程会自己醒：系统过几分钟叫醒它；叫满了交给卡住检查。npx tsx --test src/waitwake.test.ts（在 relay 目录下）
// 复现 2026-12-13「做 Awen 的下载页」：16:00 工人把等 Release 构建放后台、声明 waiting 后结束，进程被关，没人叫醒，到 16:29 用户来问
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { WAIT_WAKE, bgWaitText, taskList, timerPending, waitWakeStep, wakeCount, wakeDone, type WakeView } from './waitwake';

const MIN = 60_000;
const cfg = { ...WAIT_WAKE, afterMs: 5 * MIN, parkedAfterMs: 30 * MIN, maxWakes: 3 };
const T0 = 1_797_148_801_000; // 16:00:01 声明 waiting
const waiting = { reason: '等 GitHub Release 构建 49084356785 跑完', since: T0 - 2.5 * MIN }; // 15:57:32 第一次声明，16:00 沿用
const v = (extra: Partial<WakeView> = {}): WakeView => ({ now: T0, waiting, busy: false, finishedAt: T0 + 46_000, ...extra });

test('复现 16:00：没有停靠的进程，一轮结束 5 分钟后叫醒（以前要等 60 分钟的等外部超时）', () => {
  assert.equal(waitWakeStep(v({ now: T0 + 4 * MIN }), cfg), undefined, '不到 5 分钟不叫');
  const a = waitWakeStep(v({ now: T0 + 6 * MIN }), cfg);
  assert.ok(a);
  assert.equal(a.n, 1);
  assert.equal(a.key, waiting.since);
  assert.match(a.text, /等 GitHub Release 构建 49084356785 跑完/);
  assert.match(a.text, /没有留着的进程会叫醒你/);
  assert.match(a.text, /前台轮询/);
  assert.match(a.note, /系统已自动查结果接着做/);
});

test('停靠着等后台任务（完成会自己醒）：30 分钟内不叫，过了叫一次（命令可能卡住）', () => {
  const parked = { bg: 1, crons: 0, at: T0 };
  assert.equal(waitWakeStep(v({ now: T0 + 20 * MIN, parked }), cfg), undefined);
  const a = waitWakeStep(v({ now: T0 + 31 * MIN, parked }), cfg);
  assert.ok(a);
  assert.match(a.text, /也还没把你叫醒/);
});

test('在跑、有挡着的原因、没在等：不叫', () => {
  assert.equal(waitWakeStep(v({ now: T0 + 60 * MIN, busy: true }), cfg), undefined);
  assert.equal(waitWakeStep(v({ now: T0 + 60 * MIN, hold: '电脑不在线' }), cfg), undefined);
  assert.equal(waitWakeStep(v({ now: T0 + 60 * MIN, waiting: undefined }), cfg), undefined);
});

test('同一串等待：间隔翻倍（5、10、20 分钟），最多 3 次；叫满了 wakeDone', () => {
  let ww: WakeView['waitWake'];
  let now = T0 + 5 * MIN;
  let fin = T0;
  const times: number[] = [];
  for (let i = 0; i < 200 && times.length < 5; i++) {
    now += MIN;
    const a = waitWakeStep(v({ now, finishedAt: fin, waitWake: ww }), cfg);
    if (!a) continue;
    times.push(Math.round((now - (ww?.at ?? fin)) / MIN));
    ww = { key: a.key, n: a.n, at: now };
    fin = now + MIN; // 叫醒后工人查了一下、又声明在等（since 沿用）、结束这一轮
  }
  assert.deepEqual(times, [6, 11, 21], '离上一轮结束 / 上一次叫醒：5、10、20 分钟（按分钟 tick）');
  assert.equal(wakeCount({ waiting, waitWake: ww }), 3);
  assert.equal(wakeDone({ waiting, waitWake: ww }, cfg), true);
});

test('换了一串等待（你 / 负责 AI 发了话，重新声明）：从头算', () => {
  const ww = { key: waiting.since, n: 3, at: T0 };
  const fresh = { reason: '等部署', since: T0 + 50 * MIN };
  assert.equal(wakeCount({ waiting: fresh, waitWake: ww }), 0);
  assert.equal(wakeDone({ waiting: fresh, waitWake: ww }, cfg), false);
  assert.ok(waitWakeStep(v({ now: T0 + 60 * MIN, waiting: fresh, finishedAt: T0 + 52 * MIN, waitWake: ww }), cfg));
});

// ---------- 后台任务没人接 / 停靠太久 ----------

const build = { id: 'b3zmd158w', desc: 'until gh run view 49084356785 …; done', type: 'local_bash', since: T0 };

test('后台任务结束了、工人没接着处理（电脑端报 bgLost ended）：1 分钟后叫醒，写明哪个任务、结果', () => {
  const lost = { why: 'ended' as const, tasks: [{ ...build, status: 'completed' }], at: T0 + 20 * MIN };
  const c = { ...cfg, lostAfterMs: MIN };
  assert.equal(waitWakeStep(v({ now: T0 + 20.5 * MIN, bgLost: lost, waiting: undefined }), c), undefined);
  const a = waitWakeStep(v({ now: T0 + 21 * MIN, bgLost: lost, waiting: undefined }), c);
  assert.equal(a?.kind, 'lost');
  assert.match(a!.text, /until gh run view 49084356785/);
  assert.match(a!.text, /已完成/);
  assert.match(a!.text, /没有接着处理/);
  assert.match(a!.note, /^事项上一轮留在后台的/);
});

test('电脑端重启 / 进程没了（gone）：叫醒时说明后台任务停了，要的话重新启动', () => {
  const lost = { why: 'gone' as const, tasks: [build], at: T0 };
  const a = waitWakeStep(v({ now: T0 + 2 * MIN, bgLost: lost }), { ...cfg, lostAfterMs: MIN });
  assert.match(a!.text, /已经停了/);
  assert.match(a!.text, /重新启动/);
  assert.match(a!.text, /等 GitHub Release 构建/, '同时带上它声明在等的事');
});

test('停靠着等后台任务：有动静（lastAt）就从动静算起；15 分钟没动静叫一次；只有定时唤醒的不叫', () => {
  const c = { ...cfg, parkedAfterMs: 15 * MIN };
  const parked = { bg: 1, crons: 0, at: T0, tasks: [build] };
  assert.equal(waitWakeStep(v({ now: T0 + 16 * MIN, parked, lastAt: T0 + 5 * MIN, waiting: undefined }), c), undefined, '5 分钟时还有输出');
  const a = waitWakeStep(v({ now: T0 + 21 * MIN, parked, lastAt: T0 + 5 * MIN, waiting: undefined }), c);
  assert.equal(a?.kind, 'parked');
  assert.match(a!.text, /没有动静/);
  assert.equal(a!.key, T0, '没声明 waiting：按后台任务开始的时间认这件事');
  assert.equal(waitWakeStep(v({ now: T0 + 5 * 60 * MIN, parked: { bg: 0, crons: 1, at: T0 }, waiting: undefined }), c), undefined);
});

test('看板 / 负责 AI 看到的后台等待说明', () => {
  const fmt = (ts: number) => `@${(ts - T0) / MIN}`;
  assert.match(bgWaitText({ parked: { bg: 1, crons: 0, at: T0 + MIN, tasks: [build] } }, fmt)!, /^在等后台任务：「until gh run view.*@0 开始/);
  assert.match(bgWaitText({ bgLost: { why: 'ended', tasks: [build], at: T0 } }, fmt)!, /后台任务结束了、还没接着处理/);
  assert.equal(bgWaitText({}, fmt), undefined);
  assert.equal(taskList([{ desc: '', type: 'local_agent', since: 0, status: 'failed' }]), '「local_agent」（失败了）');
});

// ---------- 事项上挂着定时（12-23 #517：等 wk2lcoj / wk2mir8，18:07、18:18 还被空叫） ----------

test('事项上有没到点的定时：说在等的不叫；定时响过、看完了，从那时起 5 分钟还没人接才叫', () => {
  const timer = { reason: '定时回头看 wk2lcoj（12-24 09:45）和 wk2mir8（12-24 18:10）', since: T0 };
  assert.ok(waitWakeStep(v({ now: T0 + 6 * MIN, waiting: timer }), cfg), '没挂定时：照旧叫');
  for (const m of [6, 17, 60, 15 * 60]) assert.equal(waitWakeStep(v({ now: T0 + m * MIN, waiting: timer, timer: true, timerAt: T0 + m * MIN }), cfg), undefined, `${m} 分钟`);
  const gone = T0 + 940 * MIN;
  assert.equal(waitWakeStep(v({ now: gone + 4 * MIN, waiting: timer, timerAt: gone }), cfg), undefined, '刚响过：先让 Awen 处理');
  assert.equal(waitWakeStep(v({ now: gone + 5 * MIN, waiting: timer, timerAt: gone }), cfg)?.kind, 'waiting', '响过没人接：兜底叫');
});

test('挂着定时，但后台任务断了 / 停靠太久：照叫', () => {
  const lost = { why: 'gone' as const, tasks: [build], at: T0 };
  assert.equal(waitWakeStep(v({ now: T0 + 2 * MIN, bgLost: lost, timer: true, timerAt: T0 + 2 * MIN }), { ...cfg, lostAfterMs: MIN })?.kind, 'lost');
  assert.equal(waitWakeStep(v({ now: T0 + 31 * MIN, parked: { bg: 1, crons: 0, at: T0 }, timer: true, timerAt: T0 + 31 * MIN }), cfg)?.kind, 'parked');
});

test('timerPending：只认挂在这个事项上的；回头看、一次性 / 重复定时、响了还没看完的都算', () => {
  const none = { wakes: [], due: [] };
  assert.equal(timerPending('t1', none), false);
  assert.equal(timerPending('t1', { ...none, followUps: [] }), false);
  assert.equal(timerPending('t1', { ...none, followUps: [{ id: 'f1' }] }), true);
  assert.equal(timerPending('t1', { ...none, wakes: [{ taskId: 't1' }] }), true);
  assert.equal(timerPending('t1', { ...none, due: [{ taskId: 't1' }] }), true);
  assert.equal(timerPending('t1', { wakes: [{ taskId: 't2' }, {}], due: [{}] }), false, '别的事项 / 没挂事项的定时不算');
  assert.equal(timerPending(undefined, { wakes: [{}], due: [{}] }), false);
});
