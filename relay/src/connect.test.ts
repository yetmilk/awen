// 设置 → 模型账号的 relay 一侧：npx tsx --test src/connect.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectHub, cleanState, type ConnectMachine } from './connect';
import type { ProviderInfo } from '../../shared/routing';

const machines: ConnectMachine[] = [
  { key: 'a:pc', id: 'pc', name: '台式机', online: true, features: ['connect'] },
  { key: 'a:mac', id: 'mac', name: 'MacBook', online: false, features: ['connect'] },
  { key: 'a:old', id: 'old', name: '旧电脑', online: true, features: [] },
];
const providers: Record<string, ProviderInfo[]> = {
  'a:pc': [
    {
      id: 'openai',
      label: 'OpenAI',
      ready: true,
      auth: 'api_key',
      canImage: true,
      models: [{ source: 'openai_api', models: [{ id: 'gpt-6.2', kind: 'text' }, { id: 'gpt-image-2', kind: 'image' }, { id: 'whisper-1', kind: 'other' }] }],
    } as ProviderInfo,
  ],
};
const hub = () => new ConnectHub(() => machines, (k) => providers[k]);

test('cleanState：只留认识的字段；Key 只有末 4 位；设备码网址必须 https', () => {
  const st = cleanState({ pubKey: 'QUJD', codex: { installed: true, version: '0.9' }, chatgpt: false, login: { phase: 'code', url: 'javascript:alert(1)', code: 'ABCD-1234' }, apiKey: { tail: 'sk-whole-key-here', from: 'secrets' }, secret: 'x' });
  assert.equal(st.pubKey, 'QUJD');
  assert.deepEqual(st.login, { phase: 'code', code: 'ABCD-1234' });
  assert.equal(st.apiKey, undefined, '整串 Key 不收');
  assert.equal((st as any).secret, undefined);
  assert.deepEqual(cleanState({ apiKey: { tail: 'Ab12', from: 'env' } }).apiKey, { tail: 'Ab12', from: 'env' });
});

test('view：每台电脑一张卡，型号按来源计数', () => {
  const h = hub();
  h.noteState('a:pc', { codex: { installed: false }, chatgpt: false });
  const v = h.view('a');
  assert.equal(v.machines.length, 3);
  assert.equal(v.machines[0].state?.codex.installed, false);
  assert.deepEqual(v.machines[0].providers[0].lists, [{ source: 'openai_api', label: v.machines[0].providers[0].lists[0].label, count: 3, usable: 2 }]);
  assert.equal(v.machines[2].supported, false);
  assert.equal(v.machines[2].state, null);
});

test('断开时进行中的设备码登录作废', () => {
  const h = hub();
  h.noteState('a:pc', { chatgpt: false, login: { phase: 'code', url: 'https://auth.openai.com/codex/device', code: 'AB-12' } });
  h.machineGone('a:pc');
  assert.equal(h.view('a').machines[0].state?.login, undefined);
});

test('action：检查电脑在线、版本、操作；Key 必须是加密后的内容', () => {
  const h = hub();
  assert.throws(() => h.action('a', { machineId: 'nope', action: 'test_key' }), /没有这台电脑/);
  assert.throws(() => h.action('a', { machineId: 'mac', action: 'test_key' }), /不在线/);
  assert.throws(() => h.action('a', { machineId: 'old', action: 'test_key' }), /旧版/);
  assert.throws(() => h.action('a', { machineId: 'pc', action: 'rm -rf' }), /不认识/);
  assert.throws(() => h.action('a', { machineId: 'pc', action: 'set_key', enc: ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-') }), /加密/);
  const enc = 'A'.repeat(342) + '==';
  const r = h.action('a', { machineId: 'pc', action: 'set_key', enc });
  assert.deepEqual(r.forward, { t: 'openai_connect', reqId: '', action: 'set_key', enc });
  assert.equal(h.action('a', { machineId: 'pc', action: 'login_start', enc }).forward.enc, undefined, '别的操作不带 enc');
});
