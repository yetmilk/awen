import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionEventBody } from '../../shared/protocol';
import { NEED_TASK_MARK, autoTaskMessage, canAct, endMessage, outcome, startMessage, taskBrief, taskTitle, workerText } from './quickquery';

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

test('卡片：正在查带【停下，改成事项】；结果按阶段给按钮', () => {
  const info: QuickInfo = { q: '有多少行', state: 'running', at: 1000 };
  const s = startMessage('w1', info, '家里Mac') as any;
  assert.equal(s.quick.state, 'running');
  assert.equal(s.quick.where, '家里Mac');
  assert.equal(s.text, '', '正在查不带固定的话（Awen 这一轮自己说）');
  assert.deepEqual(s.options[0].quick, { id: 'w1', act: 'task' });
  const d = endMessage('w1', { ...info, state: 'done', answer: '7032 行', endedAt: 10_000 }) as any;
  assert.match(d.detail, /7032 行/);
  assert.doesNotMatch(d.detail, /只读|没有开事项/);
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

test('只读查不完自动转成事项：一条消息带已查到的和事项卡片，不问用户；说明写明接着查、不重查', () => {
  const info: QuickInfo = { q: '为什么没见过 Awen 协调', state: 'needs_task', at: 0, reason: 'SSH 权限受限，查不全线上日志', answer: '本机日志里协调轮 0 次', nextSteps: ['看服务器 relay 日志'] };
  const m = autoTaskMessage('w1', info, { id: 't9', title: '接着办：为什么没见过 Awen 协调' }) as any;
  assert.equal(m.quick.state, 'tasked');
  assert.deepEqual(m.taskCards, ['t9']);
  assert.ok(!m.needsYou && !m.options);
  assert.match(m.title, /转成事项/);
  assert.match(m.detail, /SSH 权限受限/);
  assert.match(m.detail, /本机日志里协调轮 0 次/);
  assert.match(m.detail, /看服务器 relay 日志/);
  const t = autoTaskMessage('w1', { ...info, state: 'timeout', reason: undefined }, { id: 't9', title: 'x' }) as any;
  assert.match(t.detail, /还没查完/);
  const b = taskBrief(info, '家里Mac', true);
  assert.match(b, /自动转成了事项/);
  assert.match(b, /不要重查/);
  assert.match(b, /本机日志里协调轮 0 次/);
  assert.doesNotMatch(taskBrief(info, '家里Mac'), /自动转成了事项/);
});

test('转成事项的标题：工人写了【事项标题】就用它（正文去掉这一行），没写才拿问题截短', async () => {
  const { outcome, taskTitle, takeTaskTitle } = await import('./quickquery');
  const o = outcome([{ kind: 'text', text: '【需要开事项】要改代码\n线索：登录页少了重试\n【事项标题】登录页加重试' } as any], 'idle');
  assert.equal(o.state, 'needs_task');
  assert.equal(o.title, '登录页加重试');
  assert.ok(!String(o.answer).includes('事项标题'));
  assert.equal(taskTitle({ q: '帮我看看登录页为什么老是失败还要我手动重试很麻烦', state: 'tasked', at: 0, taskTitle: '登录页加重试' } as any), '登录页加重试');
  assert.equal(taskTitle({ q: '帮我看看登录页为什么老是失败还要我手动重试很麻烦而且安卓上也一样', state: 'needs_task', at: 0 } as any).length <= 30, true);
  assert.deepEqual(takeTaskTitle('正文'), { text: '正文' });
});
