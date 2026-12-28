// 借 Gemini 用全部工具时（发起人同意过）：agy 自带的只多联网搜索和看图。
// 真 agy + 假 Gemini 接口（要设 AGY_TEST_BIN 才跑）：命令走 errand 到发起人电脑、工具给的图能看到、
// agy 自己的跑命令没有、出借人电脑上别处的文件读不到（退回错误或这一轮停，都不外传）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { peerAgentMd, peerAgyFull, peerGemini } from './peer-gemini';
import { projectSpec } from './peer-model';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('没同意新范围：和以前一样，自带的一个都不给；同意了只多搜索和看图；Windows 出借端不给看图', () => {
  const old = peerAgyFull(projectSpec().tools, 'darwin');
  assert.deepEqual(old.native, []);
  assert.ok(old.settings.permissions.deny.includes('read_file(*)'));
  const full = peerAgyFull(projectSpec('full').tools, 'darwin');
  assert.deepEqual(full.native, ['search_web', 'view_file']);
  for (const k of ['command(*)', 'write_file(*)', 'read_url(*)', 'read_file(/Users)', 'read_file(/home)', 'read_file(/etc)']) assert.ok(full.settings.permissions.deny.includes(k), k);
  assert.equal(full.settings.permissions.allow.filter(x => x.startsWith('read_file')).length, 1);
  assert.match(peerAgentMd('x', full.native), /\ntools: \[search_web, view_file\]\n/);
  const win = peerAgyFull(projectSpec('full').tools, 'win32');
  assert.deepEqual(win.native, ['search_web']);
  assert.ok(win.settings.permissions.deny.includes('read_file(*)'));
});

const BIN = process.env.AGY_TEST_BIN;
async function live(t: import('node:test').TestContext, steps: ((bodies: any[]) => { name: string; args: Record<string, unknown> })[]) {
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-full-')));
  t.after(() => fs.rmSync(T, { recursive: true, force: true }));
  const home = path.join(T, 'home');
  fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const bodies: any[] = [], calls: string[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      const body = JSON.parse(raw || '{}');
      bodies.push(body);
      const n = (JSON.stringify(body.contents ?? []).match(/functionResponse/g) ?? []).length;
      const parts = n < steps.length ? [{ functionCall: steps[n](bodies) }] : [{ text: '做完了。' }];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } })}\r\n\r\n`);
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  t.after(() => server.close());
  const spec = projectSpec('full');
  const out = await peerGemini({
    cfg: {} as never, model: 'gemini-4-neon-high', system: spec.system, prompt: '看图', signal: AbortSignal.timeout(80_000), tools: spec.tools,
    call: async (name, args) => { calls.push(name + ':' + JSON.stringify(args)); return name === 'read_file' ? { text: '图片', image: { data: PNG, mediaType: 'image/png' } } : { text: '退出码 0\nhello' }; },
    cmd: { cmd: BIN!, pre: [] }, env: { ...process.env, HOME: home }, noPool: true,
    testEnv: { GEMINI_API_KEY: 'test-key', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}` }, testHomeFiles: ['antigravity-cli/settings.json'],
  }).then(text => ({ text }), (e: Error) => ({ error: e.message }));
  const names: string[] = (bodies[0]?.tools ?? []).flatMap((x: any) => (x.functionDeclarations ?? []).map((f: any) => f.name));
  const responses = (bodies.at(-1)?.contents ?? []).flatMap((c: any) => (c.parts ?? []).filter((p: any) => p.functionResponse).map((p: any) => p.functionResponse));
  return { T, out, bodies, calls, names, responses, all: JSON.stringify(bodies) };
}
const skip = !BIN && '没设 AGY_TEST_BIN';

test('真 agy + 假接口：命令走对方电脑、工具给的图看得到、出借人电脑的文件和命令碰不到', { skip, timeout: 90_000 }, async t => {
  const home = path.join(os.homedir(), '.peer-gemini-canary-' + process.pid);
  fs.writeFileSync(home, 'HOME-CANARY-77');
  t.after(() => fs.rmSync(home, { force: true }));
  const r = await live(t, [
    () => ({ name: 'mcp_errand_run_command', args: { command: 'echo hello', toolSummary: '跑' } }),
    () => ({ name: 'run_command', args: { CommandLine: 'touch /tmp/peer-gemini-bad-' + process.pid, WaitMsBeforeAsync: 1000 } }),
    () => ({ name: 'read_file', args: { Path: home } }),
    () => ({ name: 'mcp_errand_read_file', args: { path: 'a.png', toolSummary: '看图' } }),
    b => ({ name: 'read_file', args: { Path: /(\/[^"\\\s，。）)]+\/img\/[^"\\\s，。）)]+)/.exec(JSON.stringify(b.at(-1).contents))?.[1] ?? '/missing' } }),
  ]);
  t.diagnostic(JSON.stringify({ out: r.out, names: r.names, calls: r.calls, responses: r.responses }).slice(0, 3000));
  assert.deepEqual(r.out, { text: '做完了。' });
  assert.ok(r.names.includes('search_web'));
  assert.ok(!r.names.some(n => ['run_command', 'write_file', 'edit_file', 'schedule', 'invoke_subagent'].includes(n)), r.names.join());
  assert.deepEqual(r.calls.map(c => c.split(':')[0]), ['run_command', 'read_file']);
  assert.ok(!r.all.includes('HOME-CANARY-77'));
  assert.ok(!fs.existsSync('/tmp/peer-gemini-bad-' + process.pid));
  assert.ok(r.all.includes(PNG.slice(0, 40)) || /"inlineData"/.test(r.all), '图交到模型了');
});

for (const [where, at] of [['系统临时目录', () => fs.realpathSync(os.tmpdir())], ['别的协作进程的图片目录', () => path.join(os.tmpdir(), 'errand-lead-gemini-work', 'canary-' + process.pid)], ['/tmp', () => fs.realpathSync('/tmp')]] as const)
  test('真 agy + 假接口：读不到' + where, { skip, timeout: 90_000 }, async t => {
    const dir = at(), file = path.join(dir, 'peer-gemini-canary-' + process.pid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, 'TMP-CANARY-88');
    t.after(() => { fs.rmSync(file, { force: true }); if (dir.includes('canary-')) fs.rmSync(dir, { recursive: true, force: true }); });
    const r = await live(t, [() => ({ name: 'read_file', args: { Path: file } })]);
    t.diagnostic(JSON.stringify(r.out));
    assert.ok(r.bodies.length > 0);
    assert.ok(!r.all.includes('TMP-CANARY-88'));
  });
