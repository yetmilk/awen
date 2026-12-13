// 新账号第一次使用的配置（onboard.ts）：解析网页发来的选择、合进秘书设置、按“先问我”切换提示词
import test from 'node:test';
import assert from 'node:assert/strict';
import { SHIP_ASK_LEAD, applySetup, parseSetup, shipAskOn, shipAskSecretaryLine } from './onboard';

test('parseSetup：聪明 = 默认模型，省额度 = sonnet；先问我 / 直接上', () => {
  assert.deepEqual(parseSetup({ model: 'smart', ship: 'ask' }), { model: undefined, shipAsk: true });
  assert.deepEqual(parseSetup({ model: 'save', ship: 'auto' }), { model: 'sonnet', shipAsk: false });
});

test('parseSetup：不认识的值报错，不猜', () => {
  assert.throws(() => parseSetup({ model: 'opus', ship: 'ask' }), /秘书模型/);
  assert.throws(() => parseSetup({ model: 'smart' }), /合并和部署/);
  assert.throws(() => parseSetup(null), /秘书模型/);
});

test('applySetup：只动模型和 shipAsk，别的设置保留；分角色的秘书模型清掉才能生效', () => {
  const cur = { machineId: 'mac', model: 'haiku', models: { secretary: 'haiku', lead: 'opus' }, reviewEveryDays: 3 };
  assert.deepEqual(applySetup(cur, { model: undefined, shipAsk: true }), { machineId: 'mac', models: { lead: 'opus' }, reviewEveryDays: 3, shipAsk: true });
  assert.deepEqual(applySetup({ models: { secretary: 'opus' } }, { model: 'sonnet', shipAsk: false }), { model: 'sonnet', shipAsk: false });
  assert.deepEqual(cur.models, { secretary: 'haiku', lead: 'opus' }, '不改原对象');
});

test('shipAskOn：只有明确选了先问我才算；老账号（没设）照旧直接执行', () => {
  assert.equal(shipAskOn(undefined), false);
  assert.equal(shipAskOn({}), false);
  assert.equal(shipAskOn({ shipAsk: false }), false);
  assert.equal(shipAskOn({ shipAsk: true }), true);
});

test('提示词：先问我时告诉负责 AI 系统会请用户确认、ship 后不自动部署；秘书两种说法不矛盾', () => {
  assert.match(SHIP_ASK_LEAD, /点【同意】才执行/);
  assert.match(SHIP_ASK_LEAD, /不会自动部署/);
  assert.match(shipAskSecretaryLine(true), /要先问他/);
  assert.match(shipAskSecretaryLine(false), /不再问用户/);
});
