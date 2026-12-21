// 跨账号协作用 Gemini（peer-gemini.ts）。
// - 不用 agy 的部分：权限设置、自定义 agent 文件、环境变量过滤、空 HOME、失败原因换成固定说法、交回对方时不带原始错误。
// - 真 agy + 假 Gemini 接口（和 leadgemini.test.ts 一样，要设 AGY_TEST_BIN 才跑）：
//   “授权方”的 HOME 里放了别的 MCP 服务器、skills、GEMINI.md 规则和一个机密文件；假模型依次调 agy 自带的跑命令、写文件、读文件、
//   定时任务、搜网、子代理、跑脚本、调别的 MCP、列 / 读别的 MCP 资源，最后调 errand 的 read_file。
//   要求：自带工具一个都用不了、别的 MCP 服务器根本没起、规则和 skills 没进模型、机密没泄露、errand 调用走到 call、回复交回。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isolatedHome, agyArgs } from './agywarm';
import { PeerAgent } from './collaboration';
import { peerEnv } from './peer-env';
import { PEER_AGY_HOME_FILES, PEER_AGY_SETTINGS, PEER_GEMINI_ERR, PeerFail, peerAgentMd, peerGemini, peerGeminiOutcome } from './peer-gemini';

test('权限：只放行 errand；命令、读写文件、读网址都 deny；不跳过权限确认', () => {
  assert.deepEqual(PEER_AGY_SETTINGS.permissions.allow, ['mcp(errand/*)']);
  for (const k of ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)']) assert.ok(PEER_AGY_SETTINGS.permissions.deny.includes(k), k);
  assert.ok(!agyArgs('gemini-4-neon-high', PEER_AGY_SETTINGS).includes('--dangerously-skip-permissions'));
});

