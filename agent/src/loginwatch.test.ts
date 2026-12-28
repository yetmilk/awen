// 外部重新登录后自动刷新。npx tsx --test src/loginwatch.test.ts（在 agent 目录下）。只用临时目录和假命令行，不碰真实登录
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentConfig } from './config';
import type { ClaudeAccounts as Accounts } from './accounts';
import type { LoginChange, LoginMark } from './loginwatch';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'loginwatch-'));
// 先隔离目录再加载：不碰真实的数据目录、家目录和登录
process.env.ERRAND_SECRETS_DIR = tmp();
process.env.HOME = process.env.USERPROFILE = tmp();
delete process.env.OPENAI_API_KEY;
const { ClaudeAccounts } = await import('./accounts');
const { OpenAiConnect } = await import('./connect');
const { setGeminiLoginCache } = await import('./gemini');
const { LOGIN_WATCH, LoginWatch, claudeMark, codexMark, keychainCred, loginDiff } = await import('./loginwatch');
const { providerInfos } = await import('./providers');
const put = (f: string, v: unknown) => fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v));

test('Claude 指纹：换号、同号重登分得清；无关改动不算；读到一半不算退出', async () => {
  const d = tmp();
  let stamp = '1', asked = '';
  const mark = () => claudeMark(d, 'darwin', async (s) => ((asked = s), stamp));
  const none = await mark();
  assert.match(asked, /^Claude Code-credentials-[0-9a-f]{8}$/);
  put(path.join(d, '.claude.json'), { oauthAccount: { accountUuid: 'a' }, n: 1 });
  const a = await mark();
  assert.equal(loginDiff(none, a), 'who');
  put(path.join(d, '.claude.json'), { oauthAccount: { accountUuid: 'a' }, n: 2 });
  assert.equal(loginDiff(a, await mark()), undefined);
  stamp = '2';
  assert.equal(loginDiff(a, await mark()), 'cred');
  put(path.join(d, '.claude.json'), { oauthAccount: { accountUuid: 'b' } });
  assert.equal(loginDiff(a, await mark()), 'who');
  put(path.join(d, '.claude.json'), '{"oauthAcc');
  await assert.rejects(mark());
});

test('钥匙串：没改过不读内容；只有 MCP 令牌变了不算重新登录', async () => {
  let stamp = '1', token = 'a', mcp = 1, reads = 0;
  const cred = () => keychainCred('svc-test', async () => stamp, async () => (reads++, JSON.stringify({ claudeAiOauth: { accessToken: token }, mcpOAuth: mcp })));
  const a = await cred(); await cred(); assert.equal(reads, 1);
  stamp = '2'; mcp = 2; assert.equal(await cred(), a); assert.equal(reads, 2);
  stamp = '3'; token = 'b'; assert.notEqual(await cred(), a);
});

test('Codex 团队版同一个工作区换人也算换号', () => {
  const d = tmp();
  const as = (sub: string) => { put(path.join(d, 'auth.json'), { tokens: { access_token: 'x' + sub, account_id: 'team', id_token: `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s` } }); return codexMark(d); };
  assert.equal(loginDiff(as('u1'), as('u2')), 'who');
});

test('盯着：第一次只记；变了才查；没查成下次接着查；令牌连着变不转圈；到点兜底', async () => {
  let now = 0, m: LoginMark | Error = { who: 'a', cred: '1' }, ok = true;
  const got: (LoginChange | undefined)[] = [];
  const w = new LoginWatch(() => [{ key: 'x', mark: () => { if (m instanceof Error) throw m; return m; }, check: async (c) => (got.push(c), ok), every: () => LOGIN_WATCH.recheckMs }], () => now);
  const tick = async () => { now += 60_000; await w.tick(); };
  await tick(); await tick(); assert.deepEqual(got, []);
  m = new Error('读到一半'); await tick(); assert.deepEqual(got, []);
  m = { who: 'b', cred: '2' }; ok = false; await tick(); ok = true; await tick(); await tick();
  assert.deepEqual(got.splice(0), ['who', 'who']);
  m = { who: 'b', cred: '3' }; await tick(); m = { who: 'b', cred: '4' }; await tick(); assert.deepEqual(got, ['cred']);
  await tick(); await tick(); assert.deepEqual(got.splice(0), ['cred', 'cred']);
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(got, [undefined]);
});

const signal = new AbortController().signal;
const failWith = (ca: Accounts, error: string) => assert.rejects(ca.run('opus', signal, async (_a, t) => { t.observe({ type: 'assistant', error } as any); throw new Error('x'); }));

test('Claude：未登录 → 外部登录后变已登录；没变化不上报；没回应不改状态', async () => {
  let n = 0, status: any = { auth: 'signed_out' };
  const ca = new ClaudeAccounts({ projects: [] } as unknown as AgentConfig, () => n++);
  (ca as any).auth = { status: async () => status };
  assert.equal(await ca.recheck('default'), true); assert.equal(n, 1);
  await ca.recheck('default'); assert.equal(n, 1, '没变化不上报');
  status = undefined; assert.equal(await ca.recheck('default', 'who'), false); assert.equal(ca.info().profiles[0].auth, 'signed_out');
  status = { auth: 'signed_in', identity: 'ne…@example.com' };
  assert.equal(await ca.recheck('default', 'who'), true);
  const p = ca.info().profiles[0];
  assert.equal(p.auth, 'signed_in'); assert.ok(p.switchedAt && p.loginOkAt); assert.equal(n, 2);
});

