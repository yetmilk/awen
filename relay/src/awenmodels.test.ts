import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupervisorSettings } from '../../shared/protocol';
import { applyAwenModels, awenJobModel, awenModelsView, markChatSaid, planSetMyModel } from './awenmodels';

const AV = ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-6.2-sol'];

test('没单独设的跟聊天一样，设了的用自己的', () => {
  const s: SupervisorSettings = { awenModels: { accept: 'claude-opus-5-5' } };
  assert.equal(awenJobModel(s, 'accept', 'gpt-6.2-sol'), 'claude-opus-5-5');
  assert.equal(awenJobModel(s, 'manager', 'gpt-6.2-sol'), 'gpt-6.2-sol');
  assert.equal(awenJobModel(undefined, 'voice', 'opus'), 'opus');
  // 不是后台那几类（consolidate 之类）不受影响
  assert.equal(awenJobModel({ awenModels: { manager: 'x' } } as SupervisorSettings, 'consolidate', 'opus'), 'opus');
});

test('设置里改：空 = 跟聊天一样，去掉“聊天里说的”标记', () => {
  const cur: SupervisorSettings = { awenModels: { manager: 'gpt-6.2-sol' }, awenModelsSaid: { manager: 5, chat: 7 } };
  applyAwenModels(cur, { manager: null, accept: 'claude-opus-5-5' });
  assert.deepEqual(cur.awenModels, { accept: 'claude-opus-5-5' });
  assert.deepEqual(cur.awenModelsSaid, { chat: 7 });
  applyAwenModels(cur, { accept: '' });
  assert.equal(cur.awenModels, undefined);
  assert.throws(() => applyAwenModels(cur, { accept: 'bad id; rm' }), /无效/);
  assert.throws(() => applyAwenModels(cur, { chat: 'x' } as never), /没有这类活/);
});

test('聊天里改：记时间', () => {
  const cur: SupervisorSettings = {};
  applyAwenModels(cur, { habits: 'gpt-6.2-sol' }, 123);
  markChatSaid(cur, 123);
  assert.deepEqual(cur.awenModelsSaid, { habits: 123, chat: 123 });
  markChatSaid(cur);
  assert.deepEqual(cur.awenModelsSaid, { habits: 123 });
});

test('set_my_model：单类、quick_query、全部、same、default、别名', () => {
  assert.deepEqual(planSetMyModel({ job: 'accept', model: 'claude-opus-5-5' }, AV), { jobs: { accept: 'claude-opus-5-5' } });
  assert.deepEqual(planSetMyModel({ job: 'quick_query', model: 'claude-sonnet-5-5' }, AV), { jobs: { quick_query: 'claude-sonnet-5-5' } });
  assert.deepEqual(planSetMyModel({ job: 'call', model: 'claude-sonnet-5-5' }, AV), { jobs: { call: 'claude-sonnet-5-5' } });
  assert.deepEqual(planSetMyModel({ job: 'call', model: 'same' }, AV), { jobs: { call: 'same' } });
  assert.deepEqual(planSetMyModel({ job: 'call', model: 'default' }, AV), { jobs: { call: '' } });
  assert.deepEqual(planSetMyModel({ job: 'chat', model: 'gpt-6.2-sol' }, AV), { chat: 'gpt-6.2-sol', jobs: {} });
  assert.deepEqual(planSetMyModel({ job: 'all', model: 'claude-opus-5-5' }, AV), {
    chat: 'claude-opus-5-5',
    jobs: { call: 'same', quick_query: 'same', background: 'same', manager: 'same', accept: 'same', voice: 'same', habits: 'same' },
  });
  assert.deepEqual(planSetMyModel({ job: 'all', model: 'same' }, AV), {
    jobs: { call: 'same', quick_query: 'same', background: 'same', manager: 'same', accept: 'same', voice: 'same', habits: 'same' },
  });
  assert.deepEqual(planSetMyModel({ job: 'all', model: 'default' }, AV), {
    chat: '',
    jobs: { call: '', quick_query: '', background: '', manager: '', accept: '', voice: '', habits: '' },
  });
  assert.deepEqual(planSetMyModel({ job: 'voice', model: 'same' }, AV), { jobs: { voice: 'same' } });
  assert.deepEqual(planSetMyModel({ job: 'chat', model: 'default' }, AV), { chat: '', jobs: {} });
  assert.deepEqual(planSetMyModel({ job: 'manager', model: 'Sonnet' }, AV), { jobs: { manager: 'sonnet' } });
});

test('set_my_model：认不出的拒绝，并列出能选的', () => {
  assert.throws(() => planSetMyModel({ job: 'chat', model: 'same' }, AV), /chat 不能/);
  assert.throws(() => planSetMyModel({ job: 'boss', model: 'opus' }, AV), /job 只能是/);
  assert.throws(() => planSetMyModel({ job: 'chat', model: 'gemini-9' }, AV), /能选的：claude-opus-5-5/);
  assert.throws(() => planSetMyModel({ job: 'chat' }, AV), /缺 model/);
});

test('查看：每类现在用的型号、档位标识、出厂默认省流与 same', () => {
  const av3 = ['claude-opus-4-6', 'claude-haiku-4-5', 'gpt-5.4', 'gpt-5.3-codex-spark', 'gemini-4-neon-medium', 'gemini-4-carbon-low'];
  // 未单独设时：三家平权出厂默认省流
  assert.equal(awenJobModel(undefined, 'quick_query', 'claude-opus-4-6', av3), 'claude-haiku-4-5');
  assert.equal(awenJobModel(undefined, 'background', 'gpt-5.4', av3), 'gpt-5.3-codex-spark');
  assert.equal(awenJobModel(undefined, 'quick_query', 'gemini-4-neon-medium', av3), 'gemini-4-carbon-low');
  // 显式设成 same 时跟聊天一样
  assert.equal(awenJobModel({ awenModels: { quick_query: 'same' } }, 'quick_query', 'gemini-4-neon-medium', av3), 'gemini-4-neon-medium');

  const v = awenModelsView({ awenModels: { accept: 'claude-opus-5-5' } }, 'gpt-6.2-sol', AV);
  assert.equal(v.jobs.chat.model, 'gpt-6.2-sol');
  assert.equal(v.jobs.chat.tier, 'mid');
  assert.deepEqual(v.jobs.accept, { label: '判断要不要用户验收', model: 'claude-opus-5-5', tier: 'high', tierLabel: '高档' });
  assert.equal(v.jobs.manager.same, true);
  assert.deepEqual(v.available, AV);
  assert.equal(v.models?.length, AV.length);

  const vLow = awenModelsView(undefined, 'gemini-4-neon-medium', av3);
  assert.equal(vLow.jobs.quick_query.model, 'gemini-4-carbon-low');
  assert.equal(vLow.jobs.quick_query.tier, 'low');
  assert.equal(vLow.jobs.quick_query.defaultLow, true);
});
