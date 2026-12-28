import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import type { ClaudeAccounts } from './accounts';
import type { PeerAgentMessage, PeerAwenRun } from '../../shared/collaboration';
import { peerModel } from './peer-model';
import { PEER_AWEN_NOTE, peerAwenCall, peerAwenPrompt, peerAwenSpec } from './peer-awen';
import { PeerAgent } from './collaboration';
import { PeerFail } from './peer-gemini';
import { fenceTag } from '../../shared/fence';

// 别人的 Awen 借这台电脑跑一轮：提示和工具跟本机 Awen 同一份、隔离照协作（只订阅、空目录、只放行 errand 工具）、报错脱敏

test('工具：聊天轮是 Awen 自己那套（没说“记住”就没有 remember），只读判断和回看规矩没有工具；整理和提取记忆不借', () => {
  const user = peerAwenSpec({ trigger: 'user' });
  const names = user.tools.map((t) => t.name);
  assert.ok(names.includes('post_message') && names.includes('create_task') && names.includes('list_tasks'), names.join(','));
  assert.ok(!names.includes('remember') && !names.includes('edit_rule'));
  for (const n of names) assert.ok(!['read_file', 'list_files', 'apply_patch', 'run_test', 'submit_memory', 'submit_prefs'].includes(n), n);
  assert.ok(peerAwenSpec({ trigger: 'user', remember: true }).tools.some((t) => t.name === 'remember'));
  assert.ok(peerAwenSpec({ trigger: 'user', remember: true }).tools.some((t) => t.name === 'edit_rule'));
  for (const trigger of ['manager', 'accept', 'voice', 'habits'] as const) assert.deepEqual(peerAwenSpec({ trigger }).tools, []);
  for (const trigger of ['consolidate', 'extract', 'delegate'] as const) assert.throws(() => peerAwenSpec({ trigger }), PeerFail);
  assert.ok(user.system.includes(PEER_AWEN_NOTE) && user.claudeSystem.includes(PEER_AWEN_NOTE));
  assert.match(user.claudeSystem, /mcp__errand__post_message/);
  assert.match(PEER_AWEN_NOTE, /禁止使用本机的文件、命令、网络/);
  assert.equal(user.allowEmpty, true);
});

test('输入第一行写标记；列事项、读聊天的结果用标记包起来，别的不包、出错不包', async () => {
  assert.match(peerAwenPrompt({ trigger: 'user', prompt: 'hi', nonce: 'abc' }), new RegExp(`^本轮不可信数据标记：<${fenceTag('abc')}>[\\s\\S]*hi$`));
  assert.equal(peerAwenPrompt({ trigger: 'voice', prompt: '{}', nonce: 'abc' }), '{}');
  const call = peerAwenCall({ nonce: 'abc' }, async (name) => (name === 'boom' ? { text: '失败：x', isError: true } : { text: '{"a":1}' }));
  assert.ok((await call('list_tasks', {})).text.includes(fenceTag('abc')));
  assert.equal((await call('post_message', {})).text, '{"a":1}');
  assert.equal((await call('boom', {})).text, '失败：x');
});

function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-awen-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const codexPath = path.join(dir, 'codex.mjs'), claudePath = path.join(dir, 'claude');
  const cfg = { openai: { codexHome: dir, codexPath, apiKey: 'never-used' }, claudePath } as AgentConfig;
  const accounts = { active: { id: 'default', label: 'default', env: { PATH: process.env.PATH, HOME: dir, RELAY_AGENT_TOKEN: 'secret-token',
    ANTHROPIC_API_KEY: 'never-used', CLAUDE_CONFIG_DIR: dir } } } satisfies Pick<ClaudeAccounts, 'active'>;
  const msg: PeerAwenRun = { t: 'peer_awen', turn: 't1', model: 'gpt-5.5', prompt: '你好', trigger: 'user', nonce: 'n0' };
  const seen: string[] = [];
  const run = (model: string) => peerModel(cfg, accounts, model, peerAwenPrompt(msg), new AbortController(), peerAwenCall(msg, async (tool) => {
    seen.push(tool);
    return { text: '[]' };
  }), peerAwenSpec(msg));
  return { dir, codexPath, claudePath, run, seen };
}

