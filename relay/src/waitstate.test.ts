// 工人同一轮里声明“在等”、等到了接着干活：旧的等待声明要作废（waitstate.ts resumedAfterWait）。
// npx tsx --test src/waitstate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { waitOnEvent, resumedAfterWait, type WaitMeta } from './waitstate';
import { deriveTaskState, TASK_STATE } from './taskstate';
import { STALL, stallStep } from './stall';

const at = (hms: string) => new Date(`2026-12-10T${hms}+08:00`).getTime();
type Ev = { kind: string; ts: number; status?: string; waitingFor?: string; name?: string; text?: string };
const tool = (hms: string, name = 'PowerShell'): Ev => ({ kind: 'tool', ts: at(hms), name });

/** 按时间把事件喂给 waitOnEvent（和 server.ts 一样：turn 取这一轮到目前为止的事件），返回每条事件之后的 waiting */
function feed(evs: Ev[], busy = true) {
  const m: WaitMeta = {};
  const seen: Ev[] = [];
  const after: (WaitMeta['waiting'] | undefined)[] = [];
  for (const ev of evs) {
    seen.push(ev);
    const wn = waitOnEvent(m, ev, busy, () => seen);
    if (wn) {
      m.waiting = wn.waiting;
      m.waitCarry = wn.waitCarry;
    }
    after.push(m.waiting);
  }
  return { m, after };
}

// 2026-12-10 事项「归尘持续加怪物」工人「归尘新怪物（逐只做扎实）」的真实时间线（Claude Code 会话记录，Asia/Taipei，同一轮）：
// 23:02:20 report_status waiting「等 Unity 首次导入完成」→ 每次 PowerShell 循环 sleep 8～9 分钟轮询，23:19 说一句“还在等”
// → 23:24:49 Unity 起来了，接着编译、写 Buff 表、改组装脚本、跑测试……没再声明，看板 23:33 还显示“在等条件”
const POLL: Ev[] = [
  { kind: 'report', status: 'waiting', waitingFor: '等 Unity 首次导入完成（上一次因内存不足崩溃，已重启续导）', ts: at('23:02:20') },
  tool('23:02:20', 'mcp__errand__report_status'),
  tool('23:02:23'),
  tool('23:10:32'),
  { kind: 'text', text: '还在等 Unity 首次导入（第 7 轮导入中），导完就组装燎薪役并实测。', ts: at('23:19:37') },
  tool('23:19:39'),
];
const RESUMED: Ev[] = [
  { kind: 'text', text: 'Unity is up. Compile and check errors:', ts: at('23:24:49') },
  tool('23:24:49'),
  tool('23:25:00'),
  tool('23:25:09'),
  tool('23:25:17', 'Write'),
  tool('23:25:19'),
  tool('23:25:27', 'Write'),
  tool('23:26:27', 'Edit'),
];

const task: TaskInfo = { id: 'T', title: '归尘持续加怪物', status: 'in_progress', sessionIds: ['W'], createdAt: 1, updatedAt: 1, createdBy: 'user', leadId: 'L' };
const board = (now: number, waiting: WaitMeta['waiting'], lastAt: number) =>
  deriveTaskState(
    { now, task, workers: [{ id: 'W', title: '归尘新怪物（逐只做扎实）', running: true, lastAt, online: true, ...(waiting ? { waiting } : {}) }], leadQueued: false, leadOnline: true, lastRoundAt: at('23:00:00') },
    TASK_STATE,
  )!;

test('复现 12-10：轮询等 Unity 时看板是“在等条件”；等到了接着干活，旧的等待声明作废，看板回到“在干活”', () => {
  const polling = feed(POLL);
  assert.equal(polling.m.waiting?.reason, '等 Unity 首次导入完成（上一次因内存不足崩溃，已重启续导）');
  const b1 = board(at('23:20:00'), polling.m.waiting, at('23:19:39'));
  assert.equal(b1.kind, 'waiting');
  assert.equal(b1.on, 'worker');

  const all = feed([...POLL, ...RESUMED]);
  assert.equal(all.m.waiting, undefined, '接着干活后不该还挂着旧的等待声明');
  assert.equal(all.m.waitCarry, undefined);
  // 23:25:17 第一次写文件时就作废了（之前只有 4 次快速的命令，还不够 6 次）
  const idx = POLL.length + RESUMED.findIndex((e) => e.name === 'Write');
  assert.ok(all.after[idx - 1], '写文件之前还算在等');
  assert.equal(all.after[idx], undefined);
  const b2 = board(at('23:33:00'), all.m.waiting, at('23:26:27'));
  assert.equal(b2.kind, 'working');
  assert.match(b2.text, /在干活/);
});

