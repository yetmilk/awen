// 设置 → 模型账号（电脑端）：手机加密的 Key 解开 / 先测再存 / 只报末 4 位；设备码登录（假的 codex）；各家型号列表
// npx tsx --test src/connect.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.ERRAND_SECRETS_DIR = tmp('secrets-');
delete process.env.OPENAI_API_KEY;

const { OpenAiConnect, keyError } = await import('./connect');
const { connectKeys, decryptFromPhone, readOpenAiKey, secretsDir } = await import('./secrets');
const { parseDeviceAuth } = await import('./codex');
const { anthropicModels, codexModels, openAiModels } = await import('./models');
import type { AgentConfig } from './config';
import type { AgentToRelay } from '../../shared/protocol';

// 运行时拼出来，源码里不放像真密钥的字面值
const KEY = ['sk', 'proj', 'TESTabcdefghijklmnopqrstuv1234'].join('-');

/** 和网页（relay/public/connect.js）一样的加密：WebCrypto RSA-OAEP / SHA-256 */
async function phoneEncrypt(pubB64: string, text: string) {
  const k = await webcrypto.subtle.importKey('spki', Buffer.from(pubB64, 'base64'), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  return Buffer.from(await webcrypto.subtle.encrypt({ name: 'RSA-OAEP' }, k, new TextEncoder().encode(text))).toString('base64');
}

function fakeFetch(handler: (url: string, init?: RequestInit) => { status: number; body: unknown }) {
  return (async (url: string, init?: RequestInit) => {
    const r = handler(String(url), init);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

/** 假的 codex：--version、login --device-auth（打出地址和验证码，过一会儿成功）、login status */
function fakeCodex(home: string, opts: { loginFails?: boolean } = {}) {
  const dir = tmp('fakecodex-');
  const f = path.join(dir, 'codex.mjs');
  fs.writeFileSync(
    f,
    `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2).join(' ');
const home = process.env.CODEX_HOME;
if (a === '--version') { console.log('codex-cli 0.177.3'); process.exit(0); }
if (a === 'login --device-auth') {
  console.log('Follow these steps to sign in with ChatGPT using device code authorization:');
  console.log('1. Open this link in your browser and sign in to your account\\n   \\u001b[94mhttps://auth.openai.com/codex/device\\u001b[0m');
  console.log('2. Enter this one-time code (expires in 15 minutes)\\n   \\u001b[94mK7QM-4XHT\\u001b[0m');
  setTimeout(() => {
    if (${!!opts.loginFails}) { console.error('Error: device code authorization is not enabled for this workspace'); process.exit(1); }
    fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x', refresh_token: 'y' } }));
    fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ fetched_at: '2026-12-12T09:00:00Z', models: [{ slug: 'gpt-6.2-astra', priority: 2, visibility: 'list' }, { slug: 'gpt-6.2-sol', priority: 1, visibility: 'list' }, { slug: 'gpt-reserve', priority: 3, visibility: 'hide' }] }));
    console.log('Successfully logged in'); process.exit(0);
  }, 300);
} else if (a === 'login status') {
  if (fs.existsSync(path.join(home, 'auth.json'))) { console.log('Logged in using ChatGPT'); process.exit(0); }
  console.log('Not logged in'); process.exit(1);
} else if (a === 'logout') { fs.rmSync(path.join(home, 'auth.json'), { force: true }); process.exit(0); }
`,
  );
  return f;
}

const cfg = (home: string, codexPath?: string): AgentConfig => ({ relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [], gemini: { disabled: true }, openai: { codexHome: home, ...(codexPath ? { codexPath } : {}) } });
const until = async (f: () => boolean, ms = 5000) => {
  for (let t = 0; t < ms / 20 && !f(); t++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(f(), '等不到');
};

test('公钥给手机加密，电脑能解开；私钥文件存在本机', async () => {
  const { publicKey } = connectKeys();
  const enc = await phoneEncrypt(publicKey, KEY);
  assert.equal(decryptFromPhone(enc), KEY);
  assert.ok(fs.existsSync(path.join(secretsDir(), 'connect-key.pem')));
  assert.throws(() => decryptFromPhone(Buffer.from('garbage-garbage').toString('base64')), /解不开/);
});

test('填 Key：先测（/v1/models）再存；只上报末 4 位，状态和日志里都没有 Key；能删', async () => {
  const home = tmp('codexhome-');
  const sent: AgentToRelay[] = [];
  let providers = 0;
  const seen: string[] = [];
  const f = fakeFetch((url, init) => {
    seen.push(url);
    if (url.startsWith('https://api.openai.com/v1/models')) {
      assert.equal((init!.headers as Record<string, string>).authorization, `Bearer ${KEY}`);
      return { status: 200, body: { data: [{ id: 'gpt-6-mini', created: 1700000000 }, { id: 'gpt-image-2', created: 1800000000 }, { id: 'whisper-1', created: 1 }] } };
    }
    return { status: 401, body: { error: { message: 'no' } } };
  });
  const c = new OpenAiConnect(cfg(home), { active: { id: 'default', label: 'x', env: {} } } as never, (m) => sent.push(m), () => providers++, f);
  await c.refreshState();
  const enc = await phoneEncrypt(c.state.pubKey!, KEY);
  const r = await c.handle('set_key', enc);
  assert.deepEqual(r, { tail: '1234', models: 3 });
  assert.equal(readOpenAiKey(), KEY);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(secretsDir(), 'openai.json')).mode & 0o777, 0o600);
  assert.deepEqual(c.state.apiKey, { tail: '1234', from: 'secrets' });
  assert.equal(c.state.test!.ok, true);
  assert.ok(!JSON.stringify(sent).includes(KEY), '上报的状态里不能有 Key');
  const oa = c.models().openai![0];
  assert.deepEqual(oa.models.map((m) => [m.id, m.kind]), [['gpt-image-2', 'image'], ['gpt-6-mini', 'text'], ['whisper-1', 'other']]);
  assert.ok(providers > 0);
  await c.handle('remove_key');
  assert.equal(readOpenAiKey(), undefined);
  assert.equal(c.state.apiKey, undefined);
});

test('填 Key：无效 / 没余额 / 连不上都不保存，说清原因；不是 sk- 开头的直接拒绝', async () => {
  const home = tmp('codexhome-');
  const mk = (status: number, body: unknown) => new OpenAiConnect(cfg(home), { active: { env: {} } } as never, () => {}, () => {}, fakeFetch(() => ({ status, body })));
  const c = mk(401, { error: { message: 'Incorrect API key provided' } });
  await c.refreshState();
  await assert.rejects(c.handle('set_key', await phoneEncrypt(c.state.pubKey!, KEY)), /没保存：Key 无效（401）/);
  assert.equal(readOpenAiKey(), undefined);
  await assert.rejects(c.handle('set_key', await phoneEncrypt(c.state.pubKey!, 'hello')), /不像 OpenAI 的 API Key/);
  assert.match(keyError('429 You exceeded your current quota'), /没有余额/);
  assert.match(keyError('fetch failed'), /连不上/);
  assert.match(keyError('403 nope'), /权限/);
});

test('设备码登录（假 codex）：报出地址和验证码 → 授权后登录成功、测一次、拿到订阅的型号列表', async () => {
  const home = tmp('codexhome-');
  const sent: AgentToRelay[] = [];
  const c = new OpenAiConnect(cfg(home, fakeCodex(home)), { active: { env: {} } } as never, (m) => sent.push(m), () => {}, fakeFetch(() => ({ status: 401, body: {} })));
  await c.refreshState();
  assert.equal(c.state.codex.installed, true);
  assert.equal(c.state.codex.version, '0.177.3');
  assert.equal(c.state.chatgpt, false);
  await c.handle('login_start');
  await until(() => c.state.login?.phase === 'code');
  assert.equal(c.state.login!.url, 'https://auth.openai.com/codex/device');
  assert.equal(c.state.login!.code, 'K7QM-4XHT');
  assert.ok(c.state.login!.expiresAt! > Date.now() + 14 * 60_000);
  await until(() => c.state.test?.which === 'subscription');
  assert.equal(c.state.login!.phase, 'done');
  assert.equal(c.state.chatgpt, true);
  assert.equal(c.state.test!.ok, true);
  await until(() => !!c.models().openai);
  assert.deepEqual(c.models().openai![0].models.map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-reserve', 'codex-image-gen']);
  assert.equal(c.models().openai![0].models[2].hidden, true);
  await c.handle('logout');
  assert.equal(c.state.chatgpt, false);
});

test('设备码登录失败（账号没开设备码登录）：说明到哪里打开', async () => {
  const home = tmp('codexhome-');
  const c = new OpenAiConnect(cfg(home, fakeCodex(home, { loginFails: true })), { active: { env: {} } } as never, () => {}, () => {});
  await c.refreshState();
  await c.handle('login_start');
  await until(() => c.state.login?.phase === 'failed');
  assert.match(c.state.login!.error!, /设备码登录.*设置 → 安全/);
});

test('没装 Codex：登录要先装', async () => {
  const home = tmp('codexhome-');
  const c = new OpenAiConnect(cfg(home, path.join(home, 'nope.exe')), { active: { env: {} } } as never, () => {}, () => {});
  await c.refreshState();
  assert.equal(c.state.codex.installed, false);
  await assert.rejects(c.handle('login_start'), /还没装 Codex/);
});

test('设备码输出解析（带颜色码）', () => {
  assert.deepEqual(parseDeviceAuth('Open \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\nEnter code \u001b[1mABCD-12345\u001b[0m (expires in 15 minutes)'), {
    url: 'https://auth.openai.com/codex/device',
    code: 'ABCD-12345',
    minutes: 15,
  });
  assert.deepEqual(parseDeviceAuth('nothing here'), {});
});

test('型号列表：Anthropic 分页取全；OpenAI 按新的在前、分用途；Codex 缓存按 priority', async () => {
  const pages: string[] = [];
  const f = fakeFetch((url, init) => {
    pages.push(url);
    const h = init!.headers as Record<string, string>;
    assert.equal(h.authorization, 'Bearer tok');
    assert.equal(h['anthropic-beta'], 'oauth-2025-04-20');
    return url.includes('after_id')
      ? { status: 200, body: { data: [{ id: 'claude-opus-4-5-20251101', created_at: '2025-11-01T00:00:00Z' }], has_more: false } }
      : { status: 200, body: { data: [{ id: 'claude-opus-5-5', created_at: '2026-10-01T00:00:00Z' }], has_more: true, last_id: 'claude-opus-5-5' } };
  });
  const a = await anthropicModels({ oauthToken: 'tok' }, f);
  assert.equal(a.source, 'anthropic_oauth');
  assert.deepEqual(a.models.map((m) => [m.id, m.created]), [['claude-opus-5-5', '2026-10-01'], ['claude-opus-4-5-20251101', '2025-11-01']]);
  assert.equal(pages.length, 2);
  const none = await anthropicModels({}, f);
  assert.match(none.error!, /找不到/);
  const bad = await openAiModels('k', fakeFetch(() => ({ status: 401, body: { error: { message: 'Incorrect API key' } } })));
  assert.match(bad.error!, /401/);
  assert.match(codexModels(tmp('empty-')).error!, /还没有型号列表/);
});

test('Windows 上 Codex 桌面版自带的 codex.exe 也能找到（取最新的版本目录）', async () => {
  const { codexAppBin } = await import('./codex');
  const la = fs.mkdtempSync(path.join(os.tmpdir(), 'la-'));
  assert.equal(codexAppBin(la, 'win32'), undefined);
  for (const [d, t] of [['aaa', 1000], ['bbb', 2000]] as const) {
    fs.mkdirSync(path.join(la, 'OpenAI', 'Codex', 'bin', d), { recursive: true });
    const f = path.join(la, 'OpenAI', 'Codex', 'bin', d, 'codex.exe');
    fs.writeFileSync(f, '');
    fs.utimesSync(f, t, t);
  }
  assert.equal(codexAppBin(la, 'win32'), path.join(la, 'OpenAI', 'Codex', 'bin', 'bbb', 'codex.exe'));
  assert.equal(codexAppBin(la, 'darwin'), undefined);
});
