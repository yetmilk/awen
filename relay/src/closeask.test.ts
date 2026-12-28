// 事项做完了怎么收尾（没有“待关闭”了）：npx tsx --test src/closeask.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import { AWEN_ONLY, UNVERIFIED, closeBlocker, closeCommand, closeConfirmText, note2confirm, quietOnClose } from './closeask';
import { deriveTaskState, boardGroup, type TSView } from './taskstate';
import type { TaskInfo } from '../../shared/protocol';

const task = (x: Partial<TaskInfo> = {}) => ({ id: 't', title: '登录', status: 'in_progress', sessionIds: ['w'], createdAt: 1, updatedAt: 1, direct: true, ...x }) as TaskInfo;

test('closeCommand：点名要关事项才算，像活的、带别的要求的不算', () => {
  for (const s of ['关闭事项', '关闭这个事项', '帮我关掉这个事项吧', '把这个事项关了', '这个事项可以关闭了', '好的，关闭事项。', '这件事关了吧']) assert.ok(closeCommand(s), s);
  for (const s of ['关闭', '关掉', '把这个关掉', '关闭弹窗', '关闭任务', '为什么没有关闭事项', '关闭事项的按钮改成绿色', '先别关闭事项', '合并后关闭事项', '']) assert.ok(!closeCommand(s), s);
});

test('收尾：核对过 / 你验收过且分支干净 / 没人接手且分支干净的直接关；留着改动、没核对上、Awen 单方面判断的要你看一眼', () => {
  const B = (x: Partial<Parameters<typeof closeBlocker>[0]>) => closeBlocker({ accepted: false, checked: false, closeOk: false, handoff: false, note: '', ...x });
  assert.equal(B({ checked: true, closeOk: true, handoff: true }), '');
  assert.equal(B({ accepted: true, handoff: true }), '');
  assert.equal(B({}), '');
  assert.equal(B({ confirmed: true, accepted: true, note: '有未合并的改动：x' }), '', '确认卡上点了通过：看过改动了');
  assert.equal(B({ accepted: true, note: '有未合并的改动：x' }), '有未合并的改动：x', '只验收了效果、没看过改动');
  assert.equal(B({ checked: true, closeOk: true, handoff: true, note: '有未合并的改动：x' }), '有未合并的改动：x');
  assert.equal(B({ note: '未能核对分支：家里Mac' }), '未能核对分支：家里Mac');
  assert.equal(B({ handoff: true }), UNVERIFIED);
  assert.equal(B({ handoff: true, checked: true }), AWEN_ONLY, 'Awen 单方面判断到终点');
  assert.equal(note2confirm(UNVERIFIED), 'unverified');
  assert.equal(note2confirm(AWEN_ONLY), 'unverified');
  assert.equal(note2confirm('有未合并的改动：x'), 'leftover');
  const c = closeConfirmText('登录', '改好了', '有未合并的改动：x');
  assert.match(c.question, /「登录」做完了.*有未合并的改动：x/);
  assert.match(c.question, /验收通过/);
  assert.match(c.notice, /待你处理/);
  assert.doesNotMatch(c.question + c.notice, /待关闭|工人|派活/);
});

const view = (t: TaskInfo, outcome?: string) =>
  ({ now: 100, task: t, workers: [{ id: 'w', title: 'w', running: false, lastAt: 50, outcome }] }) as unknown as TSView;

test('看板：没有“待关闭”这一组了（旧数据残留的标记也不算）；一轮聊完、重新打开的不算已停', () => {
  const g = (t: TaskInfo, o?: string) => boardGroup(deriveTaskState(view(t, o)));
  assert.equal(g(task({ done: { id: 'd', text: '好了', since: 1 } }), 'done'), 'waiting');
  assert.equal(g(task({ statusText: '先查了日志' }), 'done'), 'waiting');
  assert.equal(g(task({ statusText: '事项已结束' }), 'ended'), 'waiting');
  assert.equal(g(task(), 'stopped'), 'stopped');
});

test('quietOnClose：点过验收通过直接关单默认静默；有额外交代/未合并改动/复查或非用户验收仍发结果', () => {
  assert.equal(quietOnClose({ accepted: true }), true, '无额外交代默认静默');
  assert.equal(quietOnClose({ accepted: true, tell: '   ' }), true, '空白 tell 仍静默');
  assert.equal(quietOnClose({ accepted: true, tell: '记得下周看下效果' }), false, '有额外交代 tell 要说');
  assert.equal(quietOnClose({ accepted: true, leftover: '有未合并的改动：1 个没合并的提交' }), false, '有未合并改动要提醒');
  assert.equal(quietOnClose({ accepted: true, watch: { reason: '观察帧率', delay_min: 60 } }), false, '有复查安排要发卡片');
  assert.equal(quietOnClose({ accepted: false }), false, 'Awen 自行结项照常发交差');
  assert.equal(quietOnClose({ quiet: true, accepted: false, tell: '顺带一句' }), true, '显式 quietClose 保持静默路径');
});
