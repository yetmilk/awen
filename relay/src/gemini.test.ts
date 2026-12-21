// 事项交给 Gemini 执行的 relay 一侧：npx tsx --test src/gemini.test.ts（在 relay 目录下）
// 认型号、挑能跑的 Gemini 型号（额度用完的不选）、用不了时的策略、设置页的接入转发。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeFallback, isCodex, isGemini, otherEngine } from './leadmodel';
import { geminiModel } from './modelfailover';
import { decideSwitch } from './switching';
import { ConnectHub, cleanState } from './connect';
import type { ProviderInfo } from '../../shared/routing';

const google = (quota?: ProviderInfo['quota']): ProviderInfo => ({
  id: 'google', label: 'Gemini（Google）', ready: true, auth: 'subscription',
  models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-2.5-pro', kind: 'text' }, { id: 'gemini-3.5-flash', kind: 'text' }, { id: 'gemini-3.1-pro-preview', kind: 'text' }] }],
  ...(quota ? { quota } : {}),
});

test('认型号：Gemini 不再被当成 OpenAI', () => {
  assert.ok(isGemini('gemini-3.1-pro-preview'));
  assert.ok(!isCodex('gemini-3.1-pro-preview'));
  assert.ok(otherEngine('gemini-3.5-flash') && otherEngine('gpt-6.2') && !otherEngine('claude-opus-5-5') && !otherEngine(undefined));
  assert.equal(claudeFallback({ models: { lead: 'gemini-3.5-flash' } }, 'sonnet'), 'sonnet', '事项默认是 Gemini 时，Claude 接手用 Claude 的默认');
});

test('挑 Gemini 型号：指定的要在列表里；不指定挑最新的 pro；额度用完的不选', () => {
  const now = Date.parse('2026-12-19T03:00:00Z');
  assert.equal(geminiModel([google()], 'gemini-3.5-flash', now), 'gemini-3.5-flash');
  assert.equal(geminiModel([google()], 'gemini-9-ultra', now), undefined);
  assert.equal(geminiModel([google()], undefined, now), 'gemini-3.1-pro-preview');
  const out = google({ at: now, buckets: [{ model: 'gemini-3.1-pro-preview', remaining: 0, resetsAt: now + 3600_000 }] });
  assert.equal(geminiModel([out], undefined, now), 'gemini-2.5-pro');
  assert.equal(geminiModel([out], 'gemini-3.1-pro-preview', now), undefined);
  assert.equal(geminiModel([out], 'gemini-3.1-pro-preview', now + 7200_000), 'gemini-3.1-pro-preview', '过了重置时间就能用');
  assert.equal(geminiModel([{ ...google(), ready: false }], undefined, now), undefined);
  assert.equal(geminiModel(undefined), undefined);
});

test('用不了时：Gemini 按自己那一行的策略（老设置没有 = 先问我）', () => {
  const alt = { model: 'claude-opus-5-5', machine: 'pc' };
  const ask = decideSwitch({ preferred: 'gemini-3.1-pro-preview', state: {}, policy: { claude: 'auto', codex: 'auto' }, alternate: alt, reason: 'Gemini 额度用完' });
  assert.ok('wait' in ask && ask.wait.mode === 'ask' && ask.wait.backup === alt.model);
  const auto = decideSwitch({ preferred: 'gemini-3.1-pro-preview', state: {}, policy: { claude: 'ask', codex: 'ask', gemini: 'auto' }, alternate: alt, reason: 'x' });
  assert.deepEqual(auto, { run: alt, backup: true, temporary: false });
});

test('设置页：Gemini 状态、额度透传；授权码只认 Google 的样子；旧电脑端不能接', () => {
  const ms = [
    { key: 'a:pc', id: 'pc', name: '台式机', online: true, features: ['connect', 'gemini_worker'] },
    { key: 'a:old', id: 'old', name: '旧电脑', online: true, features: ['connect'] },
  ];
  const quota = { at: 1, tier: 'Google AI Pro', buckets: [{ model: 'gemini-3.5-flash', remaining: 0.5 }] };
  const hub = new ConnectHub(() => ms, (k) => (k === 'a:pc' ? [google(quota)] : undefined));
  hub.noteState('a:pc', { codex: { installed: false }, chatgpt: false, gemini: { installed: true, loggedIn: true, account: 'me@gmail.com', version: '0.74.1' } });
  const v = hub.view('a').machines.find((m) => m.id === 'pc')!;
  assert.equal(v.state?.gemini?.account, 'me@gmail.com');
  assert.deepEqual((v.providers[0] as any).quota, quota);
  const f = hub.action('a', { machineId: 'pc', action: 'gemini_login_code', enc: ' 4/0AbCdEfGhIj-k ' });
  assert.equal(f.forward.enc, '4/0AbCdEfGhIj-k');
  assert.throws(() => hub.action('a', { machineId: 'pc', action: 'gemini_login_code', enc: 'x y' }), /授权码/);
  assert.throws(() => hub.action('a', { machineId: 'old', action: 'gemini_login_start' }), /旧版/);
  assert.equal(cleanState({ codex: {}, gemini: { installed: true, loggedIn: false, login: { phase: 'url', url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' } } }).gemini?.login?.url, 'https://accounts.google.com/o/oauth2/v2/auth?x=1');
});
