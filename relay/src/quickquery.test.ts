import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionEventBody } from '../../shared/protocol';
import { NEED_TASK_MARK, canAct, endMessage, outcome, startMessage, taskBrief, taskTitle, workerText } from './quickquery';

const turn = (...e: SessionEventBody[]) => e;

test('查到了：最后一条回复就是答案', () => {
  const o = outcome(turn({ kind: 'text', text: '先看看' }, { kind: 'text', text: '一共 7032 行。' }, { kind: 'report', status: 'done', text: '7032 行' }), 'idle');
  assert.deepEqual(o, { state: 'done', answer: '一共 7032 行。' });
});

test('没写回复只声明了 done：用 report 的一句', () => {
  assert.equal(outcome(turn({ kind: 'report', status: 'done', text: '7 张工单' }), 'idle').answer, '7 张工单');
});

test('【需要开事项】开头 / 声明 blocked：要开事项，带原因和线索', () => {
  const o = outcome(turn({ kind: 'text', text: `${NEED_TASK_MARK}要改 login.js 才能修好\n线索：submit 没绑事件` }), 'idle');
  assert.equal(o.state, 'needs_task');
  assert.equal(o.reason, '要改 login.js 才能修好');
  assert.equal(o.answer, '线索：submit 没绑事件');
  const b = outcome(turn({ kind: 'text', text: '查不了' }, { kind: 'report', status: 'blocked', text: '要装依赖' }), 'idle');
  assert.equal(b.state, 'needs_task');
  assert.equal(b.reason, '要装依赖');
});

test('出错 / 没有答案：failed', () => {
  assert.equal(outcome(turn({ kind: 'error', message: '额度用完了' }), 'error').state, 'failed');
  assert.equal(outcome(turn({ kind: 'result', ok: false, summary: '崩了' }), 'idle').reason, '崩了');
  assert.equal(outcome(turn(), 'idle').state, 'failed');
});

test('卡片：正在查带【改成开事项】；结果按阶段给按钮', () => {
  const info: QuickInfo = { q: '有多少行', state: 'running', at: 1000 };
  const s = startMessage('w1', info, '家里Mac') as any;
  assert.equal(s.quick.state, 'running');
  assert.deepEqual(s.options[0].quick, { id: 'w1', act: 'task' });
  const d = endMessage('w1', { ...info, state: 'done', answer: '7032 行', endedAt: 10_000 }) as any;
  assert.match(d.detail, /7032 行/);
  assert.match(d.detail, /用时 9 秒，没有开事项/);
  assert.equal(d.options[0].label, '转成事项接着办');
  assert.ok(!d.needsYou);
  const n = endMessage('w1', { ...info, state: 'needs_task', reason: '要改代码', answer: '线索' }) as any;
  assert.ok(n.needsYou);
  assert.deepEqual(n.options.map((o: any) => o.quick.act), ['task', 'skip']);
  const t = endMessage('w1', { ...info, state: 'timeout' }) as any;
  assert.deepEqual(t.options.map((o: any) => o.quick.act), ['task', 'skip']);
  const f = endMessage('w1', { ...info, state: 'failed', reason: '出错' }) as any;
  assert.deepEqual(f.options.map((o: any) => o.quick.act), ['task']);
});

test('转成事项：标题、说明带上查到的；不能重复转', () => {
  const info: QuickInfo = { q: '登录页为什么点了没反应', state: 'needs_task', at: 0, reason: '要改 login.js', answer: 'submit 没绑事件' };
  assert.equal(taskTitle(info), '接着办：登录页为什么点了没反应');
  const b = taskBrief(info, '家里Mac');
  assert.match(b, /登录页为什么点了没反应/);
  assert.match(b, /要改 login\.js/);
  assert.match(b, /submit 没绑事件/);
  assert.equal(canAct({ ...info, state: 'tasked' }, 'task'), '已经转成事项了');
  assert.equal(canAct({ ...info, state: 'skipped' }, 'task'), '已经点过算了');
  assert.equal(canAct({ ...info, state: 'running' }, 'skip'), '还在查');
  assert.equal(canAct({ ...info, state: 'running' }, 'task'), undefined);
  assert.equal(canAct(undefined, 'task'), '这次查询的记录找不到了');
});

test('发给工人的话：只读、标记', () => {
  const t = workerText('有多少行');
  assert.match(t, /有多少行/);
  assert.ok(t.includes(NEED_TASK_MARK));
});
