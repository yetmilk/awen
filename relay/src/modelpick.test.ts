import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultBackupOrder, machineProviderSummary, noLocalModelGuide, pickLocalFallback, pickLocalHealthy } from './modelpick';

test('defaultBackupOrder：未配置 order 时三家平权覆盖其余两家，配置时尊重配置', () => {
  assert.deepEqual(defaultBackupOrder('claude'), ['openai', 'google']);
  assert.deepEqual(defaultBackupOrder('openai'), ['claude', 'google']);
  assert.deepEqual(defaultBackupOrder('google'), ['claude', 'openai']);
  assert.deepEqual(defaultBackupOrder('claude', ['google', 'openai']), ['google', 'openai']);
  assert.deepEqual(defaultBackupOrder('google', ['google', 'openai']), ['openai']);
});

test('pickLocalFallback & pickLocalHealthy：Claude 失效时可平权回退到 Gemini 或 Codex', () => {
  assert.deepEqual(pickLocalFallback('claude', { google: 'gemini-3.1-pro-preview' }), { provider: 'google', model: 'gemini-3.1-pro-preview' });
  assert.deepEqual(pickLocalFallback('claude', { openai: 'gpt-6.2', google: 'gemini-3.1-pro-preview' }), { provider: 'openai', model: 'gpt-6.2' });
  assert.deepEqual(pickLocalFallback('claude', { openai: 'gpt-6.2', google: 'gemini-3.1-pro-preview' }, ['google', 'openai']), { provider: 'google', model: 'gemini-3.1-pro-preview' });
  assert.deepEqual(pickLocalHealthy('google', { openai: 'gpt-6.2' }), { provider: 'openai', model: 'gpt-6.2', fallback: true });
  assert.deepEqual(pickLocalHealthy('google', { google: 'gemini-3.1-pro-preview', claude: 'sonnet' }), { provider: 'google', model: 'gemini-3.1-pro-preview', fallback: false });
  assert.equal(pickLocalHealthy('claude', {}), undefined);
});

test('noLocalModelGuide：本机三家均不可用时输出清晰可执行的切换引导（含 peer 和其他电脑）', () => {
  const msg = noLocalModelGuide({
    machineName: '子夫的Mac',
    action: 'create_task',
    reasons: { claude: 'Claude 未启用或未登录', openai: '未登录' },
    peers: [{ owner: '林小明', model: 'claude-opus-4-6' }],
    otherMachines: [{ name: '办公室PC', providers: ['google'] }],
  });
  assert.match(msg, /子夫的Mac/);
  assert.match(msg, /Claude：Claude 未启用或未登录/);
  assert.match(msg, /林小明 的 claude-opus-4-6/);
  assert.match(msg, /办公室PC/);
  assert.match(msg, /Claude \/ Codex \/ Gemini/);
});

test('machineProviderSummary：三家平权展示可用性与故障原因', () => {
  const s = machineProviderSummary([
    { id: 'claude', ready: false, issue: 'Claude 未启用或未登录' },
    { id: 'openai', ready: true },
    { id: 'google', ready: true },
  ]);
  assert.equal(s, 'Claude（Claude 未启用或未登录） / Codex（OpenAI）（可用） / Gemini（可用）');
});
