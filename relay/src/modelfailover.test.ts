import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClaudeAccountsInfo, PlanUsage } from '../../shared/protocol';
import type { ModelList, ProviderInfo } from '../../shared/routing';
import { codexModel, quotaError, QuotaHolds } from './modelfailover';

test('限额按电脑、账号和模型生效，备用账号切换和到期不拦', () => {
  const h = new QuotaHolds();
  const m = { key: 'a:pc', claudeAccounts: { active: 'a', profiles: [{ id: 'a', label: 'A' }] } };
  h.note(m, 'opus', { failover: true }, 1);
  assert.equal(h.blocked(m, 'opus', 2), false);
  h.note(m, 'claude-opus-5', { until: 10, modelOnly: true }, 2);
  assert.ok(h.blocked(m, 'opus', 5));
  assert.equal(h.blocked(m, 'sonnet', 5), false);
  assert.equal(h.blocked({ ...m, key: 'b:pc' }, 'opus', 5), false);
  assert.equal(h.blocked(m, 'opus', 10), false);
  h.note(m, 'opus', {}, 11);
  assert.ok(h.blocked(m, 'sonnet', 15));
  m.claudeAccounts.active = 'b';
  assert.equal(h.blocked(m, 'sonnet', 16), false);
});

test('用量仅代表当前账号，已退出的备用账号不算，过期或其他型号的窗口不算', () => {
  const h = new QuotaHolds();
  const ca: ClaudeAccountsInfo = { active: 'a', profiles: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };
  const usage: PlanUsage = { at: 0, windows: [{ key: 'seven_day_opus', label: 'Opus', percent: 100, resetsAt: 50 }] };
  const m = { key: 'a:pc', claudeAccounts: ca, usage };
  assert.equal(h.blocked(m, 'opus', 10), false);
  ca.profiles[1].auth = 'signed_out';
  assert.ok(h.blocked(m, 'opus', 10));
  assert.equal(h.blocked(m, 'sonnet', 10), false);
  assert.equal(h.blocked(m, 'opus', 55), false);
  ca.profiles[0].limitedUntil = 80;
  assert.ok(h.blocked(m, 'sonnet', 60));
  assert.ok(quotaError('当前没有可用的 Claude 账号。请在用量面板查看账号状态'));
  assert.ok(quotaError('API Error: 429'));
  assert.equal(quotaError('API Error: 503'), false);
});

test('自动切换只用可见文字型号，默认不动 API Key，手选型号仍然有效', () => {
  const api: ModelList = { provider: 'openai', source: 'openai_api', at: 1, models: [{ id: 'gpt-5', kind: 'text' }] };
  const sub: ModelList = { provider: 'openai', source: 'codex_cache', at: 1, models: [
    { id: 'gpt-image-2', kind: 'image' }, { id: 'gpt-6-hidden', kind: 'text', hidden: true }, { id: 'gpt-6', kind: 'text' },
  ] };
  const p: ProviderInfo = { id: 'openai', label: 'OpenAI', auth: 'api_key', ready: true, models: [api] };
  assert.equal(codexModel([p], undefined), undefined);
  assert.equal(codexModel([p], 'openai'), 'gpt-5');
  p.models = [api, sub];
  assert.equal(codexModel([p], undefined), 'gpt-6');
  assert.equal(codexModel([p], 'off'), undefined);
  assert.equal(codexModel([p], 'off', 'gpt-6-hidden'), 'gpt-6-hidden');
  assert.equal(codexModel([p], 'openai', 'gpt-5'), undefined);
  assert.equal(codexModel([p], 'openai', 'gpt-image-2'), undefined);
  assert.equal(codexModel([{ ...p, ready: false }], 'openai'), undefined);
  assert.equal(codexModel([], 'openai'), undefined);
});

test('额度按轮换范围和固定账号分别判断，型号受限不影响其他型号', () => {
  const h = new QuotaHolds();
  const ca: ClaudeAccountsInfo = { active: 'a', rotation: [], profiles: [
    { id: 'a', label: 'A', limitedModels: { opus: 100 } }, { id: 'b', label: 'B' },
  ] };
  const m = { key: 'pc', claudeAccounts: ca };
  assert.ok(h.blocked(m, 'opus', 10));
  assert.ok(!h.blocked(m, 'sonnet', 10));
  h.note(m, 'opus', { until: 100, modelOnly: true }, 10);
  assert.ok(!h.blocked(m, 'opus', 10, 'b'));
  ca.rotation = ['b'];
  assert.ok(!h.blocked(m, 'opus', 10));
  assert.ok(h.blocked(m, 'opus', 10, 'a'));
  assert.ok(!h.blocked(m, 'opus', 101, 'a'));
});

test('Codex 自动回退保留积分可用和未知账号，排除已确认耗尽或受限', () => {
  const usage: PlanUsage = { at: Date.now(), windows: [{ key: 'seven_day', label: '周', percent: 100 }] };
  const p: ProviderInfo = { id: 'openai', label: 'OpenAI', auth: 'subscription', ready: true, usage,
    models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-6', kind: 'text' }] }] };
  assert.equal(codexModel([p], undefined), 'gpt-6');
  usage.windows[0].credits = { state: 'available', balance: 10 };
  assert.equal(codexModel([p], undefined), 'gpt-6');
  assert.equal(codexModel([p], 'off'), undefined);
  usage.windows[0].credits = { state: 'blocked', balance: 10 };
  assert.equal(codexModel([p], undefined), undefined);
  usage.windows[0].credits = { state: 'empty', balance: 0 };
  assert.equal(codexModel([p], undefined), undefined);
});
