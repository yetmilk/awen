// 卡住催办：按真实时间线回放（工人事件 → waitstate.ts 算 waiting → 每分钟 stallStep）。
// npx tsx --test src/stall-replay.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo, TaskStall } from '../../shared/protocol';
import { STALL, stallStep, type StallView } from './stall';
import { waitOnEvent, type WaitMeta } from './waitstate';

const MIN = 60_000;
const cfg = { ...STALL }; // 线上默认值：等外部 60 分钟、催办基础间隔 15 分钟、最多 3 次
const at = (hms: string) => new Date(`2026-12-08T${hms}+08:00`).getTime();

const task: TaskInfo = { id: 'T', title: '再做一个新怪物', status: 'in_progress', sessionIds: ['W'], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L' };

type Ev = { kind: string; ts: number; status?: string; waitingFor?: string };

/** 回放：工人事件按时间喂给 waitOnEvent，每分钟（:51 秒，和线上一样）跑一次 stallStep；负责 AI 被催后跑 15 秒一轮 */
function replay(evs: Ev[], from: number, to: number, busyUntil = Infinity) {
  const meta: WaitMeta & { lastAt: number; seq: number } = { lastAt: evs[0].ts, seq: 0 };
  let prev: TaskStall | undefined;
  let lastRoundAt = from - 4 * MIN;
  let i = 0;
  const acts: { at: string; type: string; n: number; key: string }[] = [];
  for (let now = from; now <= to; now += MIN) {
    for (; i < evs.length && evs[i].ts <= now; i++) {
      const ev = evs[i];
      const wn = waitOnEvent(meta, ev, ev.ts < busyUntil);
      if (wn) {
        meta.waiting = wn.waiting;
        meta.waitCarry = wn.waitCarry;
      }
      meta.lastAt = ev.ts;
      meta.seq++;
    }
    const v: StallView = {
      now,
      task,
      workers: [{ id: 'W', title: '新怪物方案(锁愿吏之后)', running: now < busyUntil, lastAt: meta.lastAt, seq: meta.seq, ...(meta.waiting ? { waiting: meta.waiting } : {}) }],
      leadRunning: false,
      leadQueued: false,
      lastRoundAt,
      leadEverRan: true,
      userSeq: 5,
    };
    const r = stallStep(v, prev, cfg);
    prev = r.next;
    if (r.act) {
      acts.push({ at: new Date(now + 8 * 3600_000).toISOString().slice(11, 16), type: r.act.type, n: r.act.n, key: r.act.stall.key });
      if (r.act.type === 'nudge') lastRoundAt = now + 15_000;
      else break; // 通知过了：server.ts 把它挂成等你回答的问题（userHasBall），之后不再催
    }
  }
  return acts;
}

// 2026-12-08 事项「再做一个新怪物（锁愿吏之后）」工人 31691ad6 的真实时间线（线上事件日志，Asia/Taipei）：
// 09:45:17 开始干活 → 09:48:42 report_status waiting「等后台代码调研跑完」→ 09:48:43 这一轮结束（后台子任务还在，没有“停下”状态）
// → 09:51:20 后台子任务回来，Claude Code 自己开了新一轮（init）→ 一直写代码、跑测试，下面是每分钟最后一条输出的时间 → 11:31:54 report done
const ACTIVE = ['09:51:27','09:52:43','09:53:55','09:54:19','09:55:04','09:56:35','09:57:59','09:58:43','09:59:58','10:00:59','10:01:58','10:02:48','10:03:51','10:05:27','10:06:52','10:07:57','10:08:00','10:09:51','10:10:57','10:11:50','10:12:52','10:15:31','10:17:56','10:18:01','10:19:55','10:20:41','10:21:09','10:23:59','10:26:52','10:28:53','10:30:58','10:32:54','10:33:56','10:34:24','10:36:59','10:37:02','10:38:50','10:40:48','10:41:36','10:42:59','10:43:35','10:44:54','10:45:10','10:46:58','10:48:49','10:50:29','10:51:58','10:56:19','11:02:21','11:10:32','11:19:58','11:20:32','11:30:27','11:31:37'];
const INCIDENT: Ev[] = [
  { kind: 'init', ts: at('09:45:22') },
  { kind: 'report', status: 'waiting', waitingFor: '等后台代码调研（AI 出招流程、同伴查询、对他人挂 Buff）跑完', ts: at('09:48:42') },
  { kind: 'result', ts: at('09:48:43') },
  { kind: 'init', ts: at('09:51:20') },
  ...ACTIVE.map((t) => ({ kind: 'tool', ts: at(t) })),
  { kind: 'report', status: 'done', ts: at('11:31:54') },
];

test('复现 12-08 事故：工人一直在干活，不该被判“等外部超时”催办（修前 10:48 起连催 9 次、每次都是第 1 次）', () => {
  const acts = replay(INCIDENT, at('09:45:51'), at('11:31:51'));
  assert.deepEqual(acts, []);
});

test('工人活跃（一直有输出、没声明在等）：几个小时都不催', () => {
  const evs: Ev[] = [{ kind: 'init', ts: at('09:00:00') }];
  for (let t = at('09:00:30'); t < at('13:00:00'); t += 3 * MIN) evs.push({ kind: 'tool', ts: t });
  assert.deepEqual(replay(evs, at('09:00:51'), at('13:00:51')), []);
});

test('真卡在等外部（轮询：每 20 分钟醒来再声明一次 waiting）：次数 1→2→3 递增、间隔 15/30/60 分钟，再过一个间隔通知你', () => {
  const evs: Ev[] = [{ kind: 'init', ts: at('09:00:00') }, { kind: 'report', status: 'waiting', waitingFor: '等 CI 跑完', ts: at('09:00:10') }, { kind: 'result', ts: at('09:00:11') }];
  for (let t = at('09:20:00'); t < at('13:30:00'); t += 20 * MIN) {
    evs.push({ kind: 'init', ts: t }, { kind: 'tool', ts: t + 5_000 }, { kind: 'report', status: 'waiting', waitingFor: '等 CI 跑完', ts: t + 10_000 }, { kind: 'result', ts: t + 11_000 });
  }
  evs.sort((a, b) => a.ts - b.ts);
  const acts = replay(evs, at('09:00:51'), at('13:30:51'));
  assert.deepEqual(
    acts.map((a) => `${a.at} ${a.type}${a.n}`),
    ['10:00 nudge1', '10:15 nudge2', '10:45 nudge3', '11:45 notify3'],
  );
  assert.ok(acts.every((a) => a.key === 'wait:W'));
});

test('waitOnEvent：工人自己开新一轮时旧声明作废、记下开始时间；再声明接着算；没在跑时的声明不管', () => {
  const m: WaitMeta = {};
  const w1 = waitOnEvent(m, { kind: 'report', status: 'waiting', waitingFor: 'CI', ts: 100 }, true)!;
  assert.deepEqual(w1, { waiting: { reason: 'CI', since: 100 }, waitCarry: undefined });
  Object.assign(m, w1);
  // 同一轮里又声明一次（轮询中）：since 不变
  assert.equal(waitOnEvent(m, { kind: 'report', status: 'waiting', waitingFor: 'CI 还没好', ts: 200 }, true)!.waiting!.since, 100);
  // 工具调用、文字：不变
  assert.equal(waitOnEvent(m, { kind: 'tool', ts: 300 }, true), undefined);
  // 自己开了新一轮
  const w2 = waitOnEvent(m, { kind: 'init', ts: 400 }, true)!;
  assert.deepEqual(w2, { waiting: undefined, waitCarry: 100 });
  Object.assign(m, w2);
  // 再声明：从最早那次算起
  assert.equal(waitOnEvent(m, { kind: 'report', status: 'waiting', waitingFor: 'CI', ts: 500 }, true)!.waiting!.since, 100);
  // 没有 waiting 时的 init：不变
  assert.equal(waitOnEvent({}, { kind: 'init', ts: 600 }, true), undefined);
  // 不在跑（一轮已经结束）的声明交给一轮结束的逻辑，这里不管
  assert.equal(waitOnEvent({}, { kind: 'report', status: 'waiting', ts: 700 }, false), undefined);
});

test('同一卡点有进展又卡住：重新计数，但两次催至少隔 15 分钟（修前工人一有输出就立刻再催“第 1 次”）', () => {
  // 工人声明在等，期间不断有输出（同一轮里轮询），而且 since 很早
  const evs: Ev[] = [{ kind: 'init', ts: at('09:00:00') }, { kind: 'report', status: 'waiting', waitingFor: '等部署', ts: at('09:00:10') }];
  for (let t = at('09:01:00'); t < at('11:00:00'); t += 2 * MIN) evs.push({ kind: 'tool', ts: t });
  const acts = replay(evs, at('09:00:51'), at('11:00:51'));
  // 轮询输出不算进展：照常 1、2、3 次递增，间隔 ≥15 分钟
  assert.deepEqual(acts.map((a) => `${a.at} ${a.type}${a.n}`), ['10:00 nudge1', '10:15 nudge2', '10:45 nudge3']);
});
