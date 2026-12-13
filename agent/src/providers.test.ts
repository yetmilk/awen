// 模型提供方检测、OpenAI 联网调研（假的 fetch）：npx tsx --test src/providers.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import { claudeReady, openAiAuth, providerInfos } from './providers';
import { Research, outputText } from './research';
import type { AgentToRelay } from '../../shared/protocol';

const base = (extra: Partial<AgentConfig> = {}): AgentConfig => ({ relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [], ...extra });
const emptyHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'));
// 不读这台电脑真实的 ~/.errand/secrets
process.env.ERRAND_SECRETS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-'));

test('只有 Claude（默认）：上报一家，能调研', () => {
  const ps = providerInfos(base({ openai: { codexHome: emptyHome() } }), undefined, {});
  assert.deepEqual(ps.map((p) => [p.id, p.ready, p.canResearch]), [['claude', true, true]]);
});

test('Claude 账号都退出了：不能用；config 关掉 Claude 就不上报', () => {
  const info = { active: 'default', profiles: [{ id: 'default', label: '主账号', auth: 'signed_out' as const }] };
  assert.equal(claudeReady(base(), info), false);
  assert.equal(providerInfos(base({ openai: { codexHome: emptyHome() } }), info, {})[0].ready, false);
  assert.deepEqual(providerInfos(base({ claude: false, openai: { codexHome: emptyHome() } }), undefined, {}), []);
});

test('OpenAI：API Key（config 或环境变量）能调研；只有 ChatGPT 账号登录的能用但不能调研；disabled 当没配', () => {
  const home = emptyHome();
  let ps = providerInfos(base({ openai: { apiKey: 'sk-1', codexHome: home } }), undefined, {}, {}, undefined);
  assert.deepEqual(ps.find((p) => p.id === 'openai'), { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'api_key', canResearch: true, canImage: true, note: 'API Key …sk-1' });
  assert.equal(openAiAuth(base({ openai: { codexHome: home } }), { OPENAI_API_KEY: 'sk-env' }, undefined).apiKey, 'sk-env');
  assert.deepEqual(openAiAuth(base({ openai: { apiKey: 'sk-conf', codexHome: home } }), {}, 'sk-saved').keyFrom, 'secrets', '手机上填的优先');
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'a', refresh_token: 'r' } }));
  ps = providerInfos(base({ openai: { codexHome: home } }), undefined, {}, {}, undefined);
  const o = ps.find((p) => p.id === 'openai')!;
  assert.equal(o.auth, 'subscription');
  assert.equal(o.canResearch, false);
  assert.match(o.note!, /ChatGPT 账号已登录.*API Key/);
  assert.equal(providerInfos(base({ openai: { codexHome: home, disabled: true } }), undefined, {}, {}, undefined).length, 1);
});

test('Responses API 的输出文字', () => {
  assert.equal(outputText({ output_text: 'a' }), 'a');
  assert.equal(outputText({ output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: '{"x":1}' }] }] }), '{"x":1}');
  assert.equal(outputText({}), '');
});

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit }[] = []) {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

test('OpenAI 调研：带 web_search 和结构化输出，结果整理后交回；进度 search → write', async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  const answer = { summary: '总结', recs: [{ role: 'art', model: 'gpt-image-2', reason: '文生图榜第一', confidence: 'high', sources: [{ title: 'arena', url: 'https://arena.ai', date: '2026-12' }] }, { role: 'code', model: 'bad', reason: '', confidence: 'low', sources: [] }] };
  const sent: AgentToRelay[] = [];
  const r = new Research(base({ openai: { apiKey: 'sk-1', codexHome: emptyHome(), researchModel: 'gpt-test' } }), {} as never, (m) => sent.push(m), fakeFetch(200, { model: 'gpt-test-2026', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }] }, seen));
  r.onMessage({ t: 'research_run', reqId: 'r1', provider: 'openai', providers: ['claude', 'openai'], today: '2026-12-12', lists: [{ provider: 'openai', source: 'openai_api', at: 1, models: [{ id: 'gpt-image-2', kind: 'image' }, { id: 'gpt-6.2-sol', kind: 'text' }] }] });
  for (let i = 0; i < 50 && !sent.some((m) => m.t === 'research_done'); i++) await new Promise((x) => setTimeout(x, 10));
  const body = JSON.parse(String(seen[0].init!.body));
  assert.equal(seen[0].url, 'https://api.openai.com/v1/responses');
  assert.equal((seen[0].init!.headers as Record<string, string>).authorization, 'Bearer sk-1');
  assert.equal(body.model, 'gpt-test');
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal(body.text.format.type, 'json_schema');
  assert.match(body.input, /2026-12-12/);
  assert.deepEqual(sent.filter((m) => m.t === 'research_progress').map((m) => (m as { step: string }).step), ['search', 'write']);
  const done = sent.find((m) => m.t === 'research_done') as Extract<AgentToRelay, { t: 'research_done' }>;
  assert.equal(done.ok, true);
  assert.equal(done.model, 'gpt-test-2026');
  assert.deepEqual(done.output!.recs.map((x) => x.role), ['art']);
  assert.equal(r.busy, false);
});

test('OpenAI 调研失败：没 Key / 接口报错 / 格式不对都报原因', async () => {
  const run = async (cfg: AgentConfig, f: typeof fetch) => {
    const sent: AgentToRelay[] = [];
    const r = new Research(cfg, {} as never, (m) => sent.push(m), f);
    r.onMessage({ t: 'research_run', reqId: 'r', provider: 'openai', providers: ['openai'], today: '2026-12-12' });
    for (let i = 0; i < 50 && !sent.some((m) => m.t === 'research_done'); i++) await new Promise((x) => setTimeout(x, 10));
    return sent.find((m) => m.t === 'research_done') as Extract<AgentToRelay, { t: 'research_done' }>;
  };
  const home = emptyHome();
  const prev = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    assert.match((await run(base({ openai: { codexHome: home } }), fakeFetch(200, {}))).error!, /API Key/);
  } finally {
    if (prev !== undefined) process.env.OPENAI_API_KEY = prev;
  }
  assert.match((await run(base({ openai: { apiKey: 'k', codexHome: home } }), fakeFetch(401, { error: { message: 'bad key' } }))).error!, /401.*bad key/);
  assert.match((await run(base({ openai: { apiKey: 'k', codexHome: home } }), fakeFetch(200, { output_text: 'not json' }))).error!, /格式/);
  assert.match((await run(base({ openai: { apiKey: 'k', codexHome: home } }), fakeFetch(200, { output_text: '{"recs":[]}' }))).error!, /没有交回有效/);
});
