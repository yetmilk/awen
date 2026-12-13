// 交结果时还有没到点的定时唤醒（ScheduleWakeup / CronCreate）：停靠等它，不关输入；重启等待有上限：npx tsx --test src/turnend-wakeup.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from './runner';
import { PARKED_IDLE_END_MS, PARKED_RESTART_WAIT_MS, TurnTracker, parkWhat } from './turnend';

const A = { type: 'assistant', parent_tool_use_id: null };
const R = { type: 'result' };
const bg = (n: number) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: n }, () => ({})) });
const cron = { id: 'c1', schedule: '29 12 * * *', recurring: false, prompt: 'WOKE' };

test('复现 d52c563c：定了唤醒、没有后台任务就交结果 → 停靠（不关输入），状态离开运行中', () => {
  const t = new TurnTracker();
  t.onMessage(A);
  t.onStop({ session_crons: [cron] });
  assert.equal(t.onMessage(R), 'park', '只数后台任务时这里会是 end：关输入，唤醒丢掉 / 工具被取消');
  assert.equal(t.parked, true);
  assert.equal(parkWhat(t), ' 1 个定时唤醒没到点');
  // 排队消息送进同一个进程
  assert.equal(t.inject(), true);
  t.onMessage(A);
  t.onStop({ session_crons: [cron] });
  assert.equal(t.onMessage(R), 'park', '唤醒还没到点：再次停靠');
});

test('唤醒到点 → Claude Code 自己开一轮：状态回到运行中；这轮不再定唤醒就正常结束', () => {
  const t = new TurnTracker();
  t.onStop({ session_crons: [cron] });
  t.onMessage(R);
  assert.equal(t.onMessage({ type: 'system', subtype: 'init' }), undefined);
  assert.equal(t.onMessage(A), 'resume');
  t.onStop({ session_crons: [] });
  assert.equal(t.onMessage(R), 'end');
});

test('停靠中后台任务结束但唤醒还没到点：不算 drained，不关输入', () => {
  const t = new TurnTracker();
  t.onMessage(bg(1));
  t.onStop({ session_crons: [cron] });
  assert.equal(t.onMessage(R), 'park');
  assert.equal(t.onMessage(bg(0)), undefined, '还有唤醒：继续等它');
  assert.equal(t.parked, true);
  assert.ok(PARKED_IDLE_END_MS > 0);
});

test('反复定唤醒：重启等待从第一次定唤醒开始算，不重新计时，超过上限就不再等', () => {
  let now = 1_000_000;
  const t = new TurnTracker(() => now);
  t.onStop({ session_crons: [cron] });
  t.onMessage(R);
  assert.equal(t.holdsRestart(), true);
  for (let i = 0; i < 4; i++) {
    now += 10 * 60_000; // 每 10 分钟醒一次、又定下一次
    t.onMessage(A);
    t.onStop({ session_crons: [cron] });
    t.onMessage(R);
  }
  assert.equal(t.parked, true, '进程照样留着，唤醒照样能来');
  assert.equal(t.holdsRestart(), false, '40 分钟 > 上限：重启不再等');
  assert.equal(t.restartWaitExpired(), true);
});

test('Runner：停靠等唤醒的会话 relay 看是空闲；重启要等，超过上限后提示一次不再等', () => {
  let now = 5_000_000;
  const runner = new Runner({ projects: [] } as any, {} as any, () => {});
  const r = runner as any;
  const tracker = new TurnTracker(() => now);
  tracker.onStop({ session_crons: [cron] });
  tracker.onMessage(R);
  const notices: string[] = [];
  r.running.set('s1', new AbortController());
  r.live.set('s1', { tracker, model: undefined, inject: () => true, replace: () => {}, notice: (x: string) => notices.push(x) });
  assert.deepEqual(runner.runningIds(), []);
  assert.equal(runner.busyForRestart(), true);
  now += PARKED_RESTART_WAIT_MS + 1;
  assert.equal(runner.busyForRestart(), false);
  assert.equal(runner.busyForRestart(), false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /定时唤醒/);
});
