import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../../shared/protocol';
import { deliveryFor, handoffLine, handoffOf, managerInput, parseDecision, progressKey, pushCount, pushText, pushTotal } from './manager';

const ev = (seq: number, body: Record<string, unknown>) => ({ seq, ts: seq, ...body }) as unknown as SessionEvent;

test('接手那一行和发布约定', () => {
  const h = handoffOf('deploy', 'awen', undefined, 1);
  assert.match(handoffLine(h), /^Awen 负责到终点：合进主分支、部署上线、线上核对通过/);
  assert.match(handoffLine(handoffOf('self', 'user', '只提 MR'), true), /^终点改为：按项目自己的规矩交付.*只提 MR/);
  assert.deepEqual(deliveryFor('deploy'), { phase: 'local' }, '合并部署由执行 AI 照规矩做，系统不替做');
  assert.deepEqual(deliveryFor('local'), { phase: 'local', noPublish: true });
});

test('Awen 的回答只认几种', () => {
  assert.deepEqual(parseDecision('{"action":"continue","text":"把测试补上","reason":"约定要测"}'), { action: 'continue', text: '把测试补上', reason: '约定要测' });
  assert.equal(parseDecision('说明：{"action":"ask","question":"要不要改目标？","options":["改","不改"]}').action, 'ask');
  // 一个选项：要你本人动手后点的按钮（“我已解锁”）
  assert.deepEqual(parseDecision('{"action":"ask","question":"x","options":["我已解锁"]}'), { action: 'ask', question: 'x', options: ['我已解锁'], recommended: '我已解锁', reason: '' });
  assert.equal(parseDecision('{"action":"done","reason":"线上已核对"}').action, 'done');
  assert.equal(parseDecision('{"action":"continue"}').action, 'none');
  assert.equal(parseDecision('{"action":"deploy"}').action, 'none');
  assert.equal(parseDecision('not json').action, 'none');
});

test('给 Awen 的材料：只要对话和汇报，跳过系统消息', () => {
  const events = [
    ev(1, { kind: 'user', text: '查询还要优化' }),
    ev(2, { kind: 'tool', name: 'Bash' }),
    ev(3, { kind: 'text', text: '改好了，还没提交和部署' }),
    ev(4, { kind: 'report', status: 'done', text: '代码和测试完成', tests: '35 过', goalDone: false }),
    ev(5, { kind: 'user', text: '自动续跑', source: 'wait-wake' }),
  ];
  const input = managerInput(events, { task: { title: 't', handoff: handoffOf('deploy', 'awen') }, kind: 'stopped', rules: '- 先说结论', pushes: 0 });
  assert.deepEqual(input.history.map(l => l.who), ['用户', '执行 AI', '执行 AI 汇报']);
  assert.equal('systemDelivers' in input, false);
  assert.match(input.endpoint!, /部署上线/);
});

test('同一个状态推几次', () => {
  const a = [ev(1, { kind: 'report', status: 'needs_decision', text: '要继续吗' })];
  const reworded = [ev(1, { kind: 'report', status: 'needs_decision', text: '还要我接着做吗？' })];
  assert.equal(progressKey(a), progressKey(reworded), '换个说法再问不算进展');
  const b = [...a, ev(2, { kind: 'tool', id: 't', name: 'Edit', input: {} }), ev(3, { kind: 'report', status: 'needs_decision', text: '要继续吗' })];
  assert.notEqual(progressKey(a), progressKey(b), '改了文件算进展');
  assert.equal(pushTotal({ total: 5 }), 5);
  assert.equal(pushCount({ key: progressKey(a), pushes: 2 }, progressKey(a)), 2);
  assert.equal(pushCount({ key: progressKey(a), pushes: 2 }, progressKey(b)), 0);
});

test('推进的话：不提授权，合并部署照项目规矩做', () => {
  const t = pushText({ action: 'continue', text: '接着把旧版基线补上', reason: '' }, handoffOf('deploy', 'awen'));
  assert.doesNotMatch(t, /授权/);
  assert.match(t, /合并、部署照这个项目的规矩做/);
  assert.doesNotMatch(t, /系统已授权/);
});

test('找你：一行问题、2~4 个选项、标出推荐', () => {
  const d = parseDecision(JSON.stringify({ action: 'ask', question: '第一行\n第二行' + 'x'.repeat(300), options: ['A', 'B'], recommended: 1, reason: '更稳' }));
  assert.equal(d.action, 'ask');
  if (d.action !== 'ask') return;
  assert.ok(!d.question.includes('\n') && d.question.length <= 140);
  assert.equal(d.recommended, 'B');
});

test('推荐：按原始序号取，空选项不错位，"0" 也认', () => {
  const d = parseDecision(JSON.stringify({ action: 'ask', question: 'q', options: ['', 'A', 'B'], recommended: 2 }));
  assert.equal(d.action === 'ask' && d.recommended, 'B');
  const e = parseDecision(JSON.stringify({ action: 'ask', question: 'q', options: ['A', 'B'], recommended: '0' }));
  assert.equal(e.action === 'ask' && e.recommended, 'A');
});

test('Awen 的工具：重启电脑端、做完了不用再告诉你', () => {
  assert.deepEqual(parseDecision('{"action":"restart_agent","reason":"改了 agent/"}'), { action: 'restart_agent', reason: '改了 agent/' });
  assert.deepEqual(parseDecision('{"action":"done","reason":"答完了","quiet":true}'), { action: 'done', reason: '答完了', quiet: true });
  assert.deepEqual(parseDecision('{"action":"done","reason":"已上线"}'), { action: 'done', reason: '已上线' });
});

test('每种决定都能顺带：事项里说一句、聊天里告诉你、定个时间回头看', () => {
  const d = parseDecision('{"action":"none","say":"在等构建，先不催","tell":"构建排队很久，可能要明天","look_again_min":90}');
  assert.equal(d.action, 'none');
  assert.equal(d.say, '在等构建，先不催');
  assert.equal(d.tell, '构建排队很久，可能要明天');
  assert.equal(d.lookAgainMin, 90);
  assert.equal(parseDecision('{"action":"none","look_again_min":1}').lookAgainMin, 5, '最短 5 分钟');
  assert.equal(parseDecision('{"action":"none","look_again_min":"x"}').lookAgainMin, undefined);
  const c = parseDecision('{"action":"continue","text":"接着做","say":"方向对"}');
  assert.equal(c.action, 'continue');
  assert.equal(c.say, '方向对');
});
