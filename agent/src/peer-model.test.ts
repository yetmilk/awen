import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import type { ClaudeAccounts } from './accounts';
import { PeerFail } from './peer-gemini';
import { peerModel } from './peer-model';
import { peerEnv } from './peer-env';

function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-model-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const codexPath = path.join(dir, 'codex.mjs'), claudePath = path.join(dir, 'claude');
  const cfg = { openai: { codexHome: dir, codexPath, apiKey: 'never-used' }, claudePath } as AgentConfig;
  const accounts = { active: { id: 'default', label: 'default', env: { PATH: process.env.PATH, HOME: dir,
    ANTHROPIC_API_KEY:'never-used', ANTHROPIC_BASE_URL:'never-used', CLAUDE_CONFIG_DIR:dir } } } satisfies Pick<ClaudeAccounts, 'active'>;
  const abort = new AbortController();
  const run = (model: string) => peerModel(cfg, accounts, model, 'read project', abort, async (tool, args) => {
    assert.equal(tool, 'read_file');
    assert.deepEqual(args, { path:'foo' });
    return { text: 'project data' };
  });
  return { dir, codexPath, claudePath, run, abort };
}

test('订阅进程仅继承指定提供商的登录目录', () => {
  const env = { CLAUDE_CONFIG_DIR:'a', CODEX_HOME:'b', OPENAI_API_KEY:'c', CODEX_API_KEY:'d',
    ANTHROPIC_API_KEY:'e', RELAY_AGENT_TOKEN:'f', ANTHROPIC_AUTH_TOKEN:'g', CLAUDE_CODE_USE_BEDROCK:'1' };
  assert.deepEqual(peerEnv(env, 'CODEX_HOME'), { CODEX_HOME:'b' });
  assert.deepEqual(peerEnv(env, 'CLAUDE_CONFIG_DIR'), { CLAUDE_CONFIG_DIR:'a' });
});

test('模拟 Codex 进程实际调用工具桥，只有 Key 时不启动', async t => {
  const { dir, codexPath, run } = fixture(t);
  fs.writeFileSync(codexPath, `
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    assert.deepEqual(fs.readdirSync('.'), []);
    assert.ok(!process.env.CODEX_API_KEY && !process.env.OPENAI_API_KEY);
    const arg = name => JSON.parse(process.argv.find(a => a.startsWith('mcp_servers.errand.env.' + name + '=')).split('=')[1]);
    const r = await fetch(arg('ERRAND_LEAD_URL') + '/call', { method:'POST', headers:{ authorization:'Bearer ' + arg('ERRAND_LEAD_TOKEN') },
      body: JSON.stringify({ name:'read_file', arguments:{ path:'foo' } }) });
    console.log(JSON.stringify({ type:'item.completed', item:{ type:'agent_message', text:(await r.json()).text } }));
  `);
  await assert.rejects(run('gpt-5.5'), /没登录/);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ OPENAI_API_KEY:'fake', tokens: { access_token:'fake' } }));
  await assert.rejects(run('gpt-5.5'), /没登录/);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ auth_mode:'chatgpt', tokens: { access_token:'fake' } }));
  assert.equal(await run('gpt-5.5'), 'project data');
});

