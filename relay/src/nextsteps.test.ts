import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionEventBody } from '../../shared/protocol';
import { NEXT, extractNextSteps, nextCanAct, nextOptions, nextTaskBrief, parseNextSteps } from './nextsteps';
import { endMessage, outcome, taskBrief, taskGoal } from './quickquery';
import { resultMessage } from './taskresult';

test('parseNextSteps：数组 / 字符串都行，去空、去“无”、去重、最多 3 条', () => {
  assert.deepEqual(parseNextSteps(['打包桌面 App', ' ', '无', '打包桌面 App', '- 装到 Mac 上']), ['打包桌面 App', '装到 Mac 上']);
  assert.deepEqual(parseNextSteps('1. 甲\n2. 乙；丙;丁'), ['甲', '乙', '丙']);
  assert.deepEqual(parseNextSteps(undefined), []);
  assert.deepEqual(parseNextSteps('不需要'), []);
  assert.equal(parseNextSteps(['x'.repeat(500)])[0].length, NEXT.itemMax);
});

test('extractNextSteps：一行“建议下一步：X”，拿出来、正文去掉这行', () => {
  const r = extractNextSteps('这台 Mac 没装桌面 App，所以看不到客户端。\n\n建议下一步：打包并安装 Awen 桌面 App');
  assert.deepEqual(r.steps, ['打包并安装 Awen 桌面 App']);
  assert.equal(r.text, '这台 Mac 没装桌面 App，所以看不到客户端。');
});

test('extractNextSteps：【建议下一步】/ **建议下一步**： 后面跟列表', () => {
  const r = extractNextSteps('结论 A\n\n【建议下一步】\n- 甲\n- 乙\n\n其他说明');
  assert.deepEqual(r.steps, ['甲', '乙']);
  assert.equal(r.text, '结论 A\n\n其他说明');
  assert.deepEqual(extractNextSteps('**建议下一步**：重启电脑端').steps, ['重启电脑端']);
});

test('extractNextSteps：“建议下一步可以……”这种正文不算；没有就原样', () => {
  const t = '建议下一步可以再看看日志';
  assert.deepEqual(extractNextSteps(t), { text: t, steps: [] });
  assert.deepEqual(extractNextSteps('只有结论'), { text: '只有结论', steps: [] });
});

test('nextOptions：每条一个【开事项去做】+【不用】；withSkip false 不加', () => {
  const o = nextOptions({ task: 't1' }, ['打包并安装 Awen 桌面 App，然后在这台 Mac 上验证能连上']);
  assert.equal(o.length, 2);
  assert.match(o[0].label, /^开事项去做：/);
  assert.ok(o[0].label.length <= '开事项去做：'.length + NEXT.labelMax);
  assert.deepEqual(o[0].next, { task: 't1', act: 'open', i: 0, goal: '打包并安装 Awen 桌面 App，然后在这台 Mac 上验证能连上' });
  assert.deepEqual(o[1], { label: '不用', next: { task: 't1', act: 'skip' } });
  assert.equal(nextOptions({ quick: 'q' }, ['a'], false).length, 1);
  assert.deepEqual(nextOptions({ quick: 'q' }, []), []);
});

test('nextCanAct：过期 / 空建议 / 不认识的不能点', () => {
  assert.equal(nextCanAct({ act: 'open', goal: 'x' }, 1000, 2000), undefined);
  assert.match(nextCanAct({ act: 'open', goal: 'x' }, 0, NEXT.ttlMs + 1)!, /过期/);
  assert.match(nextCanAct({ act: 'open', goal: ' ' }, 0, 1)!, /空/);
  assert.match(nextCanAct({ act: 'boom' }, 0, 1)!, /不存在/);
  assert.equal(nextCanAct({ act: 'skip' }, 0, 1), undefined);
});

