// 交了结果但有后台任务：进程停靠、新消息送进去、后台任务结束后自动接着做：npx tsx --test src/turnend.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InputChannel, TurnTracker } from './turnend';

const bg = (n: number, ambient = 0) => ({
  type: 'system',
  subtype: 'background_tasks_changed',
  tasks: [...Array.from({ length: n }, () => ({})), ...Array.from({ length: ambient }, () => ({ ambient: true }))],
});
const A = { type: 'assistant', parent_tool_use_id: null };
const U = { type: 'user', parent_tool_use_id: null };
const R = { type: 'result' };

test('没有后台任务：交了结果就结束（和原来一样，进程退出）', () => {
  const t = new TurnTracker();
  assert.equal(t.onMessage(A), undefined);
  assert.equal(t.onMessage(R), 'end');
  assert.equal(t.parked, false);
});

test('复现 6b23fe81：命令超时转后台后交了结果 → 停靠（状态不再是运行中），不结束进程', () => {
  const t = new TurnTracker();
  t.onMessage(A);
  t.onMessage(bg(1)); // du 超过 600 秒被转到后台
  t.onMessage(U);
  t.onMessage(A);
  assert.equal(t.onMessage(R), 'park');
  assert.equal(t.parked, true);
  // 排队的消息送进同一个进程
  assert.equal(t.inject(), true);
  assert.equal(t.parked, false);
  assert.equal(t.inject(), false, '不在停靠时不能注入');
  t.onMessage(A);
  assert.equal(t.onMessage(R), 'park', '后台任务还在：处理完排队消息再停靠');
});

test('后台构建结束 → Claude Code 自己开新一轮：状态回到运行中，交了结果再结束', () => {
  const t = new TurnTracker();
  t.onMessage(bg(1));
  assert.equal(t.onMessage(R), 'park');
  assert.equal(t.onMessage({ type: 'system', subtype: 'task_notification' }), undefined);
  assert.equal(t.onMessage(bg(0)), 'drained');
  assert.equal(t.onMessage({ type: 'system', subtype: 'init' }), undefined);
  assert.equal(t.onMessage(A), 'resume');
  assert.equal(t.onMessage(A), undefined, '只报一次');
  assert.equal(t.onMessage(R), 'end');
  assert.equal(t.onMessage(A), undefined, '结束后不再动作');
});

test('子代理内部的消息不算新一轮；ambient 的监视器不算后台任务', () => {
  const t = new TurnTracker();
  t.onMessage(bg(1));
  t.onMessage(R);
  assert.equal(t.onMessage({ type: 'assistant', parent_tool_use_id: 'toolu_x' }), undefined);
  assert.equal(t.parked, true);
  const t2 = new TurnTracker();
  t2.onMessage(bg(0, 2));
  assert.equal(t2.onMessage(R), 'end');
});

test('InputChannel：先推的消息先发，结束后迭代结束、不能再推', async () => {
  const ch = new InputChannel();
  ch.push('a');
  const got: string[] = [];
  const done = (async () => {
    for await (const m of ch) got.push(String(m.message.content));
  })();
  await new Promise((r) => setTimeout(r, 10));
  ch.push('b');
  await new Promise((r) => setTimeout(r, 10));
  ch.end();
  await done;
  assert.deepEqual(got, ['a', 'b']);
  assert.equal(ch.push('c'), false);
});

test('更新 / 重启等空闲：停靠中还有后台任务算忙，超过上限就不再等；没后台任务、在干活时不归它管', () => {
  let now = 1_000_000;
  const t = new TurnTracker(() => now);
  assert.equal(t.holdsRestart(), false);
  t.onMessage(bg(1));
  assert.equal(t.holdsRestart(), false, '还在这一轮里（不是停靠）：由“正在运行”判断，不归它');
  t.onMessage(R);
  assert.equal(t.parked, true);
  assert.equal(t.holdsRestart(), true, '停靠 + 后台构建在跑：重启要等');
  assert.equal(t.restartWaitExpired(), false);
  now += 29 * 60_000;
  assert.equal(t.holdsRestart(), true);
  now += 2 * 60_000; // 后台任务开始 31 分钟
  assert.equal(t.holdsRestart(), false, '超过 30 分钟不再等');
  assert.equal(t.restartWaitExpired(), true);
  // 送进新消息、再停靠：上限仍从后台任务开始算，不会被续上
  t.inject();
  t.onMessage(A);
  t.onMessage(R);
  assert.equal(t.holdsRestart(), false);
  // 后台任务结束：不再拦重启；新的后台任务重新计时
  t.onMessage(bg(0));
  assert.equal(t.restartWaitExpired(), false);
  t.onMessage(bg(1));
  assert.equal(t.holdsRestart(), true);
});
