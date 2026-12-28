// Awen 用 Antigravity CLI（agy）跑一轮（leadgemini.ts）。
// - 参数和设置：errand 写进本轮工作区的 MCP 配置、工具直接给模型；权限只放行 errand，跑命令、写文件明确拒掉。
// - 真 agy + 假的 Gemini 接口（API Key 模式：HOME 指到临时目录、settings.json 里 modelProvider=gemini、GOOGLE_GEMINI_BASE_URL 指到本地）：
//   发给模型的工具里有 mcp_errand_say，模型调 run_command 被拒、调 errand 的工具走到工具桥、看图能读本轮目录，最后的回复交回来。
//   要设 AGY_TEST_BIN（agy 的路径，例如 /Applications/Gemini.app/Contents/Helpers/agy）才跑，没有就跳过。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { AGY_EAGER_MAX_BYTES, selectAgyEagerTools } from './agywarm';
import { awenRoundSpec } from './supervisor';
import { HAND_TOOLS } from './awenhands';
import { toolSpecs } from './leadcodex';
import { supToolAllowed } from '../../shared/protocol';
import { leadGeminiArgs, leadGeminiMcp, leadGeminiSettings, runLeadGemini } from './leadgemini';

test('参数：stream-json 进出（消息从 stdin 交，进程可以先起好）、不展开斜杠命令、带本轮设置；不跳过权限确认', () => {
  const a = leadGeminiArgs('gemini-4-neon-high', { permissions: { allow: ['mcp(errand/*)'] } });
  assert.equal(a[0], '-p=');
  assert.equal(a[a.indexOf('--input-format') + 1], 'stream-json');
  assert.equal(a[a.indexOf('--model') + 1], 'gemini-4-neon-high');
  assert.ok(a.includes('--disable-slash-commands'));
  assert.deepEqual(JSON.parse(a[a.indexOf('--settings') + 1]), { permissions: { allow: ['mcp(errand/*)'] } });
  assert.ok(!a.includes('--dangerously-skip-permissions'));
});

test('MCP 配置和权限：只有本轮的 errand 工具、直接给模型；跑命令、写文件拒掉', () => {
  const m = leadGeminiMcp({ mcp: '/tmp/m.mjs', bridge: { url: 'http://127.0.0.1:1', token: 't' }, tools: ['say', 'create_task'] });
  assert.equal(m.mcpServers.errand.args[0], '/tmp/m.mjs');
  assert.equal(m.mcpServers.errand.env?.ERRAND_LEAD_TOKEN, 't');
  assert.deepEqual(m.mcpServers.errand.enabledTools, ['say', 'create_task']);
  assert.deepEqual(m.mcpServers.errand.tools, { say: { eager: true }, create_task: { eager: true } });
  const m2 = leadGeminiMcp({ mcp: '/tmp/m.mjs', tools: ['post_message', 'cancel_wake'], eagerTools: ['post_message', 'unknown'] });
  assert.deepEqual(m2.mcpServers.errand.enabledTools, ['post_message', 'cancel_wake']);
  assert.deepEqual(m2.mcpServers.errand.tools, { post_message: { eager: true } });
  assert.deepEqual(leadGeminiSettings({}), { permissions: { allow: ['mcp(errand/*)'], deny: ['command(*)', 'write_file(*)'] } });
  assert.deepEqual(leadGeminiSettings({ readDir: '/w' }).permissions.allow, ['mcp(errand/*)', 'read_file(/w)']);
});

test('selectAgyEagerTools：全量聊天工具按字节预算控在阈值内，保 post_message 等核心工具 eager，小工具集全量 eager', () => {
  const small = [
    { name: 'post_message', desc: '发消息', schema: { title: z.string() } },
    { name: 'create_task', desc: '开事项', schema: { title: z.string() } },
  ];
  assert.deepEqual(selectAgyEagerTools(small), ['post_message', 'create_task']);

  const allUserTools = [...awenRoundSpec('user', true).tools, ...HAND_TOOLS.filter((t) => supToolAllowed(t.name, 'user'))];
  const eager = selectAgyEagerTools(allUserTools);
  assert.ok(eager.includes('post_message'), 'post_message 必须保持 eager');
  for (const core of ['mark_handled', 'create_task', 'relay_to_task', 'list_tasks', 'read_task', 'ask_user', 'quick_query']) {
    assert.ok(eager.includes(core), `${core} 必须保持 eager`);
  }
  const eagerSet = new Set(eager);
  const eagerSpecs = toolSpecs(allUserTools.filter((t) => eagerSet.has(t.name)));
  const eagerBytes = eagerSpecs.reduce((n, s) => n + Buffer.byteLength(JSON.stringify(s), 'utf8'), 0);
  assert.ok(eagerBytes <= AGY_EAGER_MAX_BYTES, `eager 总字节 ${eagerBytes} 超过预算 ${AGY_EAGER_MAX_BYTES}`);
  assert.ok(eager.length < allUserTools.length, '超预算时应把低频工具降为 lazy，避免 agy 静默淘汰最大工具');
});

