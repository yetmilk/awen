import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { codexNetFail, leadCodexArgs, runLeadCodex, startBridge, toolSpecs, type BridgeTool } from './leadcodex';
import type { AgentConfig } from './config';

const TOOLS: BridgeTool[] = [
  { name: 'say', desc: '说话', schema: { text: z.string(), awaitUser: z.boolean().optional() } },
  { name: 'list_workers', desc: '列工人', schema: {} },
];

test('toolSpecs：zod → JSON Schema（必填项、去掉 $schema）', () => {
  const [say] = toolSpecs(TOOLS);
  assert.equal(say.name, 'say');
  assert.deepEqual((say.inputSchema as { required: string[] }).required, ['text']);
  assert.equal('$schema' in say.inputSchema, false);
});

test('工具桥：要口令、校验参数、转给 call', async () => {
  const calls: unknown[] = [];
  const b = await startBridge(TOOLS, async (name, args) => (calls.push([name, args]), { text: `ok ${name}` }));
  try {
    const post = (p: string, body: unknown, token = b.token) => fetch(b.url + p, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    assert.equal((await post('/list', {}, 'wrong')).status, 403);
    const list = await (await post('/list', {})).json();
    assert.deepEqual(list.tools.map((t: { name: string }) => t.name), ['say', 'list_workers']);
    const bad = await (await post('/call', { name: 'say', arguments: {} })).json();
    assert.equal(bad.isError, true);
    const nope = await (await post('/call', { name: 'rm_rf', arguments: {} })).json();
    assert.match(nope.text, /没有这个工具/);
    const ok = await (await post('/call', { name: 'say', arguments: { text: '你好' } })).json();
    assert.equal(ok.text, 'ok say');
    assert.deepEqual(calls, [['say', { text: '你好' }]]);
  } finally {
    await b.close();
  }
});

test('leadCodexArgs：只读沙箱、挂 errand 工具、图片和思考强度', () => {
  const a = leadCodexArgs({ cwd: '/sup', model: 'gpt-6.2-codex', effort: 'high', images: ['/t/a.png'], mcp: '/t/lead-mcp.mjs', bridge: { url: 'http://127.0.0.1:1', token: 'tk' }, tools: TOOLS });
  assert.deepEqual(a.slice(0, 5), ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only']);
  assert.ok(!a.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(a.includes('approval_policy="never"') && a.includes('features.shell_tool=false') && a.includes('--ignore-user-config'));
  assert.deepEqual(a.filter(arg => arg.includes('approval_mode')), [
    'mcp_servers.errand.tools.say.approval_mode="approve"',
    'mcp_servers.errand.tools.list_workers.approval_mode="approve"',
  ]);
  assert.ok(a.includes('--image=/t/a.png'));
  assert.ok(a.includes('model_reasoning_effort="high"'));
  assert.ok(a.includes('mcp_servers.errand.env.ERRAND_LEAD_TOKEN="tk"'));
  assert.equal(a.at(-1), '-');
});

test('codexNetFail：ECONNRESET 算网络，型号不支持不算', () => {
  assert.ok(codexNetFail('stream disconnected before completion: error sending request: ECONNRESET'));
  assert.ok(!codexNetFail("The 'gpt-x' model is not supported when using Codex with a ChatGPT account"));
});

/** 假 codex：照参数起 errand MCP，列工具、调 say，最后按 codex exec --json 的格式输出一句话；FAIL=net 时报网络错 */
const FAKE = `
import { spawn } from 'node:child_process';
const argv = process.argv.slice(2);
const cfg = {};
for (let i = 0; i < argv.length; i++) if (argv[i] === '-c') { const [k, ...v] = argv[++i].split('='); cfg[k] = v.join('='); }
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  if (process.env.FAKE_FAIL === 'net') { console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'stream disconnected before completion: ECONNRESET' } })); process.exit(1); }
  const env = { ...process.env };
  for (const [k, v] of Object.entries(cfg)) if (k.startsWith('mcp_servers.errand.env.')) env[k.slice('mcp_servers.errand.env.'.length)] = JSON.parse(v);
  const mcp = spawn(JSON.parse(cfg['mcp_servers.errand.command']), JSON.parse(cfg['mcp_servers.errand.args']), { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; const waits = new Map();
  mcp.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waits.get(m.id)?.(m); } });
  let n = 0;
  const rpc = (method, params) => new Promise((r) => { const id = ++n; waits.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n'); });
  await rpc('initialize', {});
  const list = await rpc('tools/list', {});
  const r = await rpc('tools/call', { name: 'say', arguments: { text: '收到：' + (input.includes('你的新消息') ? '有输入' : '没输入') } });
  mcp.kill();
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '工具 ' + list.result.tools.length + ' 个；say 回 ' + r.result.content[0].text } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: {} }));
});
`;

test('runLeadCodex：假 codex 经 MCP → 工具桥 → call 走完一轮；网络错报 engineDown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-codex-test-'));
  const fake = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(fake, FAKE);
  const said: unknown[] = [];
  const base = {
    cfg: {} as AgentConfig,
    cwd: dir,
    model: 'gpt-6.2-codex',
    system: '系统提示',
    prompt: '## 你的新消息\n做点事',
    tools: TOOLS,
    call: async (name: string, args: Record<string, unknown>) => (said.push([name, args]), { text: '{"ok":true}' }),
    signal: new AbortController().signal,
    cmd: { cmd: process.execPath, pre: [fake] },
  };
  try {
    const r = await runLeadCodex(base);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.text, '工具 2 个；say 回 {"ok":true}');
    assert.deepEqual(said, [['say', { text: '收到：有输入' }]]);
    process.env.FAKE_FAIL = 'net';
    const f = await runLeadCodex(base);
    assert.equal(f.ok, false);
    assert.equal(f.engineDown, 'openai');
    assert.match(f.error!, /连不上 OpenAI/);
  } finally {
    delete process.env.FAKE_FAIL;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
