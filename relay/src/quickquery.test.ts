import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionEventBody } from '../../shared/protocol';
import { NEED_TASK_MARK, autoTaskMessage, canAct, endMessage, outcome, saidFor, startMessage, taskBrief, taskTitle, workerText } from './quickquery';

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

test('一轮里说了好几句：查询算和问题明显最像的那句，说不清的不给', () => {
  const own = [{ seq: 9, text: '明天几点开会来着' }, { seq: 7, text: 'server.ts 有多少行' }];
  assert.equal(saidFor(own, 'relay/src/server.ts 一共有多少行'), 7);
  assert.equal(saidFor(own, 'xyz'), undefined);
  assert.equal(saidFor([{ seq: 9, text: '好的' }, { seq: 7, text: '线上那个版本多少' }], '读取 deploy 状态，确认当前 commit'), 7);
  assert.equal(saidFor([{ seq: 7, text: '线上那个版本多少' }], '读取 deploy 状态'), 7);
  assert.equal(saidFor([], 'xyz'), undefined);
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

test('容忍 Markdown 装饰与跨块【需要开事项】标记，不误判成 done', () => {
  const bold = outcome(turn({ kind: 'text', text: '**【需要开事项】** 只读权限无法 ssh 查看线上 relay 日志\n线索：本地没有日志副本\n**【事项标题】查 zifufu 电脑离线原因**' }), 'idle');
  assert.equal(bold.state, 'needs_task');
  assert.equal(bold.reason, '只读权限无法 ssh 查看线上 relay 日志');
  assert.equal(bold.answer, '线索：本地没有日志副本');
  assert.equal(bold.title, '查 zifufu 电脑离线原因');

  const heading = outcome(turn({ kind: 'text', text: '先看了本地配置。\n\n## 【需要开事项】需要登录服务器查日志\n已查到：本地配置正常' }), 'idle');
  assert.equal(heading.state, 'needs_task');
  assert.equal(heading.reason, '需要登录服务器查日志');
  assert.equal(heading.answer, '已查到：本地配置正常');

  const prevBlock = outcome(turn(
    { kind: 'text', text: '> 【需要开事项】只读模式命令被拦\n线索：需要跑 ssh\n【事项标题】排查线上离线' },
    { kind: 'text', text: '以上是初步线索。' },
  ), 'idle');
  assert.equal(prevBlock.state, 'needs_task');
  assert.equal(prevBlock.reason, '只读模式命令被拦');
  assert.equal(prevBlock.title, '排查线上离线');
});

test('工具被 auto-denied 或 PreToolUse 拒绝且无有效查询结论时，不误判为 done，直接转 needs_task', () => {
  const denied = outcome(turn(
    { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'cat ~/.errand/log' } },
    { kind: 'tool_result', id: 't1', ok: false, output: 'Tool call auto-denied in non-interactive mode' },
    { kind: 'text', text: '抱歉，命令被 auto-denied，我无法执行该命令查看日志。' },
  ), 'idle');
  assert.equal(denied.state, 'needs_task');
  assert.match(String(denied.reason), /auto-denied/);

  const hookDenied = outcome(turn(
    { kind: 'tool', id: 't2', name: 'Bash', input: { command: 'ssh prod tail log' } },
    { kind: 'tool_result', id: 't2', ok: false, output: 'tool call denied by pre-tool hook: 只读查询：“ssh”不在只读命令里' },
    { kind: 'text', text: '当前只读权限受限，无法执行 ssh 命令。' },
  ), 'idle');
  assert.equal(hookDenied.state, 'needs_task');

  // 如果先有一次被拒，后面改用只读工具成功查出了答案，仍然正常 done
  const recovered = outcome(turn(
    { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'ssh prod' } },
    { kind: 'tool_result', id: 't1', ok: false, output: 'tool call denied by pre-tool hook: 只读查询：“ssh”不在只读命令里' },
    { kind: 'tool', id: 't2', name: 'Read', input: { file_path: 'docs/a.md' } },
    { kind: 'tool_result', id: 't2', ok: true, output: 'doc content' },
    { kind: 'text', text: '在 docs/a.md 里查到了：配置在 config.json。' },
  ), 'idle');
  assert.equal(recovered.state, 'done');
});

test('快速查询误调子代理后直接退出空转：判为 failed，不误判为 done', () => {
  const spun = outcome(turn(
    { kind: 'tool', id: 't1', name: 'invoke_subagent', input: { TypeName: 'research' } },
    { kind: 'tool_result', id: 't1', ok: true, output: 'started' },
    { kind: 'text', text: '已派子代理在后台继续查询，等待子代理返回结果。' },
  ), 'idle');
  assert.equal(spun.state, 'failed');
  assert.match(String(spun.reason), /子代理/);
});
