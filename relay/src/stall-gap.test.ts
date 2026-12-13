// 卡住催办：两次催的间隔、同一卡点递增、工人在干活时不催。按线上两个事项的真实时间线每分钟回放 stallStep。
// npx tsx --test src/stall-gap.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo, TaskStall } from '../../shared/protocol';
import { STALL, detectStall, stallCleared, stallStep, type StallView, type StallWorker } from './stall';

const MIN = 60_000;
const cfg = { ...STALL }; // 线上默认值：基础间隔 15 分钟、求助 3 小时、工人 10 分钟没输出算卡住、负责 AI 5 分钟
const at = (day: string, hm: string) => new Date(`2026-12-${day}T${hm}:02+08:00`).getTime();
const hm = (t: number) => new Date(t + 8 * 3600_000).toISOString().slice(11, 16);

const baseTask = (extra: Partial<TaskInfo> = {}): TaskInfo => ({ id: 'T', title: '事项', status: 'in_progress', sessionIds: ['W'], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L', ...extra });

type Acts = { at: string; type: string; n: number; key: string }[];

/** 每分钟跑一次 stallStep；frame(now) 给出那一刻事项的样子，nudge 后负责 AI 跑 15 秒一轮（onNudge 可改状态） */
function run(from: number, to: number, frame: (now: number, lastRoundAt: number) => Omit<StallView, 'now' | 'lastRoundAt'>, onNudge?: (now: number) => void) {
  let prev: TaskStall | undefined;
  let lastRoundAt = from - 10 * MIN;
  const acts: Acts = [];
  const nudges: number[] = [];
  for (let now = from; now <= to; now += MIN) {
    const r = stallStep({ now, lastRoundAt, ...frame(now, lastRoundAt) }, prev, cfg);
    prev = r.next;
    if (!r.act) continue;
    acts.push({ at: hm(now), type: r.act.type, n: r.act.n, key: r.act.stall.key });
    if (r.act.type === 'nudge') {
      nudges.push(now);
      lastRoundAt = now + 15_000;
      onNudge?.(now);
    } else prev = stallCleared(prev, now, cfg); // server.ts：通知过了就清记录（留着上次催的时间）
  }
  return { acts, nudges };
}

const minGap = (ts: number[]) => Math.min(Infinity, ...ts.slice(1).map((t, i) => t - ts[i]));

// 12-08 事项 2ae40778：工人报错停了，负责 AI 没接着做 → 22:04 催第 1 次、22:19 第 2 次；
// 被催后负责 AI 问了你（在等你回答 → 记录被清），你 22:23 回答，它跑了几轮又停住 → 修前 22:31 又催“第 1 次”（只隔 12 分钟）
test('a) 2ae40778：你回答后负责 AI 又停住，离上一次催仍至少 15 分钟', () => {
  let awaiting: { since: number } | undefined;
  let userSeq = 5;
  let lastRound = 0;
  const asked = at('08', '22:19') + 60_000; // 第 2 次催后那一轮问了你
  const answered = at('08', '22:23');
  const { acts, nudges } = run(
    at('08', '21:58'),
    at('08', '23:10'),
    (now, lr) => {
      if (now >= asked && now < answered) awaiting = { since: asked };
      else awaiting = undefined;
      if (now >= answered) userSeq = 9;
      // 你回答后负责 AI 跑了几轮（user / relay），最后一轮 22:25:25
      lastRound = now >= answered ? Math.max(lr, Math.min(now, at('08', '22:25') + 23_000)) : lr;
      return {
        task: baseTask(awaiting ? { awaiting: { text: '要不要先清理磁盘？', since: awaiting.since, id: 'q1' } } : {}),
        workers: [{ id: 'W', title: '清理 MacBook Pro 磁盘', running: false, lastAt: at('08', '21:59'), seq: 30, asking: true }],
        leadRunning: false,
        leadQueued: false,
        leadEverRan: true,
        userSeq,
        lastRoundAt: lastRound,
      } as Omit<StallView, 'now' | 'lastRoundAt'>;
    },
  );
  assert.deepEqual(acts.slice(0, 2).map((a) => `${a.at} ${a.n}`), ['22:04 1', '22:19 2']);
  // 你回答了算进展：重新从第 1 次计，但要等到 22:34（上次催 22:19 + 15 分钟），不是 22:31
  assert.equal(`${acts[2].at} ${acts[2].n}`, '22:34 1');
  assert.ok(minGap(nudges) >= 15 * MIN, `两次催间隔 ${minGap(nudges) / MIN} 分钟`);
});

test('a) 清记录时留着上次催的时间，满 15 分钟才删', () => {
  const prev: TaskStall = { key: 'idle', sig: 's', count: 2, since: 0, nextAt: 99 * MIN, lastNudgeAt: 10 * MIN };
  const c = stallCleared(prev, 12 * MIN, cfg)!;
  assert.equal(c.key, '');
  assert.equal(c.lastNudgeAt, 10 * MIN);
  assert.equal(stallCleared(prev, 25 * MIN, cfg), undefined);
  assert.equal(stallCleared(undefined, 12 * MIN, cfg), undefined);
  // 你那边有球：返回的是占位记录，不是 undefined
  const v: StallView = { now: 12 * MIN, task: baseTask({ awaiting: { text: '?', since: 11 * MIN, id: 'q' } }), workers: [], leadRunning: false, leadQueued: false, lastRoundAt: 0, leadEverRan: true, userSeq: 1 };
  assert.equal(stallStep(v, prev, cfg).next?.lastNudgeAt, 10 * MIN);
  // 没卡住时占位记录过期就删
  const idle: StallView = { ...v, now: 26 * MIN, task: baseTask(), lastRoundAt: 25 * MIN };
  assert.equal(stallStep(idle, c, cfg).next, undefined);
});

test('a) 通知你之后你回答，负责 AI 又停住：也不在 15 分钟内再催', () => {
  const base: StallView = { now: 0, task: baseTask(), workers: [{ id: 'W', title: 'w', running: false, lastAt: 0, seq: 1 }], leadRunning: false, leadQueued: false, lastRoundAt: 0, leadEverRan: true, userSeq: 1 };
  // 已经催满 3 次，最后一次在 100 分钟
  let prev: TaskStall | undefined = { key: 'idle', sig: 'W:1|u1', count: 3, since: 0, nextAt: 101 * MIN, lastNudgeAt: 100 * MIN };
  const r = stallStep({ ...base, now: 101 * MIN, lastRoundAt: 90 * MIN }, prev, cfg);
  assert.equal(r.act?.type, 'notify');
  prev = stallCleared(r.next, 101 * MIN, cfg);
  assert.equal(prev?.lastNudgeAt, 101 * MIN); // 通知也算一次催
  // 你 102 分钟回答，负责 AI 跑完一轮 103 分钟 → 108 分钟又停住了：等到 116 分钟（通知后 15 分钟）才催
  for (let m = 108; m < 116; m++) assert.equal(stallStep({ ...base, now: m * MIN, lastRoundAt: 103 * MIN, userSeq: 2 }, prev, cfg).act, undefined, `${m} 分钟不该催`);
  const r2 = stallStep({ ...base, now: 116 * MIN, lastRoundAt: 103 * MIN, userSeq: 2 }, prev, cfg);
  assert.equal(r2.act?.type, 'nudge');
  assert.equal(r2.act?.n, 1);
});

// 12-10 事项 e55e4c51：求助别的事项 3 小时没结果。修前卡点指纹含所有工人的事件数，工人一有输出就重新计数，
// 07:24、07:39、07:54、08:09、08:24 每次都是“第 1 次”；07:24 起负责 AI 派的录屏工人一直在跑、每分钟都有输出，07:39 也在干活
const helpTask = baseTask({ sessionIds: ['W', 'R'], helpWait: { inboxId: 'H1', text: '正式求助：Awen 电脑端问题', since: at('10', '03:10') } as TaskInfo['helpWait'] });

test('b) e55e4c51：求助卡点不因工人有输出就重新计数，按 1→2→3 递增再通知你', () => {
  let seq = 0;
  const { acts, nudges } = run(at('10', '07:24'), at('10', '09:15'), (now) => {
    seq++; // 别的工人（已停的那个）偶尔有事件：负责 AI 被催后 tell 它、或用户停止它
    return {
      task: helpTask,
      workers: [{ id: 'W', title: '关卡新内容逐项录屏', running: false, lastAt: now - 20 * MIN, seq, stopped: true }],
      leadRunning: false,
      leadQueued: false,
      leadEverRan: true,
      userSeq: 5,
    };
  });
  assert.deepEqual(
    acts.map((a) => `${a.at} ${a.type} ${a.n}`),
    ['07:24 nudge 1', '07:39 nudge 2', '08:09 nudge 3', '09:09 notify 3'],
  );
  assert.ok(acts.every((a) => a.key === 'help:H1'));
  assert.ok(minGap(nudges) >= 15 * MIN);
});

test('b) 求助卡点：你说了话才算进展（重新计数也守 15 分钟）', () => {
  const v = (now: number, userSeq: number, seq: number): StallView => ({
    now,
    task: helpTask,
    workers: [{ id: 'W', title: 'w', running: false, lastAt: now - 30 * MIN, seq }],
    leadRunning: false,
    leadQueued: false,
    lastRoundAt: now - 30 * MIN,
    leadEverRan: true,
    userSeq,
  });
  const s1 = detectStall(v(at('10', '07:24'), 5, 1), cfg)!;
  const s2 = detectStall(v(at('10', '07:30'), 5, 99), cfg)!;
  assert.equal(s1.sig, s2.sig, '工人的事件数变了不算进展');
  assert.notEqual(detectStall(v(at('10', '07:30'), 6, 99), cfg)!.sig, s1.sig, '你说了话算进展');
});

test('3) 工人正在干活（在跑、最近有输出）时不按求助 / 等外部 / 执行催；停下来 10 分钟没输出才算', () => {
  const t0 = at('10', '07:24');
  // 录屏工人 07:24 起一直在跑、每分钟都有输出，08:30 停下来报结果
  const doneAt = at('10', '08:30');
  const { acts } = run(t0, at('10', '09:10'), (now) => ({
    task: helpTask,
    workers: [{ id: 'R', title: '关卡新内容录屏', running: now < doneAt, lastAt: Math.min(now, doneAt) - 20_000, seq: Math.floor(Math.min(now, doneAt) / MIN) }],
    leadRunning: false,
    leadQueued: false,
    leadEverRan: true,
    userSeq: 5,
  }));
  // 工人干活期间（07:24～08:30）一次都不催；工人停了才催求助的卡点
  assert.ok(acts.length >= 1);
  assert.ok(acts.every((a) => a.at >= '08:30'), JSON.stringify(acts));
  assert.equal(acts[0].key, 'help:H1');

  // 等外部（工人声明在等）和系统执行：别的工人在干活时也不催
  const busy: StallWorker = { id: 'R', title: 'r', running: true, lastAt: t0 - MIN, seq: 3 };
  const waiter: StallWorker = { id: 'W', title: 'w', running: false, lastAt: t0 - 2 * MIN, seq: 9, waiting: { reason: '等 CI', since: t0 - 90 * MIN } };
  const base: StallView = { now: t0, task: baseTask({ sessionIds: ['W', 'R'] }), workers: [waiter, busy], leadRunning: false, leadQueued: false, lastRoundAt: t0 - 30 * MIN, leadEverRan: true, userSeq: 5 };
  assert.equal(detectStall(base, cfg), undefined);
  assert.equal(detectStall({ ...base, workers: [waiter] }, cfg)?.key, 'wait:W');
  const exec = { label: '合并', since: t0 - 30 * MIN };
  assert.equal(detectStall({ ...base, workers: [busy], exec }, cfg), undefined);
  assert.equal(detectStall({ ...base, workers: [], exec }, cfg)?.key, 'exec:合并');
  // 在跑但已经 10 分钟没输出：不算在干活，照常按卡住处理（求助超时优先报）
  const stale: StallWorker = { ...busy, lastAt: t0 - 11 * MIN };
  assert.equal(detectStall({ ...base, task: helpTask, workers: [stale] }, cfg)?.key, 'help:H1');
});