test('模拟 Claude Code CLI，拒绝 API 登录，订阅使用空白工具集和独立会话', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const { dir, claudePath, run, abort } = fixture(t);
  fs.writeFileSync(claudePath, `#!/usr/bin/env node
    const fs = require('node:fs'), path = require('node:path');
    const file = name => path.join(process.env.CLAUDE_CONFIG_DIR, name);
    const send = value => console.log(JSON.stringify(value));
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_BASE_URL) process.exit(1);
    if (process.argv[2] === 'auth') {
      send({ loggedIn:true, apiProvider:'firstParty', authMethod:fs.existsSync(file('login')) ? 'claude.ai' : 'api_key' });
      process.exit(0);
    }
    fs.writeFileSync(file('args'), JSON.stringify(process.argv.slice(2)));
    require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.request?.subtype === 'initialize') fs.writeFileSync(file('init'), line);
      if (m.type === 'control_request') send({ type:'control_response', response:{ subtype:'success', request_id:m.request_id, response:{} } });
      if (m.type === 'user') {
        send({ type:'result', subtype:'success', result:'done', is_error:false, session_id:'test' });
        setTimeout(() => process.exit(0), 100);
      }
    });
  `, { mode:0o700 });
  t.after(() => abort.abort());
  await assert.rejects(run('sonnet'), /订阅登录/);
  assert.ok(!fs.existsSync(path.join(dir, 'args')));
  fs.writeFileSync(path.join(dir, 'login'), '');
  assert.equal(await run('sonnet'), 'done');
  assert.equal(abort.signal.aborted, false);
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args'), 'utf8'));
  const init = JSON.parse(fs.readFileSync(path.join(dir,'init'),'utf8')).request;
  assert.deepEqual(init.sdkMcpServers, ['errand']);
  assert.deepEqual(init.sdkMcpServerManifests.errand.toolsListResult.tools.map((x: { name:string }) => x.name),
    ['list_files', 'read_file', 'search_files', 'apply_patch', 'copy_file', 'git_diff', 'run_test']);
  for (const flag of ['--strict-mcp-config', '--no-session-persistence', '--tools=', '--setting-sources=', '--permission-mode=dontAsk'])
    assert.ok(args.includes(flag), flag);
});

test('Codex 没等工具返回就收尾：等结果回来带上它接着跑一轮，不把半截话当结果', async t => {
  const { dir, codexPath } = fixture(t);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake' } }));
  fs.writeFileSync(codexPath, `
    import http from 'node:http';
    let input = ''; for await (const d of process.stdin) input += d;
    const say = text => console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
    if (input.includes('现在有结果了')) { say(input.includes('结果：已写入') && input.includes('read project') ? '写好了' : '没带上结果'); process.exit(); }
    const arg = name => JSON.parse(process.argv.find(a => a.startsWith('mcp_servers.errand.env.' + name + '=')).split('=')[1]);
    const req = http.request(arg('ERRAND_LEAD_URL') + '/call', { method: 'POST', headers: { authorization: 'Bearer ' + arg('ERRAND_LEAD_TOKEN') } });
    req.on('error', () => {});
    req.end(JSON.stringify({ name: 'apply_patch', arguments: { path: 'a.txt', before: '', after: 'x' } }), () => setTimeout(() => { say('还在等确认'); setTimeout(() => process.exit(), 50); }, 200));
  `);
  const cfg = { openai: { codexHome: dir, codexPath } } as AgentConfig;
  const text = await peerModel(cfg, { active: { id: 'default', label: 'default' } } as never, 'gpt-5.5', 'read project', new AbortController(),
    async () => { await new Promise(r => setTimeout(r, 1500)); return { text: '已写入' }; });
  assert.equal(text, '写好了');
});

test('Claude 步数到上限：说清是步数到了、可以继续，不说成登录或额度问题', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const { claudePath, run, abort } = fixture(t);
  fs.writeFileSync(claudePath, `#!/usr/bin/env node
    const send = value => console.log(JSON.stringify(value));
    if (process.argv[2] === 'auth') { send({ loggedIn:true, apiProvider:'firstParty', authMethod:'claude.ai' }); process.exit(0); }
    if (!process.argv.includes('--max-turns=200')) process.exit(1);
    require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.type === 'control_request') send({ type:'control_response', response:{ subtype:'success', request_id:m.request_id, response:{} } });
      if (m.type === 'user') send({ type:'result', subtype:'error_max_turns', is_error:true, errors:[], session_id:'test' });
    });
  `, { mode:0o700 });
  t.after(() => abort.abort());
  await assert.rejects(run('sonnet'), (e: Error) => e instanceof PeerFail && /步数到上限.*继续/.test(e.message));
});