test('nextTaskBrief：带上要做的事、原结果、没选的建议', () => {
  const b = nextTaskBrief('打包安装桌面 App', { kind: 'task', title: '为什么看不到客户端', no: 12, result: '没装桌面 App', answer: '查了 /Applications，没有 Awen.app', others: ['写安装文档'] });
  assert.match(b, /打包安装桌面 App/);
  assert.match(b, /事项「为什么看不到客户端」（#12）/);
  assert.match(b, /结论：没装桌面 App/);
  assert.match(b, /没有 Awen\.app/);
  assert.match(b, /写安装文档/);
});

test('结果卡片（mark_done 发回 Awen 聊天）：有建议下一步就列出来并带按钮，要你处理', () => {
  const m = resultMessage({ id: 't1', title: '为什么看不到客户端' }, { result: '没装桌面 App', answer: '查了 /Applications', by: 'done', nextSteps: ['打包并安装桌面 App'] });
  assert.match(m.detail!, /建议下一步/);
  assert.match(m.detail!, /- 打包并安装桌面 App/);
  assert.equal(m.options?.length, 2);
  assert.equal(m.options?.[0].next?.task, 't1');
  assert.equal(m.needsYou, true);
  const plain = resultMessage({ id: 't1', title: 'x' }, { result: 'y', by: 'done' });
  assert.equal(plain.options, undefined);
});

const turn = (...e: SessionEventBody[]) => e;

test('快速查询：答案里的“建议下一步：X”拿出来单独放，结果卡片带按钮', () => {
  const o = outcome(turn({ kind: 'text', text: '没装桌面 App，所以看不到客户端。\n建议下一步：打包并安装 Awen 桌面 App' }), 'idle');
  assert.equal(o.state, 'done');
  assert.equal(o.answer, '没装桌面 App，所以看不到客户端。');
  assert.deepEqual(o.nextSteps, ['打包并安装 Awen 桌面 App']);
  const info: QuickInfo = { q: '为什么看不到客户端', state: 'done', at: 0, endedAt: 5000, answer: o.answer, nextSteps: o.nextSteps };
  const m = endMessage('w1', info) as any;
  assert.match(m.detail, /建议下一步/);
  assert.equal(m.needsYou, true);
  assert.deepEqual(m.options.map((x: any) => x.label), ['开事项去做：打包并安装 Awen 桌面 App', '不用', '转成事项接着办']);
  assert.deepEqual(m.options[0].next, { quick: 'w1', act: 'open', i: 0, goal: '打包并安装 Awen 桌面 App' });
  // 没有建议下一步：和以前一样只有【转成事项接着办】
  const plain = endMessage('w1', { ...info, nextSteps: undefined }) as any;
  assert.deepEqual(plain.options.map((x: any) => x.label), ['转成事项接着办']);
  assert.equal(plain.needsYou, undefined);
});

test('快速查询 needs_task：线索里的建议下一步也拿出来，不重复加“不用”（已有“算了”）', () => {
  const o = outcome(turn({ kind: 'text', text: '【需要开事项】要改配置\n线索：端口写错了\n建议下一步：把端口改成 8080' }), 'idle');
  assert.equal(o.state, 'needs_task');
  assert.equal(o.answer, '线索：端口写错了');
  assert.deepEqual(o.nextSteps, ['把端口改成 8080']);
  const m = endMessage('w2', { q: 'q', state: 'needs_task', at: 0, reason: o.reason, answer: o.answer, nextSteps: o.nextSteps }) as any;
  assert.deepEqual(m.options.map((x: any) => x.label), ['开事项去做：把端口改成 8080', '开事项', '算了']);
});

test('转成事项：目标不照抄查询原文，带结论和建议下一步；说明里要求先问用户', () => {
  const info: QuickInfo = { q: '为什么看不到客户端', state: 'done', at: 0, answer: '没装桌面 App', nextSteps: ['打包并安装桌面 App'] };
  const g = taskGoal(info);
  assert.notEqual(g, info.q);
  assert.match(g, /查询结论：没装桌面 App/);
  assert.match(g, /建议下一步（先问用户要不要做）：打包并安装桌面 App/);
  const b = taskBrief(info, '家里Mac');
  assert.match(b, /- 打包并安装桌面 App/);
  assert.match(b, /先问用户.*用户说要才执行/);
  // 查询还没结果（改成开事项）：目标就是问题本身
  assert.equal(taskGoal({ q: '数行数', state: 'running', at: 0 }), '数行数');
});
