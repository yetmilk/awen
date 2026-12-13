// 负责 AI 调不动工具：认出来、自动重开、重开太多次提醒用户（toolfail.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadToolFailure, toolFailAlert, toolFailClear, toolFailRetryNotice, toolFailStep, type ToolFailState } from './toolfail';

// 12-13 事项「归尘“均衡”」三轮负责 AI 的原话（当时都被记成 ok: true）
const REAL = [
  '这一轮我的工具调用都失败了（read_worker、list_workers、say 都提示不可用），所以没法看它的记录，也不知道它是在跑长测试还是卡住了。',
  '均衡内容的代码已合并到 origin/main（930001035），含裴定川和渔婆。全量测试和改前/改后录屏还没做完，我这一轮没法在聊天里发消息，这些结果只能写在这里。\n我这一轮的工具调不起来。',
  '我这一轮的工具调不起来。read_worker 和 mark_done 都提示不可用，所以事项没能收尾，还开着。',
  '这一轮我这边的工具（派工人、给工人发话、更新现状）又全部提示“No such tool available”，和 14:45 那次是同一个故障。',
];

test('电脑端报了 toolFail：工具丢了（missing）一定算', () => {
  const f = leadToolFailure({ toolFail: { kind: 'missing', tool: 'read_worker', error: 'No such tool available: mcp__errand__read_worker', failed: 2, okCalls: 3 } }, 5);
  assert.equal(f?.kind, 'missing');
  assert.equal(f?.tool, 'read_worker');
});

test('电脑端报了 infra：一次都没调成功才算；调成功过的不算（模型多半绕过去了）', () => {
  assert.equal(leadToolFailure({ toolFail: { kind: 'infra', tool: 'say', error: '失败：服务器响应超时', failed: 1, okCalls: 0 } }, 1)?.kind, 'infra');
  assert.equal(leadToolFailure({ toolFail: { kind: 'infra', tool: 'say', error: '失败：服务器响应超时', failed: 1, okCalls: 2 } }, 3), undefined);
});

test('老版电脑端没报 toolFail：relay 一次调用都没收到 + 负责 AI 说工具不可用 → 算（今天的三段原话都认得出）', () => {
  for (const text of REAL) {
    const f = leadToolFailure({ text }, 0);
    assert.equal(f?.kind, 'missing', text);
    assert.match(f!.error, /^负责 AI 说：/);
  }
});

test('收到过工具调用、或者只是在聊工具的事，不误判', () => {
  assert.equal(leadToolFailure({ text: REAL[2] }, 2), undefined);
  assert.equal(leadToolFailure({ text: '已派工人去查：负责 AI 调工具反复报不可用的问题，它会加上工具调用失败时自动重试。' }, 0), undefined);
  assert.equal(leadToolFailure({ text: '工人说 Unity 编辑器不可用，我让它重启再试。' }, 0), undefined);
  assert.equal(leadToolFailure({ text: '' }, 0), undefined);
});

test('限次：一小时内自动重开 2 次，第 3 次提醒用户；成功一轮后清零；过一小时重新算', () => {
  const st: ToolFailState = {};
  const t0 = 1_000_000;
  assert.deepEqual(toolFailStep(st, t0), { retry: true, n: 1 });
  assert.deepEqual(toolFailStep(st, t0 + 1000), { retry: true, n: 2 });
  assert.deepEqual(toolFailStep(st, t0 + 2000), { retry: false, n: 3 });
  assert.deepEqual(toolFailStep(st, t0 + 3000), { retry: false, n: 3 });
  assert.deepEqual(toolFailStep(st, t0 + 3600_000 + 500), { retry: true, n: 2 });
  toolFailClear(st);
  assert.deepEqual(toolFailStep(st, t0 + 3700_000), { retry: true, n: 1 });
});

test('提示文字：带工具名和原文（去掉 tool_use_error 标签），提醒里写清楚用户能做什么', () => {
  const f = { kind: 'missing' as const, tool: 'mark_done', error: '<tool_use_error>Error: No such tool available: mcp__errand__mark_done</tool_use_error>', failed: 1, okCalls: 0 };
  const n = toolFailRetryNotice(f, 1);
  assert.match(n, /mark_done：Error: No such tool available/);
  assert.match(n, /自动重开/);
  assert.doesNotMatch(n, /tool_use_error/);
  const a = toolFailAlert(f, 3, 'MacBook Pro');
  assert.match(a.chat, /3 轮都调不动工具/);
  assert.match(a.chat, /发一句“继续”/);
  assert.match(a.chat, /重启「MacBook Pro」上的电脑端/);
  assert.ok(a.body.length <= 160);
});
