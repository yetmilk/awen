// 订阅画图（Codex 自带的 image_gen，不要 API Key）：npx tsx --test src/codex-image.test.ts（在 agent 目录下）
// 用假的 codex（按提示里的路径写一张 PNG），不花钱、不用真账号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODEX_IMAGE } from '../../shared/routing';
import type { AgentConfig } from './config';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.ERRAND_SECRETS_DIR = tmp('secrets-');
delete process.env.OPENAI_API_KEY;

const { IMAGE_MCP, artNote, codexArgs, imageMcp } = await import('./codexrun');
const { codexModels } = await import('./models');
const { providerInfos } = await import('./providers');

const PNG = '89504e470d0a1a0a0000000d494844520000000100000001';

/** 假的 codex exec：从提示里找“复制到 <路径>（”，往那里写一张 PNG */
function fakeCodex(opts: { draw: boolean }) {
  const dir = tmp('fakecodex-');
  const f = path.join(dir, 'codex.mjs');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(
    f,
    `import fs from 'node:fs';
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input }) + '\\n');
  const m = /复制到 (.+?)（目录已经建好）/.exec(input);
  if (${opts.draw} && m) fs.writeFileSync(m[1], Buffer.from('${PNG}', 'hex'));
  else process.stderr.write('ERROR: You have hit your usage limit\\n');
  process.exit(${opts.draw} ? 0 : 1);
});
`,
  );
  return { cmd: { cmd: process.execPath, pre: [f] }, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

const cfg = (home: string): AgentConfig => ({ relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [], openai: { codexHome: home } });

test('Codex 型号列表补上订阅画图那一项；只登录订阅也标“能画图”', () => {
  const home = tmp('codexhome-');
  fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ fetched_at: '2026-12-12T00:00:00Z', models: [{ slug: 'gpt-6.2', priority: 1 }] }));
  const l = codexModels(home);
  assert.deepEqual(l.models.map((m) => [m.id, m.kind]), [['gpt-6.2', 'text'], [CODEX_IMAGE, 'image']]);
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'a' } }));
  const o = providerInfos(cfg(home), undefined, {}, {}, undefined).find((p) => p.id === 'openai')!;
  assert.equal(o.auth, 'subscription');
  assert.equal(o.canImage, true);
  assert.equal(o.canResearch, false);
  assert.doesNotMatch(o.note!, /画图要/);
});

test('Codex 工人订阅画图：不挂 generate_image，打开 image_gen，提示里让它用 image_gen 并复制进 out/images/', () => {
  const a = codexArgs({ cwd: '/w', model: 'gpt-6.2', imageModel: CODEX_IMAGE }, '/s.json');
  assert.ok(!a.some((x) => x.startsWith('mcp_servers.')));
  assert.ok(a.includes('features.image_generation=true'));
  assert.match(artNote(CODEX_IMAGE), /image_gen[\s\S]*generated_images[\s\S]*out\/images\//);
  assert.match(artNote('gpt-image-2'), /generate_image.*gpt-image-2/);
  assert.equal(artNote(undefined), '');
});

test('Claude 工人订阅画图：generate_image 调这台电脑的 codex exec 画，PNG 存进 out/images/', async () => {
  const fake = fakeCodex({ draw: true });
  process.env.CODEX_BIN = fake.cmd.pre[0];
  try {
    const m = imageMcp(CODEX_IMAGE, '/w', cfg(tmp('h-')));
    assert.deepEqual(JSON.parse(m.env.ERRAND_CODEX_CMD!), { cmd: process.execPath, pre: [fake.cmd.pre[0]] });
    assert.equal(imageMcp('gpt-image-2', '/w', cfg(tmp('h-'))).env.ERRAND_CODEX_CMD, undefined);
  } finally {
    delete process.env.CODEX_BIN;
  }
  const cwd = tmp('art-');
  const r = await callTool(cwd, JSON.stringify(fake.cmd), { prompt: '像素风橘猫', size: '1024x1024', name: 'cat' });
  assert.match(r.content[0].text, /out\/images\/cat\.png/);
  assert.equal(r.isError, undefined);
  assert.equal(fs.readFileSync(path.join(cwd, 'out', 'images', 'cat.png')).toString('hex'), PNG);
  const call = fake.calls()[0];
  assert.ok(call.args.includes('exec') && call.args.includes('features.image_generation=true'));
  assert.match(call.input, /image_gen[\s\S]*方图[\s\S]*像素风橘猫/);
});

test('订阅画图失败（额度用完）：说清楚，提示改用 SVG', async () => {
  const fake = fakeCodex({ draw: false });
  const r = await callTool(tmp('art-'), JSON.stringify(fake.cmd), { prompt: 'x', name: 'x' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /额度用完[\s\S]*SVG/);
  const none = await callTool(tmp('art-'), '', { prompt: 'x' });
  assert.match(none.content[0].text, /找不到 Codex/);
});

async function callTool(cwd: string, codexCmd: string, args: Record<string, unknown>) {
  const child = spawn(process.execPath, [IMAGE_MCP], { env: { ...process.env, ERRAND_IMAGE_MODEL: CODEX_IMAGE, ERRAND_IMAGE_CWD: cwd, ERRAND_CODEX_CMD: codexCmd } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'generate_image', arguments: args } }) + '\n');
  for (let i = 0; i < 500 && !out.includes('\n'); i++) await new Promise((x) => setTimeout(x, 20));
  child.kill();
  return JSON.parse(out.trim().split('\n')[0]).result;
}