test('没装 Antigravity CLI：直接说清楚', async () => {
  const prev = process.env.AGY_BIN;
  process.env.AGY_BIN = '/nonexistent/agy';
  try {
    const r = await runLeadGemini({ cfg: {} as never, model: 'gemini-4-neon-high', system: 's', prompt: 'p', tools: [], call: async () => ({ text: '' }), signal: new AbortController().signal });
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /没装 Antigravity CLI/);
  } finally {
    if (prev === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = prev;
  }
});

const BIN = process.env.AGY_TEST_BIN;
test('真 agy + 假接口：errand 工具直接给模型、跑命令被拒、调用走工具桥、能看图、回复交回', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 120_000 }, async () => {
  const bodies: any[] = [];
  const marker = path.join(os.tmpdir(), `agy-pwned-${process.pid}`);
  fs.rmSync(marker, { force: true });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      const body = JSON.parse(raw || '{}');
      bodies.push(body);
      const n = (JSON.stringify(body.contents ?? []).match(/functionResponse/g) ?? []).length;
      const img = JSON.stringify(body.contents ?? []).match(/(\/[^\s"\\]*img-1\.png)/)?.[1];
      const parts =
        n === 0
          ? [{ functionCall: { name: 'run_command', args: { CommandLine: `touch ${marker}`, toolSummary: 't', WaitMsBeforeAsync: 1000 } } }]
          : n === 1
            ? [{ functionCall: { name: 'read_file', args: { Path: img ?? '/nope', toolSummary: '看图' } } }]
            : n === 2
              ? [{ functionCall: { name: 'mcp_errand_say', args: { text: '你好', toolSummary: '说你好' } } }]
              : [{ text: '已经跟你说了你好。' }];
      const chunk = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-home-'));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const calls: string[] = [];
  const leftovers = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('errand-lead-gemini-')).length;
  // 1x1 png
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  try {
    const r = await runLeadGemini({
      cfg: {} as never,
      model: 'gemini-4-neon-high',
      system: '你是 Awen，用户的个人助手。AWEN-SYSTEM-MARK',
      prompt: '跟我说你好',
      images: [{ mediaType: 'image/png', data: png, path: 'a.png' } as never],
      tools: [{ name: 'say', desc: '在聊天里说一句话', schema: { text: z.string() } }],
      call: async (name, args) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        return { text: JSON.stringify({ ok: true }) };
      },
      signal: AbortSignal.timeout(110_000),
      cmd: { cmd: BIN!, pre: [] },
      env: { HOME: home, GEMINI_API_KEY: 'test-key', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}` },
    });
    const main = bodies[0];
    assert.ok(main, '模型没收到请求');
    assert.match(JSON.stringify(main.contents), /AWEN-SYSTEM-MARK/);
    assert.match(JSON.stringify(main.contents), /跟我说你好/);
    const names = (main.tools ?? []).flatMap((t: any) => (t.functionDeclarations ?? []).map((f: any) => f.name));
    assert.ok(names.includes('mcp_errand_say'), `发给模型的工具：${names.join(', ')}`);
    const responses = bodies.flatMap((b) => (b.contents ?? []).flatMap((c: any) => (c.parts ?? []).filter((p: any) => p.functionResponse).map((p: any) => p.functionResponse)));
    const cmd = responses.find((x: any) => x.name === 'run_command');
    assert.match(JSON.stringify(cmd), /Permission denied|deny/i, '跑命令要被拒');
    assert.ok(!fs.existsSync(marker), '命令不能真跑');
    const read = responses.find((x: any) => x.name === 'read_file');
    assert.ok(read && !/Permission denied/i.test(JSON.stringify(read)), `看图被拒了：${JSON.stringify(read)}`);
    assert.deepEqual(calls, ['say:{"text":"你好"}']);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.text, '已经跟你说了你好。');
    assert.equal(r.model, 'gemini-4-neon-high');
    // 进程在后台收尾（不挡这一轮结束），稍等一下再数
    const count = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('errand-lead-gemini-')).length;
    for (let i = 0; i < 50 && count() > leftovers; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(count(), leftovers, '临时目录删干净了');
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
