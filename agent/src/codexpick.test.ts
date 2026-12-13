// 挑最新的 codex、按 codex 版本问 ChatGPT 型号列表（问不到退回缓存）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cmpCodexVersion, codexAppBins, parseCodexVersion, pickNewestCodex } from './codexpick';
import { codexLiveModels, subscriptionModels } from './models';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('codex 版本号：解析和比较（alpha 比同号正式版旧）', () => {
  const a = parseCodexVersion('codex-cli 0.167.0-alpha.4.1')!;
  const b = parseCodexVersion('codex-cli 0.177.1\n')!;
  const c = parseCodexVersion('0.167.0')!;
  assert.deepEqual(b.n, [0, 177, 1]);
  assert.ok(cmpCodexVersion(b, a) > 0);
  assert.ok(cmpCodexVersion(c, a) > 0);
  assert.equal(parseCodexVersion('no version'), undefined);
});

test('几份 codex 挑版本最新的；问不出版本的排后面；不存在的跳过', () => {
  const d = tmp('pick-');
  const f = (n: string) => {
    const p = path.join(d, n);
    fs.writeFileSync(p, n);
    return p;
  };
  const old = f('old.exe');
  const neu = f('new.exe');
  const broken = f('broken.exe');
  const ver: Record<string, string | undefined> = { [old]: 'codex-cli 0.167.0-alpha.4.1', [neu]: 'codex-cli 0.177.1', [broken]: undefined };
  const run = (p: string) => ver[p];
  assert.equal(pickNewestCodex([broken, old, neu, path.join(d, 'missing.exe')], run), neu);
  assert.equal(pickNewestCodex([broken, old], run), old);
  assert.equal(pickNewestCodex([broken], run), broken);
  assert.equal(pickNewestCodex([], run), undefined);
});

test('桌面版自带的 codex.exe：Store 安装目录 + LOCALAPPDATA 下的各个版本目录', () => {
  const la = tmp('la-');
  const store = tmp('store-');
  fs.mkdirSync(path.join(store, 'app', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(store, 'app', 'resources', 'codex.exe'), '');
  for (const h of ['aaa', 'bbb']) {
    fs.mkdirSync(path.join(la, 'OpenAI', 'Codex', 'bin', h), { recursive: true });
    fs.writeFileSync(path.join(la, 'OpenAI', 'Codex', 'bin', h, 'codex.exe'), '');
  }
  const bins = codexAppBins(la, 'win32', [store, path.join(store, 'gone')]);
  assert.deepEqual(bins, [path.join(store, 'app', 'resources', 'codex.exe'), path.join(la, 'OpenAI', 'Codex', 'bin', 'aaa', 'codex.exe'), path.join(la, 'OpenAI', 'Codex', 'bin', 'bbb', 'codex.exe')]);
  assert.deepEqual(codexAppBins(la, 'darwin', [store]), []);
});

function home(withAuth = true) {
  const h = tmp('cxh-');
  if (withAuth) fs.writeFileSync(path.join(h, 'auth.json'), JSON.stringify({ tokens: { access_token: 'tok', account_id: 'acc' } }));
  fs.writeFileSync(path.join(h, 'models_cache.json'), JSON.stringify({ client_version: '0.174.0', fetched_at: '2026-12-12T12:00:00Z', models: [{ slug: 'gpt-6.2-astra', priority: 1, visibility: 'list' }] }));
  return h;
}

test('按 codex 版本问接口：带上 client_version 和令牌，新型号（gpt-6.3-astra）出来', async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    return new Response(JSON.stringify({ models: [{ slug: 'gpt-6.2-astra', priority: 2 }, { slug: 'gpt-6.3-astra', priority: 1, display_name: 'GPT-6.3-Astra' }, { slug: 'gpt-reserve', priority: 3, visibility: 'hide' }] }), { status: 200 });
  }) as typeof fetch;
  const l = await subscriptionModels(home(), '0.177.1', f);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /codex\/models\?client_version=0\.177\.1$/);
  assert.equal(calls[0].headers.authorization, 'Bearer tok');
  assert.equal(calls[0].headers['chatgpt-account-id'], 'acc');
  assert.deepEqual(l.models.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-reserve', 'codex-image-gen']);
  assert.equal(l.models[0].name, 'GPT-6.3-Astra');
  assert.equal(l.models[2].hidden, true);
  assert.equal(l.error, undefined);
});

test('接口问不到（401 / 断网 / 没版本 / 没登录）退回读 Codex 缓存', async () => {
  const f401 = (async () => new Response('{}', { status: 401 })) as typeof fetch;
  const fErr = (async () => {
    throw new Error('fetch failed');
  }) as typeof fetch;
  let called = 0;
  const fNever = (async () => (called++, new Response('{}'))) as typeof fetch;
  for (const l of [await subscriptionModels(home(), '0.177.1', f401), await subscriptionModels(home(), '0.177.1', fErr), await subscriptionModels(home(), undefined, fNever), await subscriptionModels(home(false), '0.177.1', fNever)]) {
    assert.deepEqual(l.models.map((m) => m.id), ['gpt-6.2-astra', 'codex-image-gen']);
  }
  assert.equal(called, 0);
  assert.equal(await codexLiveModels(home(), '0.177.1', (async () => new Response(JSON.stringify({ models: [] }))) as typeof fetch), undefined);
});
