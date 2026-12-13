import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeFallback, isNetFail, leadWant, pickLead, rawModelId, resolveLeadModel, switchNotice } from './leadmodel';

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

test('pickLead：Claude 型号直接跑', () => {
  assert.deepEqual(pickLead({ want: 'claude-sonnet-5-5', fallback: 'sonnet', cands: [] }), { kind: 'run', model: 'claude-sonnet-5-5', codex: false });
});

test('pickLead：Codex 有能连上的电脑就用它（跳过连不上的）', () => {
  const r = pickLead({ want: 'gpt-6.2-codex', fallback: 'sonnet', cands: [{ key: 'a:mac', name: 'MacBook Pro', why: '连不上 OpenAI（ECONNRESET）' }, { key: 'a:pc', name: '台式机' }] });
  assert.deepEqual(r, { kind: 'run', model: 'gpt-6.2-codex', codex: true, machineKey: 'a:pc' });
});

test('pickLead：都连不上——默认自动用 Claude 顶上；ask 停下来问；等连上时只等', () => {
  const cands = [{ key: 'a:mac', name: 'MacBook Pro', why: '连不上 OpenAI（ECONNRESET）' }];
  const r = pickLead({ want: 'gpt-6.2-codex', fallback: 'sonnet', cands });
  assert.equal(r.kind, 'run');
  assert.equal(r.kind === 'run' && r.model, 'sonnet');
  assert.match(r.kind === 'run' ? r.fallback!.reason : '', /MacBook Pro：连不上 OpenAI/);
  const a = pickLead({ want: 'gpt-6.2-codex', fallback: 'sonnet', mode: 'ask', cands });
  assert.equal(a.kind, 'ask');
  assert.equal(pickLead({ want: 'gpt-6.2-codex', fallback: 'sonnet', mode: 'ask', waiting: true, cands }).kind, 'wait');
  const once = pickLead({ want: 'gpt-6.2-codex', fallback: 'sonnet', mode: 'ask', once: true, cands });
  assert.equal(once.kind === 'run' && once.model, 'sonnet');
});

test('resolveLeadModel：秘书说 codex → 最新的 Codex 型号；具体编号原样；claude → 默认', () => {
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

test('isNetFail / switchNotice', () => {
  assert.ok(isNetFail('stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses): ECONNRESET'));
  assert.ok(!isNetFail('model is not supported when using Codex with a ChatGPT account'));
  assert.match(switchNotice('claude-sonnet-5-5', 'gpt-6.2-codex'), /Claude → Codex/);
  assert.doesNotMatch(switchNotice('claude-sonnet-5-5', 'claude-opus-5-5'), /换了引擎/);
});

test('rawModelId：别名换成最新的原始编号', () => {
  const ids = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-4-5-20250929', 'claude-3-5-sonnet-20241022', 'claude-opus-5-1'];
  assert.equal(rawModelId('sonnet', ids), 'claude-sonnet-5-5');
  assert.equal(rawModelId('opus', ids), 'claude-opus-5-5');
  assert.equal(rawModelId('haiku', ids), 'haiku');
  assert.equal(rawModelId('gpt-6.2-codex', ids), 'gpt-6.2-codex');
  assert.equal(rawModelId('sonnet', []), 'sonnet');
});
