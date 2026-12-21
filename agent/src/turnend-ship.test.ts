// 停靠中只剩后台任务的工人：一键提交 / 合并不拦，hello 里报停靠：npx tsx --test src/turnend-ship.test.ts（在 agent 目录下）
// 复现 2026-12-13 15:15：工人交了结果、后台挂着 gh auth login（停靠），一键 ship 连续 3 次被“工人正在运行”退回
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Runner } from './runner';
import { TurnTracker } from './turnend';

test('停靠：isWorking 为假（ship 不拦）、parkedIds 列出；在干活的照样拦', () => {
  const runner = new Runner({ projects: [] } as any, {} as any, () => {});
  const r = runner as any;
  const tracker = new TurnTracker();
  tracker.onMessage({ type: 'assistant', parent_tool_use_id: null });
  tracker.onMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [{}] });
  assert.equal(tracker.onMessage({ type: 'result' }), 'park');
  r.running.set('parked', new AbortController());
  r.live.set('parked', { tracker, notice: () => {} });
  r.running.set('busy', new AbortController());

  assert.equal(runner.isRunning('parked'), true, '进程还活着');
  assert.equal(runner.isWorking('parked'), false, '只剩后台任务：不算在干活');
  assert.equal(runner.isWorking('busy'), true);
  assert.equal(runner.isWorking('none'), false);
  assert.deepEqual(runner.parkedIds(), ['parked']);

  // 后台任务完成、自己开了新一轮：又算在干活
  tracker.onMessage({ type: 'assistant', parent_tool_use_id: null });
  assert.equal(runner.isWorking('parked'), true);
  assert.deepEqual(runner.parkedIds(), []);
});
