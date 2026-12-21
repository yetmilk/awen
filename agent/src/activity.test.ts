// 工人“还在动”的信号（activity.ts）：子任务 / 长命令 / 思考进度算动作，按会话每分钟最多报一次
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityPulse, HEARTBEAT_MAX_S, InflightTools, isProgress } from './activity';

test('子代理的消息、任务进度、工具进度算动作；result 和只有心跳太久的工具不算', () => {
  assert.equal(isProgress({ type: 'assistant', parent_tool_use_id: 'toolu_1' } as never), true);
  assert.equal(isProgress({ type: 'user', parent_tool_use_id: 'toolu_1' } as never), true);
  assert.equal(isProgress({ type: 'system', subtype: 'task_progress' }), true);
  assert.equal(isProgress({ type: 'tool_progress', elapsed_time_seconds: 900 }), true);
  assert.equal(isProgress({ type: 'tool_progress', heartbeat: true, elapsed_time_seconds: 600 }), true);
  assert.equal(isProgress({ type: 'tool_progress', heartbeat: true, elapsed_time_seconds: HEARTBEAT_MAX_S }), false);
  assert.equal(isProgress({ type: 'result' }), false);
});

test('主会话等子任务 16 分钟：每分钟报一次，各会话分开节流', () => {
  let now = 0;
  const sent: string[] = [];
  const p = new ActivityPulse((id) => sent.push(id), 60_000, () => now);
  for (let s = 0; s < 16 * 60; s += 5) {
    now = s * 1000;
    p.observe('w1', { type: 'assistant', parent_tool_use_id: 'toolu_agent' } as never);
  }
  assert.equal(sent.length, 16);
  p.observe('w2', { type: 'system', subtype: 'task_progress' });
  assert.equal(sent.at(-1), 'w2');
  p.observe('w2', { type: 'result' });
  assert.equal(sent.length, 17);
  p.forget('w1');
  p.observe('w1', { type: 'tool_progress' });
  assert.equal(sent.at(-1), 'w1');
});

test('Codex 长命令在跑（没结束、Codex 不吐事件）：算还在动；结束了或只挂着超过上限就不算', () => {
  let now = 0;
  const f = new InflightTools(() => now);
  assert.equal(f.alive(), false);
  f.note({ type: 'item.started', item: { id: 'c1', type: 'command_execution' } });
  f.note({ type: 'item.started', item: { id: 'm1', type: 'agent_message' } });
  now = 15 * 60_000;
  assert.equal(f.alive(), true);
  now = HEARTBEAT_MAX_S * 1000;
  assert.equal(f.alive(), false);
  now = 0;
  f.note({ type: 'item.completed', item: { id: 'c1', type: 'command_execution' } });
  assert.equal(f.alive(), false);
});
