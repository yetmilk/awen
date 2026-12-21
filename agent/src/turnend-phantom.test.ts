// 续会话时 Claude Code 先吐的空结果（0 轮、空）不算这一轮结束：npx tsx --test src/turnend-phantom.test.ts（在 agent 目录下）
// 复现 2026-12-13 会话 18ad006d：15:59:45 / 16:29:24 init 之后马上一条 result（turns 0、summary 空），随后才真正干活
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnTracker, isEmptyResult } from './turnend';

const A = { type: 'assistant', parent_tool_use_id: null };
const SUB = { type: 'assistant', parent_tool_use_id: 'toolu_x' };
const INIT = { type: 'system', subtype: 'init' };
const EMPTY = { type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '' };
const REAL = { type: 'result', subtype: 'success', is_error: false, num_turns: 5, result: 'The Release build is still running…' };
const bg = (n: number) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: n }, () => ({})) });

test('isEmptyResult：只认成功、0 轮、空文字的 result', () => {
  assert.equal(isEmptyResult(EMPTY), true);
  assert.equal(isEmptyResult({ ...EMPTY, result: '  ' }), true);
  assert.equal(isEmptyResult(REAL), false);
  assert.equal(isEmptyResult({ ...EMPTY, result: '有话' }), false);
  assert.equal(isEmptyResult({ ...EMPTY, num_turns: 1 }), false);
  assert.equal(isEmptyResult({ ...EMPTY, subtype: 'error_during_execution' }), false);
  assert.equal(isEmptyResult({ ...EMPTY, is_error: true }), false);
  assert.equal(isEmptyResult({ type: 'result', subtype: 'success', result: '' }), false, '没有 num_turns 的不认');
});

test('复现 16:00：空结果后真正那一轮把等待放后台再交结果 → 停靠（以前空结果就关了输入，后台等待跟着没了）', () => {
  const t = new TurnTracker();
  t.onMessage(INIT);
  assert.equal(t.isPhantom(EMPTY), true, '还没说过话的空结果是续会话时吐的');
  // runner 跳过它，不交给 onMessage
  t.onMessage(INIT);
  t.onMessage(A); // gh run view
  t.onMessage(A);
  t.onMessage(bg(1)); // until …; sleep 20 放到后台
  t.onMessage(A); // report_status waiting
  assert.equal(t.isPhantom(REAL), false);
  assert.equal(t.onMessage(REAL), 'park');
  assert.equal(t.ended, false);
  // 构建跑完：后台任务结束、Claude Code 自己开新一轮
  assert.equal(t.onMessage(bg(0)), 'drained');
  assert.equal(t.onMessage(A), 'resume');
});

test('复现 16:29：空结果后工人干了一分多钟才交结果 → 中途不结束', () => {
  const t = new TurnTracker();
  assert.equal(t.isPhantom(EMPTY), true);
  t.onMessage(A);
  assert.equal(t.ended, false, '以前这里已经 ended，60 秒后进程被关掉');
  assert.equal(t.onMessage(REAL), 'end');
});

test('说过话之后的 0 轮空结果照常收尾；子代理的消息不算主线说过话', () => {
  const t = new TurnTracker();
  t.onMessage(SUB);
  assert.equal(t.isPhantom(EMPTY), true, '子代理说话不算');
  t.onMessage(A);
  assert.equal(t.isPhantom(EMPTY), false);
  assert.equal(t.onMessage(EMPTY), 'end');
});

test('每轮重新算：上一轮交了结果（停靠）后又来的空结果也认得出；结束后不再认', () => {
  const t = new TurnTracker();
  t.onMessage(A);
  t.onMessage(bg(1));
  assert.equal(t.onMessage(REAL), 'park');
  assert.equal(t.inject(), true);
  assert.equal(t.isPhantom(EMPTY), true);
  t.finish();
  assert.equal(t.isPhantom(EMPTY), false);
});
