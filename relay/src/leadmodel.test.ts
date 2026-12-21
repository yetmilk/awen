import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeFallback, isNetFail, leadWant, rawModelId, resolveLeadModel } from './leadmodel';

test('leadWant：事项自己选的优先，其次设置里的默认', () => {
  assert.deepEqual(leadWant(undefined, undefined, 'sonnet'), { model: 'sonnet' });
  assert.deepEqual(leadWant({}, { models: { lead: 'claude-opus-5-5' }, leadEffort: 'high' }, 'sonnet'), { model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(leadWant({ leadModel: 'gpt-6.2-codex' }, { models: { lead: 'claude-opus-5-5' }, leadEffort: 'high' }, 'sonnet'), { model: 'gpt-6.2-codex' });
  assert.deepEqual(leadWant({ leadModel: 'gpt-6.2-codex', leadEffort: 'low' }, undefined, 'sonnet'), { model: 'gpt-6.2-codex', effort: 'low' });
});

test('claudeFallback：默认是 Codex 时退回 def', () => {
  assert.equal(claudeFallback({ models: { lead: 'gpt-6.2-codex' } }, 'sonnet'), 'sonnet');
  assert.equal(claudeFallback({ models: { lead: 'claude-opus-5-5' } }, 'sonnet'), 'claude-opus-5-5');
});

test('resolveLeadModel：Awen 说 codex → 最新的 Codex 型号；具体编号原样；claude → 默认', () => {
  const ids = ['gpt-6.2', 'gpt-6.2-codex', 'gpt-6.2-codex-mini', 'gpt-5.2-codex', 'gpt-6.3-astra', 'o4-mini'];
  assert.equal(resolveLeadModel('codex', ids), 'gpt-6.2-codex');
  assert.equal(resolveLeadModel('OpenAI', ['gpt-6.2', 'gpt-6.3-astra']), 'gpt-6.3-astra');
  assert.equal(resolveLeadModel('gpt-5.2-codex', ids), 'gpt-5.2-codex');
  assert.equal(resolveLeadModel('claude', ids), undefined);
  assert.equal(resolveLeadModel('opus', ids), 'opus');
  assert.equal(resolveLeadModel('claude-opus-5-5', ids), 'claude-opus-5-5');
  assert.equal(resolveLeadModel('', ids), undefined);
  assert.equal(resolveLeadModel('codex', []), undefined);
});

test('isNetFail', () => {
  assert.ok(isNetFail('stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses): ECONNRESET'));
  assert.ok(!isNetFail('model is not supported when using Codex with a ChatGPT account'));
});

test('rawModelId：别名换成最新的原始编号', () => {
  const ids = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-4-5-20250929', 'claude-3-5-sonnet-20241022', 'claude-opus-5-1'];
  assert.equal(rawModelId('sonnet', ids), 'claude-sonnet-5-5');
  assert.equal(rawModelId('opus', ids), 'claude-opus-5-5');
  assert.equal(rawModelId('haiku', ids), 'haiku');
  assert.equal(rawModelId('gpt-6.2-codex', ids), 'gpt-6.2-codex');
  assert.equal(rawModelId('sonnet', []), 'sonnet');
});