test('Claude：跑活报过登录失效，凭据没变不解除，变了马上解除；旧号的限额换号才清，会话进程跟着清', async () => {
  const mk = () => { const c = new ClaudeAccounts({ projects: [] } as unknown as AgentConfig); (c as any).auth = { status: async () => ({ auth: 'signed_in' }) }; return c; };
  const ca = mk();
  await failWith(ca, 'authentication_failed');
  await ca.recheck('default'); assert.ok(ca.info().profiles[0].loginFailedAt, '命令行说已登录不算数');
  await ca.recheck('default', 'cred'); assert.equal(ca.info().profiles[0].auth, 'signed_in');
  assert.equal(await ca.run('opus', signal, async () => 'ok'), 'ok', '不用等冷却');
  const host = mk(); host.syncProfiles(ca.info());
  await failWith(ca, 'rate_limit'); await failWith(host, 'rate_limit');
  await ca.recheck('default', 'cred'); host.syncProfiles(ca.info());
  assert.ok(ca.info().profiles[0].limitedUntil); assert.ok(host.info().profiles[0].limitedUntil, '续期不清限额');
  await ca.recheck('default', 'who'); host.syncProfiles(ca.info());
  assert.equal(ca.info().profiles[0].limitedUntil, undefined); assert.equal(host.info().profiles[0].limitedUntil, undefined);
});

/** 假命令行：输出写在 dir 下的文件里 */
function setup() {
  const dir = tmp();
  const cli = path.join(dir, 'cli.mjs');
  put(cli, `import fs from 'node:fs';const a=process.argv.slice(2).join(' ');const f=${JSON.stringify(dir)}+'/who';
if(a==='--version')console.log('1.0.0');
else if(a==='login --status'){if(!fs.existsSync(f))process.exit(1);console.log('Signed in as '+fs.readFileSync(f,'utf8'));}
else if(a==='models')console.log('gemini-4-neon-high  Neon');
else if(a==='usage --json')console.log(JSON.stringify({quotas:[{model:'gemini-4-neon-high',remaining_percent:50}]}));
else process.exit(1);`);
  const cfg = { projects: [], claude: false, openai: { codexHome: dir, codexPath: cli }, gemini: { path: cli } } as unknown as AgentConfig;
  const c = new OpenAiConnect(cfg, { active: { id: 'default' } } as never, () => {}, () => {}, (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch);
  const infos = () => providerInfos(cfg, undefined, {}, c.models(), undefined, { quota: c.geminiQuota() }, undefined, c.loginAt);
  const target = (key: string) => c.loginTargets().find((t) => t.key === key)!;
  return { dir, c, infos, target };
}

test('Codex：外部登录后状态和型号一起出来，换号再刷新，退出就没了', async () => {
  const { dir, c, infos, target } = setup();
  setGeminiLoginCache({ loggedIn: false });
  await c.refreshState(); await c.refreshModels();
  assert.deepEqual(infos(), []);
  const none = codexMark(dir);
  put(path.join(dir, 'models_cache.json'), { models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] });
  put(path.join(dir, 'auth.json'), { tokens: { access_token: 'x', account_id: '1' } });
  const one = codexMark(dir);
  assert.equal(loginDiff(none, one), 'who');
  await target('openai').check('who');
  const p = infos()[0];
  assert.equal(p.id, 'openai'); assert.ok(p.loginAt); assert.ok(p.models![0].models.some((m) => m.id === 'gpt-6.2-sol')); assert.equal(c.state.chatgpt, true);
  put(path.join(dir, 'auth.json'), { tokens: { access_token: 'y', account_id: '1' } }); assert.equal(loginDiff(one, codexMark(dir)), 'cred');
  put(path.join(dir, 'auth.json'), { tokens: { access_token: 'y', account_id: '2' } }); assert.equal(loginDiff(one, codexMark(dir)), 'who');
  fs.rmSync(path.join(dir, 'auth.json'));
  await target('openai').check('who');
  assert.deepEqual(infos(), []); assert.equal(c.state.chatgpt, false);
});

test('Gemini：没登录每 3 分钟复查；外部登录、换号自动刷新；偶尔一次查不到不算退出', async () => {
  const { dir, c, infos, target } = setup();
  setGeminiLoginCache({ loggedIn: false });
  assert.equal(target('google').every!(), LOGIN_WATCH.downMs);
  put(path.join(dir, 'who'), 'a@example.com');
  await target('google').check();
  let p = infos()[0];
  assert.equal(p.id, 'google'); assert.ok(p.loginAt); assert.equal(p.models![0].models[0].id, 'gemini-4-neon-high'); assert.equal(p.quota!.buckets.length, 1);
  assert.equal(c.state.gemini!.loggedIn, true); assert.equal(target('google').every!(), LOGIN_WATCH.recheckMs);
  put(path.join(dir, 'who'), 'b@example.com');
  await target('google').check();
  assert.match(infos()[0].note!, /b@example\.com/);
  put(path.join(dir, 'who'), 'c@example.com'); await c.refreshModels(); // 重连 / 手动刷新先更新了缓存，照样报换过登录
  const at = c.loginAt.google!; await new Promise((r) => setTimeout(r, 5)); await target('google').check(); assert.ok(c.loginAt.google! > at);
  fs.rmSync(path.join(dir, 'who'));
  await target('google').check(); p = infos()[0]; assert.equal(p?.id, 'google', '第一次先不信'); assert.equal(target('google').every!(), LOGIN_WATCH.downMs);
  await target('google').check(); assert.deepEqual(infos(), []); assert.equal(c.state.gemini!.loggedIn, false);
});