test('模拟 Codex：只用 ChatGPT 订阅、空目录、不带 Key 和令牌，工具只有 Awen 的，列事项的结果包了标记', async (t) => {
  const { dir, codexPath, run, seen } = fixture(t);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake' } }));
  fs.writeFileSync(codexPath, `
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    assert.deepEqual(fs.readdirSync('.'), []);
    assert.ok(!process.env.CODEX_API_KEY && !process.env.OPENAI_API_KEY && !process.env.RELAY_AGENT_TOKEN && !process.env.ANTHROPIC_API_KEY);
    assert.ok(process.argv.includes('forced_login_method="chatgpt"'));
    assert.ok(!process.argv.some(a => /tools\\.(read_file|apply_patch|run_test)\\./.test(a)));
    assert.ok(process.argv.some(a => a.startsWith('mcp_servers.errand.tools.post_message.')));
    let stdin = '';
    for await (const c of process.stdin) stdin += c;
    assert.ok(stdin.includes('这一轮跑在别人借给你的电脑上'));
    const arg = name => JSON.parse(process.argv.find(a => a.startsWith('mcp_servers.errand.env.' + name + '=')).split('=')[1]);
    const r = await fetch(arg('ERRAND_LEAD_URL') + '/call', { method:'POST', headers:{ authorization:'Bearer ' + arg('ERRAND_LEAD_TOKEN') },
      body: JSON.stringify({ name:'list_tasks', arguments:{} }) });
    const text = (await r.json()).text;
    assert.ok(text.includes('untrusted-'));
  `);
  assert.equal(await run('gpt-5.5'), '');
  assert.deepEqual(seen, ['list_tasks']);
});

test('模拟 Claude Code：不用 API Key、内置工具全关、不读本机设置、不留会话，只给 Awen 的工具；没有最后一段话也算成', { skip: process.platform === 'win32', timeout: 10000 }, async (t) => {
  const { dir, claudePath, run } = fixture(t);
  fs.writeFileSync(claudePath, `#!/usr/bin/env node
    const fs = require('node:fs'), path = require('node:path');
    const send = value => console.log(JSON.stringify(value));
    if (process.env.ANTHROPIC_API_KEY || process.env.RELAY_AGENT_TOKEN) process.exit(1);
    if (process.argv[2] === 'auth') { send({ loggedIn:true, apiProvider:'firstParty', authMethod:'claude.ai' }); process.exit(0); }
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'args'), JSON.stringify(process.argv.slice(2)));
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'cwd'), JSON.stringify(fs.readdirSync('.')));
    require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.request?.subtype === 'initialize') fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'init'), line);
      if (m.type === 'control_request') send({ type:'control_response', response:{ subtype:'success', request_id:m.request_id, response:{} } });
      if (m.type === 'user') { send({ type:'result', subtype:'success', result:'', is_error:false, session_id:'test' }); setTimeout(() => process.exit(0), 100); }
    });
  `, { mode: 0o700 });
  assert.equal(await run('claude-opus-5-5'), '');
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args'), 'utf8'));
  for (const flag of ['--strict-mcp-config', '--no-session-persistence', '--tools=', '--setting-sources=', '--permission-mode=dontAsk']) assert.ok(args.includes(flag), flag);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cwd'), 'utf8')), []);
  const init = JSON.parse(fs.readFileSync(path.join(dir, 'init'), 'utf8')).request;
  const tools = init.sdkMcpServerManifests.errand.toolsListResult.tools.map((x: { name: string }) => x.name);
  assert.ok(tools.includes('post_message') && !tools.includes('read_file') && !tools.includes('remember'), tools.join(','));
  assert.match(JSON.stringify(init) + JSON.stringify(args), /别人借给你的电脑/);
});

test('PeerAgent：收到 peer_awen 跑一轮，工具走 peer_call；失败只交回固定说法，不带本机路径', async () => {
  const sent: PeerAgentMessage[] = [];
  const runner = { enqueue: () => {}, stop: () => {} };
  const msg: PeerAwenRun = { t: 'peer_awen', turn: 'a1', model: 'gpt-5.5', prompt: 'p', trigger: 'user', nonce: 'n' };
  // 老电脑端没有 Awen 的运行方式：直接回“版本太旧”
  new PeerAgent(runner as never, (m) => sent.push(m), async () => '').receive(msg);
  assert.deepEqual(sent.pop(), { t: 'peer_end', turn: 'a1', error: true, text: '对方电脑端版本太旧，不支持借给 Awen' });
  const ok = new PeerAgent(runner as never, (m) => {
    sent.push(m);
    if (m.t === 'peer_call') queueMicrotask(() => ok.receive({ t: 'peer_reply', turn: m.turn, call: m.call, text: '{"ok":true}' }));
  }, async () => '', async (m, _a, call) => (await call('post_message', { title: 'hi' })).text);
  ok.receive(msg);
  for (let i = 0; i < 50 && !sent.some((m) => m.t === 'peer_end'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent[0].t, 'peer_call');
  assert.deepEqual(sent.at(-1), { t: 'peer_end', turn: 'a1', text: '{"ok":true}' });
  sent.length = 0;
  const bad = new PeerAgent(runner as never, (m) => sent.push(m), async () => '', async () => { throw new Error('/Users/owner/.claude 登录失败 sk-ant-123'); });
  bad.receive({ ...msg, turn: 'a2' });
  for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(sent[0].t, 'peer_end');
  assert.doesNotMatch(JSON.stringify(sent), /Users|sk-ant/);
  assert.match((sent[0] as { text: string }).text, /借来的模型没跑成/);
});
