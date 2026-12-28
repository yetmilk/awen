import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeFallback, isNetFail, leadWant, rawModelId, resolveLeadModel, codexHoldMs } from './leadmodel';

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

const list = (provider: 'claude' | 'openai' | 'google', ids: string[]) => ({ provider, source: 'gemini_cli' as const, at: 1, models: ids.map((id) => ({ id, kind: 'text' as const })) });
const AV = {
  providers: ['claude', 'openai', 'google'] as ('claude' | 'openai' | 'google')[],
  lists: [
    list('claude', ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-1']),
    list('openai', ['gpt-6.2', 'gpt-6.2-codex', 'gpt-6.2-codex-mini', 'gpt-5.2-codex', 'gpt-6.3-astra', 'o4-mini']),
    list('google', ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-3.5-flash']),
  ],
};

test('resolveLeadModel：三家具体编号都原样生效', () => {
  assert.equal(resolveLeadModel('gemini-4-neon-high', AV), 'gemini-4-neon-high');
  assert.equal(resolveLeadModel('gemini-3.5-flash', AV), 'gemini-3.5-flash');
  assert.equal(resolveLeadModel('gpt-5.2-codex', AV), 'gpt-5.2-codex');
  assert.equal(resolveLeadModel('claude-opus-5-5', AV), 'claude-opus-5-5');
  assert.equal(resolveLeadModel('opus', AV), 'opus');
  assert.equal(resolveLeadModel('', AV), undefined);
  assert.equal(resolveLeadModel(undefined, AV), undefined);
});

test('resolveLeadModel：只说一家 → 那家的型号', () => {
  assert.equal(resolveLeadModel('codex', AV), 'gpt-6.2-codex');
  assert.equal(resolveLeadModel('OpenAI', { ...AV, lists: [list('openai', ['gpt-6.2', 'gpt-6.3-astra'])] }), 'gpt-6.3-astra');
  assert.equal(resolveLeadModel('gemini', AV), 'gemini-4-neon-high');
  assert.equal(resolveLeadModel('Gemini', AV), 'gemini-4-neon-high');
  assert.equal(resolveLeadModel('claude', AV, 'sonnet'), undefined, '默认就是 Claude：不指定');
  assert.equal(resolveLeadModel('claude', AV, 'gemini-4-neon-high'), 'claude-opus-5-5', '默认不是 Claude：最新的 Opus');
});

test('resolveLeadModel：不存在 / 那家没连上 → 报错，不静默回默认', () => {
  assert.throws(() => resolveLeadModel('gemini-9-nope', AV), /Gemini 里没有 gemini-9-nope.*能选的：.*gemini-4-neon-high/);
  assert.throws(() => resolveLeadModel('claude-opus-9-9', AV), /Claude 里没有/);
  assert.throws(() => resolveLeadModel('gpt-9-codex', AV), /Codex（OpenAI） 里没有/);
  const noGoogle = { providers: ['claude' as const], lists: [list('claude', ['claude-opus-5-5'])] };
  assert.throws(() => resolveLeadModel('gemini-4-neon-high', noGoogle), /没有连上 Gemini/);
  assert.throws(() => resolveLeadModel('gemini', noGoogle), /没有连上 Gemini/);
  assert.throws(() => resolveLeadModel('codex', noGoogle), /没有连上 Codex/);
  assert.throws(() => resolveLeadModel('bad id!', AV), /型号编号无效/);
  // 那家连着但没拿到列表（老电脑端）：照写的用
  assert.equal(resolveLeadModel('claude-opus-5-6', { providers: ['claude'], lists: [] }), 'claude-opus-5-6');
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

test('网络没连上只停一小会儿，额度 / 登录问题照旧停久一点', () => {
  assert.equal(codexHoldMs('Reconnecting... 5/5 (request timed out)'), 45_000);
  assert.equal(codexHoldMs('usage limit reached'), 600_000);
});