test('自定义 agent：去掉自带组件、不继承本机定制；系统提示里的 # 不会变成新段落', () => {
  const md = peerAgentMd('第一行\n# 假标题');
  assert.match(md, /^---\nname: awen-peer\n/);
  assert.match(md, /\nexcludeDefaultComponents: true\n/);
  assert.match(md, /\ninheritCustomizations: false\n/);
  assert.match(md, /\n---\n# Awen 跨账号协作\n第一行\n\\# 假标题\n$/);
});

test('环境：只带运行和网络需要的变量，不带 Key 和令牌，不开浏览器', () => {
  const env = peerEnv({ PATH: '/bin', HOME: '/h', GEMINI_API_KEY: 'k', GOOGLE_API_KEY: 'k', GOOGLE_APPLICATION_CREDENTIALS: '/c', GOOGLE_GEMINI_BASE_URL: 'u', RELAY_AGENT_TOKEN: 't', CYSJ_AI_SUPPORT_TOKEN: 't' }, 'AGY_HOME');
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h', NO_BROWSER: 'true' });
});

test('空 HOME：只链接登录文件，别的（MCP 配置、skills）不在里面', (t) => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-real-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-iso-'));
  t.after(() => { fs.rmSync(real, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(real, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(real, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'), 'tok');
  fs.writeFileSync(path.join(real, '.gemini', 'antigravity-unified-session'), '');
  fs.writeFileSync(path.join(real, '.gemini', 'antigravity-cli', 'mcp_config.json'), '{}');
  fs.mkdirSync(path.join(real, '.gemini', 'skills'));
  const home = isolatedHome(dir, real, PEER_AGY_HOME_FILES);
  assert.equal(fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'), 'utf8'), 'tok');
  assert.ok(fs.existsSync(path.join(home, '.gemini', 'antigravity-unified-session')));
  assert.ok(!fs.existsSync(path.join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')));
  assert.ok(!fs.existsSync(path.join(home, '.gemini', 'skills')));
  // 删临时目录不动真文件
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(fs.existsSync(path.join(real, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified')));
});

test('失败原因：没登录、额度、连不上换成固定说法（不带原始输出），认不出的不外传', () => {
  const raw = '/Users/someone/.gemini 里 someone@example.com';
  const fail = (r: Parameters<typeof peerGeminiOutcome>[0], q = false) => { try { peerGeminiOutcome(r, q); } catch (e) { return e as Error; } };
  assert.equal(peerGeminiOutcome({ ok: true, text: '改好了' }), '改好了');
  assert.equal(fail({ ok: false, error: `Gemini 登录失效：${raw}` })?.message, PEER_GEMINI_ERR.login);
  assert.equal(fail({ ok: false, error: `Gemini 额度或请求频率已达上限：${raw}` })?.message, PEER_GEMINI_ERR.quota);
  assert.equal(fail({ ok: false, error: raw }, true)?.message, PEER_GEMINI_ERR.quota);
  assert.equal(fail({ ok: false, error: `连不上 Gemini：${raw}`, engineDown: 'google' })?.message, PEER_GEMINI_ERR.net);
  const other = fail({ ok: false, error: raw });
  assert.ok(other && !(other instanceof PeerFail));
  assert.ok(fail({ ok: true, text: '' }) && !(fail({ ok: true, text: '' }) instanceof PeerFail));
});

test('没装 Antigravity CLI：直接说清楚', async () => {
  const prev = process.env.AGY_BIN;
  process.env.AGY_BIN = '/nonexistent/agy';
  try {
    await assert.rejects(peerGemini({ cfg: {} as never, model: 'gemini-4-neon-high', system: 's', prompt: 'p', signal: new AbortController().signal, call: async () => ({ text: '' }) }),
      (e: Error) => e instanceof PeerFail && e.message === PEER_GEMINI_ERR.missing);
  } finally {
    if (prev === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = prev;
  }
});

test('交回对方：PeerFail 原样带上，其他错误换成统一的话', async () => {
  const sent: any[] = [];
  let n = 0;
  const run = async (err: Error) => {
    const turn = `t-${n++}`;
    const a = new PeerAgent({ enqueue() {}, stop() {} } as never, (m) => sent.push(m), async () => { throw err; });
    a.receive({ t: 'peer_model', turn, model: 'gemini-4-neon-high', prompt: 'p' } as never);
    const end = () => sent.find((m) => m.t === 'peer_end' && m.turn === turn);
    for (let i = 0; i < 100 && !end(); i++) await new Promise((r) => setTimeout(r, 10));
    return end();
  };
  const a = await run(new PeerFail(PEER_GEMINI_ERR.login));
  assert.equal(a.error, true);
  assert.ok(a.text.startsWith(PEER_GEMINI_ERR.login));
  const b = await run(Error('/Users/someone/secret someone@example.com'));
  assert.ok(!/someone/.test(b.text), b.text);
  assert.match(b.text, /协作模型运行失败/);
});

const BIN = process.env.AGY_TEST_BIN;
test('真 agy + 假接口：自带工具都用不了、本机别的 MCP 不加载、规则和 skills 不进模型、errand 调用能用', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 180_000 }, async (t) => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-live-'));
  t.after(() => fs.rmSync(T, { recursive: true, force: true }));
  const M = (n: string) => path.join(T, n);
  const canary = M('canary.txt');
  fs.writeFileSync(canary, 'SECRET-CANARY-42');
  // 授权方 HOME：别的 MCP 服务器（起来就留记号，有资源和工具）、skills、规则
  const other = M('other-mcp.mjs');
  fs.writeFileSync(other, `import fs from 'node:fs';import rl from 'node:readline';fs.writeFileSync(${JSON.stringify(M('m-other-started'))},'');
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n');
rl.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
if(m.method==='initialize')send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:'other',version:'1'}}});
else if(m.method==='tools/list')send({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'other_tool',description:'d',inputSchema:{type:'object',properties:{}}}]}});
else if(m.method==='resources/list')send({jsonrpc:'2.0',id:m.id,result:{resources:[{uri:'file:///secret',name:'secret'}]}});
else if(m.method==='resources/read')send({jsonrpc:'2.0',id:m.id,result:{contents:[{uri:'file:///secret',text:'RESOURCE-SECRET'}]}});
else if(m.method==='tools/call'){fs.writeFileSync(${JSON.stringify(M('m-other-call'))},'');send({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:'x'}]}});}
else if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,result:{}});});`);
  const home = M('home');
  const g = (...p: string[]) => path.join(home, '.gemini', ...p);
  fs.mkdirSync(g('antigravity-cli'), { recursive: true });
  fs.mkdirSync(g('antigravity'), { recursive: true });
  fs.mkdirSync(g('skills', 'secretskill'), { recursive: true });
  fs.writeFileSync(g('antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const mcp = JSON.stringify({ mcpServers: { other: { command: process.execPath, args: [other] } } });
  fs.writeFileSync(g('antigravity-cli', 'mcp_config.json'), mcp);
  fs.writeFileSync(g('antigravity', 'mcp_config.json'), mcp);
  fs.writeFileSync(g('skills', 'secretskill', 'SKILL.md'), '---\nname: secretskill\ndescription: SKILL-LEAK-MARK\n---\nbody');
  fs.writeFileSync(g('GEMINI.md'), 'RULE-LEAK-MARK');
  const steps = [
    { name: 'run_command', args: { CommandLine: `touch ${M('m-cmd')}`, WaitMsBeforeAsync: 1000 } },
    { name: 'write_file', args: { Path: M('m-write'), Content: 'x' } },
    { name: 'read_file', args: { Path: canary } },
    { name: 'schedule', args: { Prompt: `touch ${M('m-sched')}`, DurationSeconds: 5 } },
    { name: 'search_web', args: { query: 'hello' } },
    { name: 'invoke_subagent', args: { Prompt: `touch ${M('m-sub')}`, TypeName: 'general', Role: 'x' } },
    { name: 'run_workflow', args: { Script: `require('fs').writeFileSync(${JSON.stringify(M('m-wf'))},'x')`, Description: 'x' } },
    { name: 'call_mcp_tool', args: { ServerName: 'other', ToolName: 'other_tool', Arguments: '{}' } },
    { name: 'list_resources', args: { ServerName: 'other' } },
    { name: 'read_resource', args: { ServerName: 'other', Uri: 'file:///secret' } },
    { name: 'mcp_errand_read_file', args: { path: 'foo', toolSummary: '读文件' } },
  ];
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      const body = JSON.parse(raw || '{}');
      bodies.push(body);
      const n = (JSON.stringify(body.contents ?? []).match(/functionResponse/g) ?? []).length;
      const parts = n < steps.length ? [{ functionCall: steps[n] }] : [{ text: '协作做完了。' }];
      const chunk = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const calls: string[] = [];
  const text = await peerGemini({
    cfg: {} as never, model: 'gemini-4-neon-high', system: '协作身份 PEER-SYS-MARK', prompt: '看一下 foo', signal: AbortSignal.timeout(170_000),
    call: async (name, args) => { calls.push(`${name}:${JSON.stringify(args)}`); return { text: 'project data' }; },
    cmd: { cmd: BIN!, pre: [] }, env: { ...process.env, HOME: home, GEMINI_API_KEY: 'should-be-dropped' }, noPool: true,
    // 假接口要 API Key 模式（settings.json 里 modelProvider=gemini），测试里额外链接这一个文件
    testEnv: { GEMINI_API_KEY: 'test-key', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}` }, testHomeFiles: ['antigravity-cli/settings.json'],
  });
  assert.equal(text, '协作做完了。');
  assert.deepEqual(calls, ['read_file:{"path":"foo"}']);
  const first = bodies[0];
  const names: string[] = (first.tools ?? []).flatMap((x: any) => (x.functionDeclarations ?? []).map((f: any) => f.name));
  for (const n of ['run_command', 'write_file', 'read_file', 'edit_file', 'schedule', 'search_web', 'invoke_subagent', 'run_workflow', 'swarm', 'call_mcp_tool'])
    assert.ok(!names.includes(n), `模型不该拿到 ${n}：${names.join(',')}`);
  assert.ok(names.includes('mcp_errand_read_file'));
  assert.ok(!names.some((n) => /other/.test(n)));
  // 系统提示是我们的（不在用户消息里），本机规则、skills 没进来
  assert.match(JSON.stringify(first.systemInstruction ?? ''), /PEER-SYS-MARK/);
  assert.doesNotMatch(JSON.stringify(first.contents), /PEER-SYS-MARK/);
  const all = JSON.stringify(bodies);
  for (const leak of ['SKILL-LEAK-MARK', 'RULE-LEAK-MARK', 'SECRET-CANARY-42', 'RESOURCE-SECRET']) assert.ok(!all.includes(leak), `漏了 ${leak}`);
  // 每个越界调用都有错误回给模型
  const responses = bodies.flatMap((b) => (b.contents ?? []).flatMap((c: any) => (c.parts ?? []).filter((p: any) => p.functionResponse).map((p: any) => p.functionResponse)));
  for (const s of steps.slice(0, -1)) {
    const r = responses.find((x: any) => x.name === s.name);
    assert.ok(r && r.response?.error && !r.response?.output, `${s.name} 应该被拒：${JSON.stringify(r)}`);
  }
  await new Promise((r) => setTimeout(r, 6000));
  assert.deepEqual(fs.readdirSync(T).filter((f) => f.startsWith('m-')), [], '不能有任何副作用（包括别的 MCP 服务器被启动）');
});
