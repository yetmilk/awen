// Gemini 媒体防超限与超限自动切线程自愈：npx tsx --test src/geminimedia.test.ts（在 agent 目录下）
// 设 AGY_TEST_BIN=/Applications/Gemini.app/Contents/Helpers/agy 可同时跑真实 agy 1.5.31 + 假本地接口全链路验证。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import type { SessionEventBody } from '../../shared/protocol';
import { isMediaBudgetError, terminalMediaBudgetError } from '../../shared/gemini';
import type { AgentConfig } from './config';
import {
  GEMINI_MEDIA_HOOK,
  MEDIA_HANDOFF_NOTICE,
  buildMediaHandoffPrompt,
  installGeminiMediaHook,
  mediaBudgetError,
  writeCompressedSupImage,
} from './geminimedia';
import { geminiReadOnlyDir } from './geminiro';
import { runGeminiTurn } from './geminirun';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const cfg: AgentConfig = { relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [] };

function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

/** 构造合法的渐变/纹理 RGB PNG（高分辨率时体积几 MB，压缩成 JPEG 可显著缩小） */
function makePng(w: number, h: number, seed = 1): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = 1 + w * 3;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = (x * 7 + y * 3 + seed * 17) & 255;
      raw[o + 1] = (((x ^ y) * 5 + seed * 31) & 255);
      raw[o + 2] = (((x + y * 11) ^ (x >> 2) ^ seed) & 255);
    }
  }
  const idat = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function runMediaHook(
  payload: Record<string, unknown>,
  env: Record<string, string> = {},
): { decision: string; reason?: string } {
  const r = spawnSync(process.execPath, [GEMINI_MEDIA_HOOK], {
    input: JSON.stringify(payload),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('错误识别：精确匹配 24MB 媒体超限锁死错误，且不误伤正常聊天讨论', () => {
  const realErr =
    '⚠ agent executor error: generating and executing: resolving message[122] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824';
  assert.equal(isMediaBudgetError(realErr), true);
  assert.equal(terminalMediaBudgetError(realErr), true);
  assert.equal(mediaBudgetError({ last: realErr }), realErr);
  assert.equal(mediaBudgetError({ error: 'mediaresolve: request media exceeds limit 25165824' }), 'mediaresolve: request media exceeds limit 25165824');

  // 正常对话讨论该报错不应误触发 terminalMediaBudgetError
  const discuss = '我已经修好了你提到的 request inline media budget exceeded: request media exceeds limit 25165824 问题，测试全通过了。';
  assert.equal(terminalMediaBudgetError(discuss), false);
  assert.equal(mediaBudgetError({ last: discuss }), undefined);
});

test('installGeminiMediaHook 合并写入 hooks.json，保留已有的 errand-readonly', () => {
  const dir = tmp('media-hooks-');
  try {
    geminiReadOnlyDir(dir, undefined, { plan: true });
    installGeminiMediaHook(dir);
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf8'));
    assert.ok(hooks['errand-readonly']?.PreToolUse?.length === 1);
    assert.ok(hooks['errand-media']?.PreToolUse?.length === 2);
    assert.deepEqual(
      hooks['errand-media'].PreToolUse.map((x: any) => x.matcher),
      ['read_file', 'view_file'],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('media-guard-hook：放行文本和小图，大图自动压缩预览不改原图，多图累计收紧阈值', () => {
  const work = tmp('media-hook-work-');
  const cache = tmp('media-hook-cache-');
  try {
    const txt = path.join(work, 'note.md');
    fs.writeFileSync(txt, 'hello');
    const smallPng = path.join(work, 'small.png');
    fs.writeFileSync(smallPng, makePng(120, 80, 1));
    const bigPng = path.join(work, 'retina.png');
    const bigBuf = makePng(2200, 1400, 2);
    fs.writeFileSync(bigPng, bigBuf);
    assert.ok(bigBuf.length > 1024 * 1024, `构造的大图应 > 1MB，实际 ${bigBuf.length}`);

    const env = { ERRAND_MEDIA_CACHE_DIR: cache };
    // 1. 文本文件直接放行
    assert.equal(
      runMediaHook({ conversationId: 'c1', cwd: work, toolCall: { name: 'read_file', args: { Path: txt } } }, env).decision,
      'allow',
    );
    // 2. 小图直接放行
    assert.equal(
      runMediaHook({ conversationId: 'c1', cwd: work, toolCall: { name: 'read_file', args: { Path: smallPng } } }, env).decision,
      'allow',
    );
    // 3. 大图被拦并生成压缩版，原图完好无损
    const rBig = runMediaHook({ conversationId: 'c1', cwd: work, toolCall: { name: 'read_file', args: { Path: bigPng } } }, env);
    assert.equal(rBig.decision, 'deny');
    const m = rBig.reason?.match(/：(\S+\.jpg)/);
    assert.ok(m, `应返回压缩路径，实际：${rBig.reason}`);
    const compressedPath = m[1];
    assert.ok(fs.existsSync(compressedPath), '压缩文件应存在');
    const compSize = fs.statSync(compressedPath).size;
    assert.ok(compSize < bigBuf.length * 0.5, `压缩后应明显变小：${compSize} vs ${bigBuf.length}`);
    assert.deepEqual(fs.readFileSync(bigPng), bigBuf, '原图内容必须原封不动');

    // 4. 改读压缩路径直接放行，并计入会话累计媒体量
    const rComp = runMediaHook({ conversationId: 'c1', cwd: work, toolCall: { name: 'read_file', args: { Path: compressedPath } } }, env);
    assert.equal(rComp.decision, 'allow');

    // 5. 会话累计超过 tight 阈值后，300KB 中等图也会触发收紧压缩
    const midPng = path.join(work, 'mid.png');
    // 构造平滑渐变的高分辨率 PNG（约 250-450KB），转 JPEG 后可明显缩小
    const midBuf = (() => {
      const w = 900, h = 600;
      const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
      const stride = 1 + w * 3;
      const raw = Buffer.alloc(stride * h);
      for (let y = 0; y < h; y++) {
        raw[y * stride] = 0;
        for (let x = 0; x < w; x++) {
          const o = y * stride + 1 + x * 3;
          raw[o] = (x >> 3) & 255;
          raw[o + 1] = (y >> 2) & 255;
          raw[o + 2] = ((x + y) >> 3) & 255;
        }
      }
      const idat = zlib.deflateSync(raw, { level: 1 });
      return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
    })();
    fs.writeFileSync(midPng, midBuf);
    assert.ok(midBuf.length > 220 * 1024 && midBuf.length < 500 * 1024, `中等图应在 220-500KB，实际 ${midBuf.length}`);
    // 未超收紧线前放行，超收紧线后拦截压缩
    assert.equal(runMediaHook({ conversationId: 'c-fresh', cwd: work, toolCall: { name: 'read_file', args: { Path: midPng } } }, env).decision, 'allow');
    const tightEnv = { ...env, ERRAND_MEDIA_TIGHT_AT_BYTES: '1000' };
    const rMid = runMediaHook({ conversationId: 'c1', cwd: work, toolCall: { name: 'read_file', args: { Path: midPng } } }, tightEnv);
    assert.equal(rMid.decision, 'deny', '累计超收紧线后中等图也应压缩');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test('writeCompressedSupImage：大图压成清晰 JPEG，小图原样落盘', () => {
  const dir = tmp('sup-img-');
  try {
    const small = makePng(64, 64, 1);
    const pSmall = writeCompressedSupImage({ path: 's.png', mediaType: 'image/png', data: small.toString('base64') }, dir, 'img-1');
    assert.ok(pSmall && pSmall.endsWith('.png'));
    assert.equal(fs.statSync(pSmall).size, small.length);

    const big = makePng(2000, 1300, 4);
    assert.ok(big.length > 500 * 1024);
    const pBig = writeCompressedSupImage({ path: 'b.png', mediaType: 'image/png', data: big.toString('base64') }, dir, 'img-2');
    assert.ok(pBig && pBig.endsWith('.jpg'));
    assert.ok(fs.statSync(pBig).size < big.length * 0.6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 构造模拟 24MB 锁死的假 agy（支持 ACP 和 -p 模式，覆盖文本错误、RPC 错误与连续失败不死循环） */
function fakeMediaLockedAgy(mode: 'acp-text-once' | 'acp-rpc-once' | 'acp-always-fail' | 'p-text-once') {
  const dir = tmp('fakemedia-');
  const f = path.join(dir, 'agy.mjs');
  const log = path.join(dir, 'log.jsonl');
  const errLine =
    '⚠ agent executor error: generating and executing: resolving message[122] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824';
  fs.writeFileSync(
    f,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
const logFile = ${JSON.stringify(log)};
const errLine = ${JSON.stringify(errLine)};
const rec = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');

if (args[0] !== 'acp') {
  let input = '';
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    const pArg = args.find((a) => a.startsWith('-p='));
    const prompt = pArg && pArg.length > 3 ? pArg.slice(3) : input ? JSON.parse(input).message.content : '';
    const rIdx = args.indexOf('--conversation');
    const cid = rIdx >= 0 ? args[rIdx + 1] : 'p-fresh-conv';
    rec({ mode: 'p', cid, resumed: rIdx >= 0, prompt, args });
    out({ event: 'init', conversation_id: cid, init: { model: 'gemini-4-carbon-low' } });
    if (rIdx >= 0) {
      // 模拟旧会话锁死：以 agent_response + SUCCESS 返回 ⚠ agent executor error
      out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: errLine } });
      out({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: errLine } });
      return;
    }
    const json = JSON.stringify({ status: 'done', message: '新线程已接住用户消息并恢复', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
    out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: json } });
    out({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: json } });
  });
} else {
  let sid = '';
  let sessionCount = 0;
  rec({ mode: 'acp-spawn', args });
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    rec({ rpc: msg.method, id: msg.id, params: msg.params });
    const { id, method, params } = msg;
    const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });

    if (method === 'initialize') return out({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
    if (method === 'session/resume') {
      sid = params.sessionId;
      return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
    }
    if (method === 'session/new') {
      sessionCount++;
      sid = 'acp-fresh-' + sessionCount;
      return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
    }
    if (method === 'session/set_model') return out({ jsonrpc: '2.0', id, result: {} });
    if (method === 'session/prompt') {
      const poisoned = sid === 'locked-conv-787' || mode === 'acp-always-fail';
      if (poisoned) {
        if (mode === 'acp-rpc-once') {
          return out({ jsonrpc: '2.0', id, error: { code: -32603, message: errLine } });
        }
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: errLine }, messageId: 'm-err' });
        return out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      }
      const json = JSON.stringify({ status: 'done', message: '已切新线程继续答复：' + sid, goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: json }, messageId: 'm-ok' });
      return out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10 } } });
    }
  });
}
`,
  );
  return {
    cmd: { cmd: process.execPath, pre: [f] },
    file: f,
    logs: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

test('ACP 自愈兜底：旧会话以普通文本吐出 24MB 锁死错误时，同进程自动切新线程带短交接续跑', async () => {
  const fake = fakeMediaLockedAgy('acp-text-once');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gmedia-acp-'),
    model: 'gemini-4-carbon-low',
    prompt: '出错了吗？',
    resume: 'locked-conv-787',
    history: '[{"kind":"user","text":"帮我看第 5 页答辩 PPT 截图"}]',
    fallbackText: '出错了吗？',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'idle');
  assert.ok(events.some((e) => e.kind === 'notice' && e.text === MEDIA_HANDOFF_NOTICE));
  assert.ok(!events.some((e) => e.kind === 'text' && /mediaresolve/.test(e.text)), '不应把底层原始报错文本刷给用户');
  const inits = events.filter((e): e is Extract<SessionEventBody, { kind: 'init' }> => e.kind === 'init');
  assert.equal(inits.at(-1)?.claudeSessionId, 'acp-fresh-1');
  assert.ok(events.some((e) => e.kind === 'report' && e.text === '已切新线程继续答复：acp-fresh-1'));

  const logs = fake.logs();
  const spawnLog = logs.find((l) => l.mode === 'acp-spawn');
  assert.ok(spawnLog?.args.includes('--add-dir'), 'ACP 应挂 --add-dir 加载媒体防超限钩子');
  const prompts = logs.filter((l) => l.rpc === 'session/prompt');
  assert.equal(prompts.length, 2, '只做 1 次切线程重跑，不触发 JSON 追问');
  assert.match(prompts[1].params.prompt[0].text, /系统短交接/);
  assert.match(prompts[1].params.prompt[0].text, /第 5 页答辩 PPT 截图/);
  assert.match(prompts[1].params.prompt[0].text, /出错了吗？/);
});

test('ACP 自愈兜底：旧会话返回 JSON-RPC error 媒体超限时，同样自动切新线程续跑', async () => {
  const fake = fakeMediaLockedAgy('acp-rpc-once');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gmedia-rpc-'),
    model: 'gemini-4-carbon-low',
    prompt: '继续讲第 6 页',
    resume: 'locked-conv-787',
    history: '[{"kind":"user","text":"前 5 页已定稿"}]',
    fallbackText: '继续讲第 6 页',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'idle');
  assert.ok(events.some((e) => e.kind === 'report' && e.text === '已切新线程继续答复：acp-fresh-1'));
});

test('ACP 防死循环：切新线程后依然超限时最多只切 1 次并报清晰错误，不循环', async () => {
  const fake = fakeMediaLockedAgy('acp-always-fail');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gmedia-loop-'),
    model: 'gemini-4-carbon-low',
    prompt: '继续',
    resume: 'locked-conv-787',
    fallbackText: '继续',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'error');
  assert.equal(events.filter((e) => e.kind === 'notice' && e.text === MEDIA_HANDOFF_NOTICE).length, 1);
  assert.ok(events.some((e) => e.kind === 'error' && /24MB 媒体上限/.test(e.message)));
  assert.equal(fake.logs().filter((l) => l.rpc === 'session/new').length, 1);
});

test('讨论态 / agy -p 兼容模式自愈兜底：旧会话超 24MB 锁死时自动切新线程带短交接续跑', async () => {
  const fake = fakeMediaLockedAgy('p-text-once');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gmedia-p-'),
    model: 'gemini-4-carbon-low',
    prompt: '出错了吗？',
    resume: 'locked-conv-787',
    discussing: true,
    history: '[{"kind":"user","text":"讨论晋升答辩v2内容"}]',
    fallbackText: '出错了吗？',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    cmd: fake.cmd,
  });
  assert.equal(state, 'idle');
  assert.ok(events.some((e) => e.kind === 'notice' && e.text === MEDIA_HANDOFF_NOTICE));
  assert.ok(!events.some((e) => e.kind === 'text' && /mediaresolve/.test(e.text)));
  assert.ok(events.some((e) => e.kind === 'report' && e.text === '新线程已接住用户消息并恢复'));
  const calls = fake.logs().filter((l) => l.mode === 'p');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].resumed, true);
  assert.equal(calls[1].resumed, false);
  assert.match(calls[1].prompt, /系统短交接/);
  assert.match(calls[1].prompt, /讨论晋升答辩v2内容/);
  assert.match(calls[1].prompt, /出错了吗？/);
});

test('buildMediaHandoffPrompt 保留本轮已做工具与插话内容', () => {
  const p = buildMediaHandoffPrompt({
    freshPrompt: '原始提示',
    turnTools: ['Read(slide1.png)', 'Bash'],
    steeredTexts: ['顺便把第 3 页也看看'],
  });
  assert.match(p, /Read\(slide1\.png\)；Bash/);
  assert.match(p, /顺便把第 3 页也看看/);
  assert.ok(p.endsWith('原始提示'));
});

const BIN = process.env.AGY_TEST_BIN;
test('真 agy 1.5.31 + 假本地接口：ACP 实跑 PreToolUse 钩子拦截 4MB Retina 大图并改读压缩版', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 120_000 }, async () => {
  const home = tmp('real-agy-home-');
  const work = tmp('real-agy-work-');
  const cache = tmp('real-agy-cache-');
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const bigImg = path.join(work, 'retina-slide.png');
  const bigBuf = makePng(2400, 1500, 9);
  fs.writeFileSync(bigImg, bigBuf);

  const reqSizes: number[] = [];
  let compressedSeen = '';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) {
        res.writeHead(404).end('{}');
        return;
      }
      reqSizes.push(raw.length);
      const body = JSON.parse(raw || '{}');
      const s = JSON.stringify(body.contents ?? []);
      const n = (s.match(/functionResponse/g) ?? []).length;
      const m = s.match(/(\/[^\s"\\]+\.jpg)/);
      if (m) compressedSeen = m[1];
      let parts: any[];
      if (n === 0) {
        parts = [{ functionCall: { name: 'read_file', args: { Path: bigImg } } }];
      } else if (n === 1 && compressedSeen) {
        parts = [{ functionCall: { name: 'read_file', args: { Path: compressedSeen } } }];
      } else {
        parts = [
          {
            text: JSON.stringify({
              status: 'done',
              message: '已通过压缩预览图看完 Retina 截图',
              goal_done: false,
              waiting_for: null,
              options: [],
              tests: null,
              commit: null,
              deliverables: [],
              endpoint: null,
              remember: [],
              goal: null,
            }),
          },
        ];
      }
      const chunk = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const prevHome = process.env.HOME;
  const prevKey = process.env.GEMINI_API_KEY;
  const prevBase = process.env.GOOGLE_GEMINI_BASE_URL;
  const prevCache = process.env.ERRAND_MEDIA_CACHE_DIR;
  process.env.HOME = home;
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.ERRAND_MEDIA_CACHE_DIR = cache;
  try {
    const events: SessionEventBody[] = [];
    const state = await runGeminiTurn({
      cfg,
      cwd: work,
      model: 'gemini-4-carbon-low',
      prompt: '看看 retina-slide.png',
      signal: AbortSignal.timeout(90_000),
      emit: (e) => events.push(e),
      onSteer: () => {},
      cmd: { cmd: BIN!, pre: [] },
    });
    assert.equal(state, 'idle');
    assert.ok(compressedSeen && compressedSeen.startsWith(cache), `钩子应返回缓存目录压缩图，实际：${compressedSeen}`);
    assert.ok(events.some((e) => e.kind === 'report' && e.text === '已通过压缩预览图看完 Retina 截图'));
    // 确认最终带图请求体积远小于直接读 4.6MB 原图（原图 base64 会 >6MB）
    const maxReq = Math.max(...reqSizes);
    assert.ok(maxReq < 3 * 1024 * 1024, `带压缩图的请求应明显小于原图，实际 maxReq=${maxReq}`);
  } finally {
    server.close();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevBase === undefined) delete process.env.GOOGLE_GEMINI_BASE_URL;
    else process.env.GOOGLE_GEMINI_BASE_URL = prevBase;
    if (prevCache === undefined) delete process.env.ERRAND_MEDIA_CACHE_DIR;
    else process.env.ERRAND_MEDIA_CACHE_DIR = prevCache;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(cache, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('真 agy 1.5.31 + 假本地接口：讨论态(discussing) 同时生效只读钩子与媒体压缩钩子', { skip: !BIN && '没设 AGY_TEST_BIN', timeout: 120_000 }, async () => {
  const home = tmp('real-agy-disc-home-');
  const work = tmp('real-agy-disc-work-');
  const cache = tmp('real-agy-disc-cache-');
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  const bigImg = path.join(work, 'ppt-page5.png');
  fs.writeFileSync(bigImg, makePng(2200, 1400, 11));

  let writeDenied = false;
  let compressedSeen = '';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (!/generatecontent/i.test(req.url ?? '')) {
        res.writeHead(404).end('{}');
        return;
      }
      const body = JSON.parse(raw || '{}');
      const s = JSON.stringify(body.contents ?? []);
      const n = (s.match(/functionResponse/g) ?? []).length;
      if (s.includes('讨论方案阶段') || s.includes('Permission denied')) writeDenied = true;
      const m = s.match(/(\/[^\s"\\]+\.jpg)/);
      if (m) compressedSeen = m[1];
      let parts: any[];
      if (n === 0) {
        parts = [{ functionCall: { name: 'run_command', args: { CommandLine: 'touch nope.txt', WaitMsBeforeAsync: 1000, toolSummary: 'write' } } }];
      } else if (n === 1) {
        parts = [{ functionCall: { name: 'read_file', args: { Path: bigImg } } }];
      } else if (n === 2 && compressedSeen) {
        parts = [{ functionCall: { name: 'read_file', args: { Path: compressedSeen } } }];
      } else {
        parts = [
          {
            text: JSON.stringify({
              status: 'done',
              message: '讨论态已拦写命令并改读压缩预览图',
              goal_done: false,
              waiting_for: null,
              options: [],
              tests: null,
              commit: null,
              deliverables: [],
              endpoint: null,
              remember: [],
              goal: null,
            }),
          },
        ];
      }
      const chunk = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const prevHome = process.env.HOME;
  const prevKey = process.env.GEMINI_API_KEY;
  const prevBase = process.env.GOOGLE_GEMINI_BASE_URL;
  const prevCache = process.env.ERRAND_MEDIA_CACHE_DIR;
  process.env.HOME = home;
  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.ERRAND_MEDIA_CACHE_DIR = cache;
  try {
    const events: SessionEventBody[] = [];
    const state = await runGeminiTurn({
      cfg,
      cwd: work,
      model: 'gemini-4-carbon-low',
      prompt: '深聊第 5 页 PPT',
      discussing: true,
      signal: AbortSignal.timeout(90_000),
      emit: (e) => events.push(e),
      cmd: { cmd: BIN!, pre: [] },
    });
    assert.equal(state, 'idle');
    assert.equal(writeDenied, true, '讨论态仍应拦截写命令');
    assert.ok(!fs.existsSync(path.join(work, 'nope.txt')), '写命令不能实际执行');
    assert.ok(compressedSeen && compressedSeen.startsWith(cache), `讨论态应同时触发媒体压缩钩子，实际：${compressedSeen}`);
    assert.ok(events.some((e) => e.kind === 'report' && e.text === '讨论态已拦写命令并改读压缩预览图'));
  } finally {
    server.close();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevBase === undefined) delete process.env.GOOGLE_GEMINI_BASE_URL;
    else process.env.GOOGLE_GEMINI_BASE_URL = prevBase;
    if (prevCache === undefined) delete process.env.ERRAND_MEDIA_CACHE_DIR;
    else process.env.ERRAND_MEDIA_CACHE_DIR = prevCache;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(cache, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