test('只跑命令不改文件、但一连串快速的工具调用（编译、跑测试）：也算又干起活来了', () => {
  const evs: Ev[] = [...POLL, tool('23:24:49'), tool('23:25:00'), tool('23:25:09'), tool('23:25:15'), tool('23:25:30'), tool('23:25:41')];
  assert.equal(resumedAfterWait(evs), true);
  assert.equal(resumedAfterWait(evs.slice(0, -1)), false, '5 次还不够');
});

test('还在等的不能误清：长命令轮询、每两分钟查一次、查后台任务输出、说“还在等”', () => {
  // 每 2 分钟一次快命令轮询，持续一小时
  const slow: Ev[] = [{ kind: 'report', status: 'waiting', waitingFor: '等 CI', ts: at('10:00:00') }];
  for (let t = at('10:01:00'); t < at('11:00:00'); t += 2 * 60_000) slow.push({ kind: 'tool', ts: t, name: 'PowerShell' }, { kind: 'text', ts: t + 1000, text: '还没好' });
  const r1 = feed(slow);
  assert.equal(r1.m.waiting?.reason, '等 CI');
  assert.equal(r1.m.waiting?.since, at('10:00:00'));
  // 声明在等后台任务，之后连着查后台输出（BashOutput / TaskOutput）、再声明一次
  const bg: Ev[] = [{ kind: 'report', status: 'waiting', waitingFor: '等后台构建', ts: at('10:00:00') }];
  for (let i = 0; i < 20; i++) bg.push({ kind: 'tool', ts: at('10:00:05') + i * 3000, name: i % 2 ? 'TaskOutput' : 'BashOutput' });
  bg.push(tool('10:01:10', 'mcp__errand__report_status'), { kind: 'report', status: 'waiting', waitingFor: '等后台构建', ts: at('10:01:10') });
  const r2 = feed(bg);
  assert.equal(r2.m.waiting?.since, at('10:00:00'));
  // 本轮仍显示运行中、声明之后什么都还没做
  assert.equal(resumedAfterWait([{ kind: 'report', status: 'waiting', ts: 1 }]), false);
});

test('声明之前的改文件、快速命令不算；作废后再声明在等，从新声明的时间算起', () => {
  const before: Ev[] = [tool('22:50:00', 'Edit'), tool('22:50:01'), tool('22:50:02'), tool('22:50:03'), tool('22:50:04'), tool('22:50:05'), tool('22:50:06'), ...POLL];
  assert.equal(feed(before).m.waiting?.since, at('23:02:20'));
  const again = feed([...POLL, ...RESUMED, { kind: 'report', status: 'waiting', waitingFor: '等斗兽场 PlayMode 跑完', ts: at('23:40:00') }]);
  assert.deepEqual(again.m.waiting, { reason: '等斗兽场 PlayMode 跑完', since: at('23:40:00') });
});

test('没在跑（一轮已结束）、或这一轮里没有声明过在等（声明来自上一轮结束时）：工具调用不清 waiting', () => {
  const m: WaitMeta = { waiting: { reason: 'CI', since: 1 } };
  assert.equal(waitOnEvent(m, { kind: 'tool', ts: 2, name: 'Edit' }, false, () => [{ kind: 'report', status: 'waiting', ts: 1 }, { kind: 'tool', ts: 2, name: 'Edit' }]), undefined);
  assert.equal(waitOnEvent(m, { kind: 'tool', ts: 2, name: 'Edit' }, true, () => [{ kind: 'tool', ts: 2, name: 'Edit' }]), undefined);
  // 不传 turn（老的调用方式）：照旧不变
  assert.equal(waitOnEvent(m, { kind: 'tool', ts: 2, name: 'Edit' }, true), undefined);
});

test('作废后催办也不再按“等外部超时”催：工人在干活', () => {
  const all = feed([...POLL, ...RESUMED]);
  const now = at('00:10:00') + 86_400_000; // 声明之后 68 分钟，超过等外部 60 分钟的阈值
  const lastAt = now - 60_000;
  const r = stallStep(
    { now, task, workers: [{ id: 'W', title: 'x', running: true, lastAt, seq: 99, ...(all.m.waiting ? { waiting: all.m.waiting } : {}) }], leadRunning: false, leadQueued: false, lastRoundAt: at('23:00:00'), leadEverRan: true, userSeq: 1 },
    undefined,
    STALL,
  );
  assert.equal(r.act, undefined);
});
