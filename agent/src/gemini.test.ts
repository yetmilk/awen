// Gemini 接入（Antigravity CLI，命令 agy）：npx tsx --test src/gemini.test.ts（在 agent 目录下）
// 用假的 agy 命令（照 --output-format stream-json 的事件格式输出，格式按 1.5.31 实测）、假的伪终端，不花钱、不用真账号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';
import { providerOf, usable, modelChoices } from '../../shared/routing';
import { cleanGeminiQuota, cleanGeminiState } from '../../shared/gemini';
import { ARGV_PROMPT_MAX, geminiArgs, geminiError, geminiTool, isGeminiModel, mapGeminiEvent, newGeminiState, runGeminiTurn } from './geminirun';
import { agyLoginError, checkGeminiLogin, geminiAccount, geminiLoggedIn, parseGeminiAuthUrl, parseGeminiModels, startGeminiLogin } from './gemini';
import { fetchGeminiQuota, parseAgyUsage } from './geminiquota';
import type { AgentConfig } from './config';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const cfg: AgentConfig = { relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [] };

/** 假的 agy：记下参数和输入，按 stream-json 吐事件。mode：done 正常交 JSON；plain 只说话不交 JSON（第二次再交）；fail 报额度错；nosession 续聊失败；login 没登录 */
function fakeGemini(mode: 'done' | 'quota' | 'plain' | 'fail' | 'nosession' | 'login' | 'delivery' = 'done') {
  const dir = tmp('fakeagy-');
  const f = path.join(dir, 'agy.mjs');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(
    f,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const p = args.find((a) => a.startsWith('-p='));
  const prompt = p && p.length > 3 ? p.slice(3) : input ? JSON.parse(input).message.content : '';
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: args.map((a) => (a.startsWith('-p=') ? '-p=' : a)), prompt, stdin: !!input }) + '\\n');
  const n = fs.readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length;
  const mode = ${JSON.stringify(mode)};
  if (mode === 'login') { process.stdout.write('Authentication required. Please visit the URL to log in:\\n  https://accounts.google.com/o/oauth2/auth?x=1\\n'); setInterval(() => {}, 1000); return; }
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const r = args.indexOf('--conversation');
  const cid = r >= 0 ? args[r + 1] : 'conv-1';
  if (mode === 'nosession' && r >= 0 && n === 1) { out({ event: 'result', result: { conversation_id: cid, status: 'ERROR', response: '', error: 'conversation "' + cid + '" not found' } }); process.stderr.write('error: conversation "' + cid + '" not found'); process.exit(1); }
  const step = (o) => out({ event: 'step_update', step_update: { conversation_id: cid, ...o } });
  out({ event: 'init', conversation_id: cid, init: { model: args[args.indexOf('--model') + 1], cwd: process.cwd(), tools: ['run_command'] } });
  step({ step_index: 0, state: 'DONE', step_type: 'user_input' });
  step({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '先跑' });
  step({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '一下测试\\n' });
  step({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' } } });
  step({ step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' }, output: 'ok 3 passed' } });
  step({ step_index: 3, state: 'ACTIVE', step_type: 'tool', tool_name: 'edit_file', tool_info: { name: 'edit_file', parameters: { Path: 'src/a.ts' } } });
  step({ step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'edit_file', tool_info: { name: 'edit_file', parameters: { Path: 'src/a.ts' }, output: '' } });
  const usage = { input_tokens: 10, output_tokens: 5, thinking_tokens: 2, cache_read_tokens: 2, total_tokens: 15 };
  if (mode === 'fail') { out({ event: 'result', result: { conversation_id: cid, status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: Model quota reached', usage } }); process.exit(1); }
  const json = JSON.stringify({ status: 'done', message: '改好了 a.ts', goal_done: false, waiting_for: null, options: [], tests: '3 通过', commit: null, deliverables: mode === 'delivery' ? ['missing.pptx'] : [], handoff: false, endpoint: null, remember: [] });
  const text = mode === 'quota' ? '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 45m7s.' : mode === 'plain' && n === 1 ? '都改好了。' : json;
  step({ step_index: 4, state: 'ACTIVE', step_type: 'agent_response', text_delta: text.slice(0, 10) });
  step({ step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: text.slice(10) + '\\n' });
  out({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: '先跑一下测试\\n' + text + '\\n', usage } });
});
`,
  );
  return { cmd: { cmd: process.execPath, pre: [f] }, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

function turn(cmd: { cmd: string; pre: string[] }, extra: Partial<Parameters<typeof runGeminiTurn>[0]> = {}) {
  const events: SessionEventBody[] = [];
  return { events, run: () => runGeminiTurn({ cfg, cwd: tmp('gwork-'), model: 'gemini-4-carbon-high', prompt: '修一下 a.ts', signal: new AbortController().signal, emit: (e) => events.push(e), cmd, ...extra }) };
}

test('Gemini 型号认成 google，事项和 Awen 都能用，不出图', () => {
  assert.equal(providerOf('gemini-3.1-pro-preview'), 'google');
  assert.equal(providerOf('gemma-3-27b'), 'google');
  assert.equal(providerOf('gpt-6.2'), 'openai');
  assert.equal(providerOf('claude-opus-5-5'), 'claude');
  assert.ok(isGeminiModel('gemini-3.5-flash'));
  assert.ok(!isGeminiModel('gpt-6.2'));
  const av = { providers: ['claude', 'google'] as const, lists: [{ provider: 'google' as const, source: 'gemini_cli' as const, at: 1, models: [{ id: 'gemini-3.5-flash', kind: 'text' as const }] }] };
  assert.ok(usable({ ...av, providers: [...av.providers] }, 'code', 'gemini-3.5-flash'));
  assert.ok(usable({ ...av, providers: [...av.providers] }, 'lead', 'gemini-3.5-flash'));
  assert.ok(usable({ ...av, providers: [...av.providers] }, 'secretary', 'gemini-3.5-flash'), 'Awen 聊天也能用 Gemini 跑（leadgemini.ts）');
  assert.ok(modelChoices('light', { ...av, providers: [...av.providers] }).includes('gemini-3.5-flash'));
  assert.ok(!usable({ ...av, providers: [...av.providers] }, 'art', 'gemini-3.5-flash'));
});

test('Gemini 4（Carbon / Neon）的原始 ID 也认成 Gemini', () => {
  for (const id of ['gemini-4-carbon-high', 'gemini-4-neon-xhigh', 'gemini-pro-orchestrator-neon']) {
    assert.equal(providerOf(id), 'google');
    assert.ok(isGeminiModel(id));
  }
});

test('参数：stream-json、跳过确认、不展开斜杠命令；只读用 --settings 而不是 plan；续聊带 --conversation；提示太长走 stdin', () => {
  assert.deepEqual(geminiArgs({ model: 'gemini-4-carbon-high' }, 'hi'), { args: ['-p=hi', '--output-format', 'stream-json', '--model', 'gemini-4-carbon-high', '--disable-slash-commands', '--dangerously-skip-permissions'] });
  const ro = geminiArgs({ model: 'm', readOnly: true, resume: 's1', addDir: '/tmp/ro' }, 'x').args;
  assert.ok(!ro.includes('--dangerously-skip-permissions'));
  assert.ok(!ro.includes('--mode'));
  const si = ro.indexOf('--settings');
  assert.ok(si >= 0);
  const parsed = JSON.parse(ro[si + 1]!);
  assert.deepEqual(parsed.permissions.allow, ['read_file(*)', 'command(*)', 'read_url(*)', 'mcp(errand/*)']);
  assert.deepEqual(parsed.permissions.deny, ['write_file(*)']);
  assert.deepEqual(ro.slice(-4), ['--add-dir', '/tmp/ro', '--conversation', 's1']);
  const long = geminiArgs({ model: 'm' }, 'x'.repeat(ARGV_PROMPT_MAX + 1));
  assert.equal(long.args[0], '-p=');
  assert.ok(long.args.includes('--input-format'));
  assert.equal(JSON.parse(long.stdin!).message.content.length, ARGV_PROMPT_MAX + 1);
});

test('工具名换成时间线上的名字（agy 1.5.31 的工具名）', () => {
  assert.deepEqual(geminiTool('run_command', { CommandLine: 'ls' }), { name: 'Bash', input: { command: 'ls' } });
  assert.deepEqual(geminiTool('write_file', { Path: 'a' }), { name: 'Write', input: { file_path: 'a' } });
  assert.deepEqual(geminiTool('edit_file', { Path: 'b' }), { name: 'Edit', input: { file_path: 'b' } });
  assert.deepEqual(geminiTool('read_file', { Path: 'c' }), { name: 'Read', input: { file_path: 'c' } });
  assert.equal(geminiTool('search_web', { query: 'x' }).name, 'WebSearch');
  assert.equal(geminiTool('mcp_x', {}).name, 'mcp_x');
});

test('事件映射：分段的回复拼起来；工具步骤开始 / 结束各一条', () => {
  const ev: SessionEventBody[] = [];
  const st = newGeminiState();
  for (const e of [
    { event: 'init', conversation_id: 's', init: { model: 'gemini-4-neon-high' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'a' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'b' } },
    { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'f' } } } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'f' }, error: { type: 'x', message: 'no' } } } },
    { event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '整段' } },
    { event: 'result', result: { conversation_id: 's', status: 'SUCCESS', response: 'ab\n整段', usage: { input_tokens: 3, output_tokens: 5, thinking_tokens: 1, cache_read_tokens: 1 } } },
  ]) mapGeminiEvent(e, 'gemini-4-neon-high', (x) => ev.push(x), st);
  assert.deepEqual(ev.map((e) => e.kind), ['init', 'text', 'tool', 'tool_result', 'text']);
  assert.equal((ev[1] as any).text, 'ab');
  assert.equal((ev[2] as any).name, 'Read');
  assert.equal((ev[3] as any).ok, false);
  assert.equal((ev[0] as any).claudeAccountId, 'gemini');
  assert.equal(st.last, '整段', 'result.response 是整轮拼起来的，结论取最后一段');
  assert.deepEqual(st.usage, { input_tokens: 3, cached_input_tokens: 1, output_tokens: 5 });
  // DONE 带整段（以已收的开头）时不重复
  const st2 = newGeminiState();
  const ev2: SessionEventBody[] = [];
  mapGeminiEvent({ event: 'step_update', step_update: { step_index: 0, state: 'ACTIVE', step_type: 'agent_response', text_delta: '你好' } }, 'm', (x) => ev2.push(x), st2);
  mapGeminiEvent({ event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'agent_response', text_delta: '你好呀' } }, 'm', (x) => ev2.push(x), st2);
  assert.equal((ev2[0] as any).text, '你好呀');
});

test('跑一轮：时间线、结论、用量；提示词带格式说明', async () => {
  const g = fakeGemini();
  const t = turn(g.cmd, { note: '\n- 项目规则：先跑测试' });
  assert.equal(await t.run(), 'idle');
  const kinds = t.events.map((e) => e.kind);
  assert.deepEqual(kinds, ['init', 'text', 'tool', 'tool_result', 'tool', 'tool_result', 'report', 'result']);
  const report = t.events.find((e) => e.kind === 'report') as any;
  assert.equal(report.status, 'done');
  assert.equal(report.text, '改好了 a.ts');
  assert.equal(report.tests, '3 通过');
  const result = t.events.find((e) => e.kind === 'result') as any;
  assert.deepEqual(result.usage, { input: 10, cached: 2, output: 5 });
  assert.equal(result.model, 'gemini-4-carbon-high');
  const call = g.calls()[0];
  assert.match(call.prompt, /只输出一个 JSON 对象/);
  assert.match(call.prompt, /项目规则：先跑测试/);
  assert.match(call.prompt, /修一下 a\.ts$/);
  assert.ok(!call.args.includes('--conversation'));
  assert.ok(call.args.includes('--dangerously-skip-permissions'));
});

test('续聊：带 --conversation，不再重复格式说明', async () => {
  const g = fakeGemini();
  const t = turn(g.cmd, { resume: 'conv-9' });
  assert.equal(await t.run(), 'idle');
  const call = g.calls()[0];
  assert.deepEqual(call.args.slice(-2), ['--conversation', 'conv-9']);
  assert.equal(call.prompt, '修一下 a.ts');
  assert.equal((t.events[0] as any).claudeSessionId, 'conv-9');
});

test('续聊接不上：带近期记录重开', async () => {
  const g = fakeGemini('nosession');
  const t = turn(g.cmd, { resume: 'gone', history: '[{"role":"user","text":"上次的话"}]' });
  assert.equal(await t.run(), 'idle');
  const calls = g.calls();
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].args.includes('--conversation'));
  assert.match(calls[1].prompt, /上次的话/);
  assert.ok(t.events.some((e) => e.kind === 'notice' && /重开/.test((e as any).text)));
  assert.equal((t.events.find((e) => e.kind === 'init') as any).claudeSessionId, 'conv-1');
});

test('没按格式交结论：同一会话追问一次', async () => {
  const g = fakeGemini('plain');
  const t = turn(g.cmd);
  assert.equal(await t.run(), 'idle');
  const calls = g.calls();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args.slice(-2), ['--conversation', 'conv-1']);
  assert.match(calls[1].prompt, /只输出那个 JSON/);
  assert.ok(t.events.some((e) => e.kind === 'report'));
  assert.ok(t.events.some((e) => e.kind === 'text' && (e as any).text === '都改好了。'));
});

test('#426 成功退出但最终文本提示额度耗尽，不追问格式、不计成功', async () => {
  const g = fakeGemini('quota');
  const t = turn(g.cmd);
  const start = Date.now();
  assert.equal(await t.run(), 'error');
  assert.equal(g.calls().length, 1);
  const intr = t.events.find(e => e.kind === 'interrupt');
  assert.ok(intr?.reason === 'quota' && intr.until && intr.until >= start + 2707000 && intr.until <= Date.now() + 2707000);
  assert.equal(t.events.find(e => e.kind === 'result')?.ok, false);
  assert.ok(!t.events.some(e => e.kind === 'report'));
});

test('额度用完：报错说清楚', async () => {
  const g = fakeGemini('fail');
  const t = turn(g.cmd);
  assert.equal(await t.run(), 'error');
  const err = t.events.find((e) => e.kind === 'error') as any;
  assert.match(err.message, /Gemini 额度或请求频率已达上限/);
  assert.match(geminiError('Authentication required'), /Gemini 登录失效/);
});

test('没登录：agy 打出登录网址就结束这一轮，不干等', async () => {
  const g = fakeGemini('login');
  const t = turn(g.cmd);
  const started = Date.now();
  assert.equal(await t.run(), 'error');
  assert.ok(Date.now() - started < 10_000);
  assert.match((t.events.find((e) => e.kind === 'error') as any).message, /Gemini 登录失效/);
});

test('提示很长：从 stdin 交', async () => {
  const g = fakeGemini();
  const t = turn(g.cmd, { prompt: '长'.repeat(ARGV_PROMPT_MAX + 10) });
  assert.equal(await t.run(), 'idle');
  const call = g.calls()[0];
  assert.equal(call.stdin, true);
  assert.ok(call.prompt.endsWith('长长长'));
});

test('没装 Antigravity CLI：直接报错', async () => {
  await assert.rejects(runGeminiTurn({ cfg: { ...cfg, gemini: { path: '/nope/agy' } }, cwd: tmp('g-'), model: 'gemini-4-carbon-high', prompt: 'x', signal: new AbortController().signal, emit: () => {} }), /没装 Antigravity CLI/);
});

test('agy models：一行一个“原始 ID<Tab>显示名”，只留 gemini- 开头的', () => {
  const out = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-high\tGemini 4 Carbon (High)\ngemini-4-carbon-low\tGemini 4 Carbon (Low)\nclaude-sonnet-5-5\tClaude Sonnet 5.5\ngemini-4-carbon-low\tdup\n';
  assert.deepEqual(parseGeminiModels(out), [
    { id: 'gemini-4-neon-high', kind: 'text', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-carbon-high', kind: 'text', name: 'Gemini 4 Carbon (High)' },
    { id: 'gemini-4-carbon-low', kind: 'text', name: 'Gemini 4 Carbon (Low)' },
  ]);
  assert.deepEqual(parseGeminiModels('Error: Please sign in to view available models.'), []);
});

/** 假的 agy 子命令：login --status / models */
function fakeAgyCli(o: { loggedIn: boolean; account?: string }) {
  const f = path.join(tmp('fakeagycli-'), 'agy.mjs');
  fs.writeFileSync(f, `const a = process.argv.slice(2).join(' ');
if (a === 'login --status') { if (${o.loggedIn}) { console.log(${JSON.stringify(o.account ? `Signed in as ${o.account}` : 'Signed in')}); process.exit(0); } console.error("Error: not signed in; run 'agy login' to sign in"); process.exit(1); }
if (a === 'usage --json') { if (!${o.loggedIn}) { console.error('Error: Please sign in to view account usage.'); process.exit(1); } console.log(JSON.stringify({ tier: 'Google AI Pro', quotas: [{ model_group: 'Gemini 4 Neon / Carbon', limit_name: 'Five Hour Limit', remaining_percent: 40, reset_time: '2026-12-19T07:10:00Z' }, { model_group: 'Gemini 4 Neon / Carbon', limit_name: 'Weekly Limit', remaining_percent: 90 }] })); process.exit(0); }
process.exit(2);`);
  return { cmd: process.execPath, pre: [f] };
}

test('登录状态：agy login --status 的退出码，顺带记下账号', async () => {
  assert.equal(await checkGeminiLogin(fakeAgyCli({ loggedIn: true, account: 'me@example.com' })), true);
  assert.equal(geminiLoggedIn(), true);
  assert.equal(geminiAccount(), 'me@example.com');
  assert.equal(await checkGeminiLogin(fakeAgyCli({ loggedIn: false })), false);
  assert.equal(geminiAccount(), undefined);
  assert.equal(await checkGeminiLogin(undefined), false);
});

test('登录：agy login --no-browser 拿网址、写授权码，退出码 0 且 --status 认就算成功', async () => {
  const writes: string[] = [];
  let onData: (d: string) => void = () => {};
  let onExit: (e: { exitCode: number }) => void = () => {};
  let spawned: { file: string; args: string[]; env: Record<string, string> } | undefined;
  const pty = {
    spawn(file: string, args: string[], opt: any) {
      spawned = { file, args, env: opt.env };
      return { onData: (cb: any) => (onData = cb), onExit: (cb: any) => (onExit = cb), write: (d: string) => writes.push(d), kill() {} };
    },
  };
  const url = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=x.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc';
  let gotUrl = '';
  const cli = fakeAgyCli({ loggedIn: true, account: 'me@example.com' });
  const done = new Promise<string | null>((resolve) => {
    const h = startGeminiLogin(cli, (u) => (gotUrl = u), resolve, { pty });
    onData(`Open this URL in a browser to sign in with Google:\r\n\r\n  ${url}\r\n\r\nPaste the authorization code (or full callback URL) and press Enter:\r\n`);
    assert.equal(gotUrl, url);
    h.submit('4/0AbCdEfGh-ijkl');
    onExit({ exitCode: 0 });
  });
  assert.equal(await done, null);
  assert.deepEqual(spawned?.args.slice(-2), ['login', '--no-browser']);
  assert.equal(writes[0], '4/0AbCdEfGh-ijkl\r');
  assert.equal(geminiAccount(), 'me@example.com');
  assert.equal(parseGeminiAuthUrl(`\u001b[1mvisit ${url}\u001b[0m\r\n`), url);
});

test('登录：授权码不对（退出码非 0）', async () => {
  let onExit: (e: { exitCode: number }) => void = () => {};
  let onData: (d: string) => void = () => {};
  const pty = { spawn: () => ({ onData: (cb: any) => (onData = cb), onExit: (cb: any) => (onExit = cb), write() {}, kill() {} }) };
  const done = new Promise<string | null>((resolve) => {
    const h = startGeminiLogin({ cmd: 'agy', pre: [] }, () => {}, resolve, { pty });
    onData('Paste the authorization code (or full callback URL) and press Enter:\r\n');
    h.submit('4/0AbCdEfGh-ijkl');
    onData('4/0AbCdEfGh-ijkl\r\nE1219 11:49:20.946033       1 unified_oauth.go:278] unifiedOAuth: token exchange failed\r\nError: token exchange failed: oauth2: "invalid_grant" "Bad Request"\r\n');
    onExit({ exitCode: 1 });
  });
  const why = (await done)!;
  assert.match(why, /授权码不对或已过期/);
  assert.match(why, /invalid_grant/);
  assert.ok(!why.includes('4/0AbCdEfGh-ijkl'), '原因里不带授权码');
});

test('登录失败的原因：照 agy 说的给出来', () => {
  assert.match(agyLoginError('x\r\nError: oauth callback state mismatch\r\n'), /旧登录网址/);
  assert.equal(agyLoginError('4/0Abc\r\nError: Antigravity is not available for your account\r\n', '4/0Abc'), '登录没有完成，agy 报：Error: Antigravity is not available for your account');
  assert.equal(agyLoginError(''), '登录没有完成（agy 没说原因）');
  assert.match(agyLoginError('Error: Your current account is not eligible for Antigravity, because it is not currently available in your location.'), /国家 \/ 地区用不了 Antigravity[\s\S]*country-association-form/);
});

test('登录：没贴授权码就取消', async () => {
  let onExit: (e: { exitCode: number }) => void = () => {};
  const pty = { spawn: () => ({ onData() {}, onExit: (cb: any) => (onExit = cb), write() {}, kill: () => onExit({ exitCode: 1 }) }) };
  const done = new Promise<string | null>((resolve) => startGeminiLogin({ cmd: 'agy', pre: [] }, () => {}, resolve, { pty }).cancel());
  assert.equal(await done, '已取消');
});

test('额度：agy usage --json，按型号组和限额各一条', async () => {
  const q = await fetchGeminiQuota(fakeAgyCli({ loggedIn: true }));
  assert.equal(q.tier, 'Google AI Pro');
  assert.deepEqual(q.buckets, [
    { model: 'Gemini 4 Neon / Carbon · Five Hour Limit', remaining: 0.4, resetsAt: Date.parse('2026-12-19T07:10:00Z') },
    { model: 'Gemini 4 Neon / Carbon · Weekly Limit', remaining: 0.9 },
  ]);
  assert.equal(q.error, undefined);
});

test('额度：别的写法也认（剩余比例、剩余 / 上限），认不出来写进 error', async () => {
  assert.deepEqual(parseAgyUsage({ buckets: [{ modelId: 'gemini-4-carbon-high', remainingFraction: 0.18, resetTime: '2026-12-19T07:10:00Z' }] }).buckets, [{ model: 'gemini-4-carbon-high', remaining: 0.18, resetsAt: Date.parse('2026-12-19T07:10:00Z') }]);
  assert.deepEqual(parseAgyUsage({ limits: [{ name: 'Gemini 4 Neon', remaining: 30, limit: 120 }] }).buckets, [{ model: 'Gemini 4 Neon', remaining: 0.25 }]);
  assert.deepEqual(parseAgyUsage({ hello: 'world' }).buckets, []);
  assert.match((await fetchGeminiQuota(fakeAgyCli({ loggedIn: false }) as any)).error ?? '', /查不到额度/);
  assert.match((await fetchGeminiQuota(undefined)).error ?? '', /没装/);
});

test('relay 收到的状态、额度整理一遍', () => {
  assert.deepEqual(cleanGeminiQuota({ at: 5, tier: 'Google AI Pro', buckets: [{ model: 'gemini-3.5-flash', remaining: 2 }, { model: '' }] }), { at: 5, tier: 'Google AI Pro', buckets: [{ model: 'gemini-3.5-flash', remaining: 1 }] });
  const st = cleanGeminiState({ installed: true, loggedIn: false, login: { phase: 'url', url: 'https://evil.example/x' } });
  assert.deepEqual(st?.login, { phase: 'url' }, '只认 accounts.google.com 的网址');
});

test('Gemini 交付全被拦时也要发回校验结果', async () => {
  const { prepareDeliverables } = await import('./deliver');
  const cwd = tmp('gemini-delivery-');
  const t = turn(fakeGemini('delivery').cmd, { cwd, deliver: reqs => prepareDeliverables(cwd, 'gemini', reqs) });
  await t.run();
  const event = t.events.find(e => e.kind === 'deliver');
  assert.deepEqual(event?.items, []);
  assert.match(event?.errors?.[0] ?? '', /missing.pptx：文件不存在/);
});
