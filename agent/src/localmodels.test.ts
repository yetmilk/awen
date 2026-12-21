import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localConnectArgs, localModels, setShared, sharedNow } from './localmodels';

test('本机窗口只能发安装 / 登录这几个动作，set_key 这类要手机加密的不行', () => {
  assert.deepEqual(localConnectArgs('install_codex', 'x'), { action: 'install_codex' });
  assert.deepEqual(localConnectArgs('gemini_login_code', ' 4/0Abc '), { action: 'gemini_login_code', enc: '4/0Abc' });
  assert.throws(() => localConnectArgs('set_key', 'sk-x'), /不能在本机窗口/);
  assert.throws(() => localConnectArgs('remove_key', ''), /不能在本机窗口/);
});

test('模型状态：三家 ready、去掉公钥；共享列表只留界面字段', () => {
  assert.equal(sharedNow(), undefined);
  const m = localModels([{ id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', canResearch: false }], { pubKey: 'PK', codex: { installed: true }, chatgpt: true });
  assert.deepEqual(m, { providers: [{ id: 'openai', label: 'ChatGPT / OpenAI', ready: true }], connect: { codex: { installed: true }, chatgpt: true } });
  setShared([{ id: 'o1', owner: '刘玉辰', model: 'claude-opus-5-5', machine: 'MacBook Air', expires: null, secret: 'x' }, { bad: 1 }]);
  assert.deepEqual(localModels([], undefined).shared, [{ id: 'o1', owner: '刘玉辰', model: 'claude-opus-5-5', machine: 'MacBook Air', expires: null }]);
});
