import assert from 'node:assert/strict';
import test from 'node:test';
import { DISCUSS_TEXT, PLAN_START_TEXT, isDiscussingTask, stripQuotes, wantsDiscussionStart, wantsPlanStart } from './discuss';
import { DISCUSSING, closeBlocker } from './closeask';

test('stripQuotes：去掉引号里的规矩/示例文本，避免误判', () => {
  assert.equal(
    stripQuotes('先开事项把主聊天这边的旧描述补齐；规矩按“聊深了你给个按钮，我点了再切进独立事项深聊”来定'),
    '先开事项把主聊天这边的旧描述补齐；规矩按 来定',
  );
});

test('wantsDiscussionStart：识别明确的讨论方案/不动代码开局，不误伤普通执行任务', () => {
  for (const s of [
    DISCUSS_TEXT + '看看缓存怎么做',
    '先讨论方案，最后需要上线',
    '切进独立事项深聊',
    '先开个独立事项单线聊方案',
    '先别动代码，先聊方案',
    '只讨论方案，未拍板前不动手',
    '先不动手，聊聊这块的架构方向',
  ]) {
    assert.equal(wantsDiscussionStart(s), true, `应识别为讨论态: ${s}`);
  }

  for (const s of [
    '先开事项把主聊天这边的旧描述补齐；规矩按“聊深了你给个按钮，我点了再切进独立事项深聊”来定',
    '把先讨论方案这个按钮改大一点',
    '核查并补齐“讨论态事项”边界，然后部署上线',
    '怎么讨论方案？',
    '不用先讨论方案，直接修好上线',
    '把登录页的报错修掉并上线',
    '',
  ]) {
    assert.equal(wantsDiscussionStart(s), false, `不应误判为讨论态: ${s}`);
  }
});

test('wantsPlanStart：识别明确拍板开工，不把普通追问或附和当拍板', () => {
  for (const s of [
    PLAN_START_TEXT,
    '请按交互稿实现\n[[交互稿实现 abcdef1234/2/0]]',
    '按这个方案做吧',
    '方案定了，开工',
    '方案定了，按方案一开始实施',
    '定稿了，按方案二开工',
    '就按方案二开始实施',
    '定稿了，动手吧',
    '好，按这个方案实施并上线',
    '可以，直接开干吧',
  ]) {
    assert.equal(wantsPlanStart(s), true, `应识别为拍板开工: ${s}`);
  }

  for (const s of [
    '好',
    '嗯，有道理',
    '方案一不错',
    '方案一和方案二有什么区别？',
    '如果按方案一做会怎样？',
    '按方案一做行不行？',
    '方案一不错，但先别动代码',
    '先再聊聊细节吧',
    '先讨论方案，先别动代码。',
    '',
  ]) {
    assert.equal(wantsPlanStart(s), false, `不应误判为拍板开工: ${s}`);
  }
});

test('isDiscussingTask 与 closeBlocker：讨论态事项禁止静默关闭', () => {
  assert.equal(isDiscussingTask({ workLog: { delivery: { phase: 'plan' } } } as never), true);
  assert.equal(isDiscussingTask({ discussing: true }), true);
  assert.equal(isDiscussingTask({ workLog: { delivery: { phase: 'local' } } } as never), false);

  const blocked = closeBlocker({ accepted: false, checked: true, closeOk: true, handoff: false, note: '', discussing: true });
  assert.equal(blocked, DISCUSSING);
  const confirmed = closeBlocker({ accepted: false, confirmed: true, checked: true, closeOk: true, handoff: false, note: '', discussing: true });
  assert.equal(confirmed, '');
});
