import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { SessionEventBody } from '../../shared/protocol';
import { askAwen, codexAskArgs, geminiAskDir, startAskMcp, withdrawAsk } from './askbridge';
import { codexArgs } from './codexrun';
import { geminiArgs, geminiTool } from './geminirun';

test('ask_awen / withdraw_ask：校验和截断，事件和 Claude 那条一样', () => {
  const ev: SessionEventBody[] = [];
  assert.equal(askAwen({ id: '', title: 'x' }, (e) => ev.push(e)).isError, true);
  const r = askAwen({ id: 'auth-1', kind: 'auth', title: ' 打开授权页 ', url: 'https://x', code: 'ABCD', options: ['好了', '', '不用'], recommend: '好了', expires_in_sec: 420.4, media: ['out/a.png', ''] }, (e) => ev.push(e));
  assert.equal(r.isError, undefined);
  assert.match(r.text, /已交给 Awen/);
  assert.deepEqual(ev[0], { kind: 'awen_ask', id: 'auth-1', ask: 'auth', title: '打开授权页', url: 'https://x', code: 'ABCD', options: ['好了', '不用'], recommend: '好了', expiresInSec: 420, media: ['out/a.png'] });
  askAwen({ id: 'm', kind: 'machine', title: '重启电脑端', recommend: '不在选项里' }, (e) => ev.push(e));
  assert.deepEqual(ev[1], { kind: 'awen_ask', id: 'm', ask: 'machine', title: '重启电脑端' });
  askAwen({ id: 'x', kind: 'nope', title: 't' }, (e) => ev.push(e));
  assert.equal((ev[2] as { ask: string }).ask, 'stuck');
  assert.equal(withdrawAsk({ id: '' }, (e) => ev.push(e)).isError, true);
  withdrawAsk({ id: 'auth-1', reason: '登好了' }, (e) => ev.push(e));
  assert.deepEqual(ev[3], { kind: 'awen_ask_done', id: 'auth-1', reason: '登好了' });
});

test('Codex / Gemini：挂上 errand 服务器、工具预先放行；不挂时参数不变', () => {
  const m = { command: '/node', args: ['/tmp/a.mjs'], env: { ERRAND_LEAD_URL: 'http://127.0.0.1:1', ERRAND_LEAD_TOKEN: 't' } };
  const a = codexAskArgs(m);
  assert.ok(a.includes('mcp_servers.errand.command="/node"'));
  assert.ok(a.includes('mcp_servers.errand.env.ERRAND_LEAD_TOKEN="t"'));
  assert.ok(a.includes('mcp_servers.errand.tools.ask_awen.approval_mode="approve"'));
  assert.ok(a.includes('mcp_servers.errand.tools.withdraw_ask.approval_mode="approve"'));
  const t = { cwd: '/w', model: 'gpt-5' };
  assert.ok(!codexArgs(t, '/s.json').join(' ').includes('mcp_servers.errand'));
  const withAsk = codexArgs(t, '/s.json', m);
  assert.ok(withAsk.includes('mcp_servers.errand.args=["/tmp/a.mjs"]'));
  assert.equal(withAsk.at(-1), '-');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askbridge-test-'));
  try {
    const ws = geminiAskDir(dir, m);
    const cfg = JSON.parse(fs.readFileSync(path.join(ws, '.agents', 'mcp_config.json'), 'utf8'));
    assert.deepEqual(cfg.mcpServers.errand.enabledTools, ['ask_awen', 'withdraw_ask']);
    assert.deepEqual(cfg.mcpServers.errand.tools, { ask_awen: { eager: true }, withdraw_ask: { eager: true } });
    assert.equal(cfg.mcpServers.errand.env.ERRAND_LEAD_TOKEN, 't');
    const g = geminiArgs({ model: 'gemini-4-carbon-high', addDir: ws }, 'hi').args;
    assert.equal(g[g.indexOf('--add-dir') + 1], ws);
    assert.ok(!geminiArgs({ model: 'gemini-4-carbon-high' }, 'hi').args.includes('--add-dir'));
    assert.equal(geminiTool('mcp_errand_ask_awen', {}).name, 'mcp__errand__ask_awen');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('工具桥：stdio MCP → 127.0.0.1 → awen_ask 事件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askbridge-test-'));
  const ev: SessionEventBody[] = [];
  const m = await startAskMcp(dir, (e) => ev.push(e));
  const child = spawn(m.command, m.args, { env: { ...process.env, ...m.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = readline.createInterface({ input: child.stdout });
  const waiting = new Map<number, (v: any) => void>();
  rl.on('line', (l) => {
    const j = JSON.parse(l);
    waiting.get(j.id)?.(j);
  });
  let n = 0;
  const rpc = (method: string, params?: unknown) =>
    new Promise<any>((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  try {
    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'errand');
    const list = (await rpc('tools/list')).result.tools;
    assert.deepEqual(list.map((x: any) => x.name), ['ask_awen', 'withdraw_ask']);
    assert.deepEqual(list[0].inputSchema.required, ['id', 'kind', 'title']);
    const bad = (await rpc('tools/call', { name: 'ask_awen', arguments: { id: 'a', kind: 'nope', title: 't' } })).result;
    assert.equal(bad.isError, true);
    const ok = (await rpc('tools/call', { name: 'ask_awen', arguments: { id: 'a', kind: 'act', title: '解锁手机' } })).result;
    assert.match(ok.content[0].text, /已交给 Awen/);
    await rpc('tools/call', { name: 'withdraw_ask', arguments: { id: 'a' } });
    assert.deepEqual(ev, [{ kind: 'awen_ask', id: 'a', ask: 'act', title: '解锁手机' }, { kind: 'awen_ask_done', id: 'a' }]);
  } finally {
    child.kill();
    await m.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
