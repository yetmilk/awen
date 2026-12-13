// 电脑端更新 / 重启等空闲时，停靠中还有后台任务的会话算忙（有上限），但不影响 relay 状态和排队：npx tsx --test src/turnend-restart.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from './runner';
import { PARKED_RESTART_WAIT_MS, TurnTracker } from './turnend';

function parkedLive(now: () => number, bgCount: number) {
  const tracker = new TurnTracker(now);
  tracker.onMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: bgCount }, () => ({})) });
  tracker.onMessage({ type: 'result' });
  const notices: string[] = [];
  return { notices, live: { tracker, model: undefined, inject: () => true, replace: () => {}, notice: (t: string) => notices.push(t) } };
}

test('停靠中有后台任务：重启要等，但 relay 看到的是空闲（排队消息照常送进来）；超过上限不再等，并在会话里提示一次', () => {
  let now = 5_000_000;
  const runner = new Runner({ projects: [] } as any, {} as any, () => {});
  const r = runner as any;
  const { live, notices } = parkedLive(() => now, 1);
  r.running.set('s1', new AbortController());
  r.live.set('s1', live);

  assert.deepEqual(runner.runningIds(), [], 'relay 状态 / 排队按 runningIds：停靠不算在跑');
  assert.equal(runner.isRunning('s1'), true, '进程还活着：送消息走注入');
  assert.equal(runner.busyForRestart(), true, '后台构建在跑：重启等它');

  now += PARKED_RESTART_WAIT_MS + 1000;
  assert.equal(runner.busyForRestart(), false, '超过上限：不再等');
  assert.equal(runner.busyForRestart(), false);
  assert.equal(notices.length, 1, '只提示一次');
  assert.match(notices[0], /30 分钟/);
});

test('正在干活的会话照样算忙；停靠但后台任务都结束了不算忙', () => {
  const runner = new Runner({ projects: [] } as any, {} as any, () => {});
  const r = runner as any;
  r.running.set('busy', new AbortController());
  assert.equal(runner.busyForRestart(), true);
  r.running.delete('busy');
  const { live } = parkedLive(Date.now, 0);
  // 没有后台任务时 result 直接结束；模拟“停靠后后台任务都结束、正在等新一轮”
  const t = new TurnTracker();
  t.onMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [{}] });
  t.onMessage({ type: 'result' });
  t.onMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  r.running.set('s2', new AbortController());
  r.live.set('s2', { ...live, tracker: t });
  assert.equal(runner.busyForRestart(), false);
  assert.equal(runner.busyForRestart(), false);
});
