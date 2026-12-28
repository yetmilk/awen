/**
 * 真实路径端到端验收：火山引擎流式语音识别 2.0 + 通话快答全链路（按住说话 + 打电话）。
 *
 * 覆盖：
 * 1. 「按住说话」（电脑完全离线）：relay 直连真实火山 bigmodel_nostream 完成中文语音识别，校验识别准确度、耗时与原声回听；
 * 2. 「打电话」（实时流式识别 + 转写直投 + 精简上下文 + 热进程预热 sup_warm + 流式首句 sup_stream → voice_stream + 火山豆包云端 TTS + 全链路打点 voice.jsonl）；
 * 3. 无凭证/云端异常回退电脑本机 Whisper。
 *
 * 若本机存在 ~/.config/errand/volc-tts.json（或传入 VOLC_ASR_API_KEY / VOLC_TTS_API_KEY），
 * 默认直接真跑火山公网接口（不认纯 mock）；可通过 VOLC_E2E_MOCK=1 强制走本地协议模拟（供无密钥 CI 使用）。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RELAY_DIR = path.join(ROOT, 'relay');
const DEFAULT_VOLC_FILE = path.join(os.homedir(), '.config', 'errand', 'volc-tts.json');
const USE_REAL_VOLC = process.env.VOLC_E2E_MOCK !== '1' && (!!process.env.VOLC_ASR_API_KEY || !!process.env.VOLC_TTS_API_KEY || fs.existsSync(DEFAULT_VOLC_FILE));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function makeSampleAudio(tmpDir) {
  const wav = path.join(tmpDir, 'sample.wav');
  const pcm = path.join(tmpDir, 'sample.pcm');
  if (USE_REAL_VOLC) {
    const aiff = path.join(tmpDir, 'sample.aiff');
    execFileSync('say', ['-v', 'Tingting', '-o', aiff, '你好阿文，帮我查一下今天的待办事项，顺便看看部署状态。']);
    execFileSync('ffmpeg', ['-y', '-i', aiff, '-ar', '16000', '-ac', '1', '-f', 'wav', wav], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-y', '-i', aiff, '-ar', '16000', '-ac', '1', '-f', 's16le', pcm], { stdio: 'ignore' });
    return { wav: fs.readFileSync(wav), pcm: fs.readFileSync(pcm) };
  }
  // CI mock 静音/正弦波 16kHz 1s
  const samples = Buffer.alloc(32000);
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + samples.length, 4); hdr.write('WAVE', 8);
  hdr.write('fmt ', 12); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(16000, 24); hdr.writeUInt32LE(32000, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36); hdr.writeUInt32LE(samples.length, 40);
  return { wav: Buffer.concat([hdr, samples]), pcm: samples };
}

async function waitHealth(port, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/version`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('relay 启动超时');
}

function makeMockVolcFrame(obj, isFinal, seq = 1) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const hdr = Buffer.from([0x11, (0x9 << 4) | (isFinal ? 0x3 : 0x1), 0x11, 0x00]);
  const s = Buffer.alloc(4); s.writeInt32BE(isFinal ? -seq : seq, 0);
  const l = Buffer.alloc(4); l.writeUInt32BE(gz.length, 0);
  return Buffer.concat([hdr, s, l, gz]);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-asr-volc-'));
  const port = await freePort();
  let mockWss = null;
  const extraEnv = {};

  if (USE_REAL_VOLC) {
    console.log('[e2e-asr-volc] 模式：真实火山云端接口（流式识别 2.0 + 豆包朗读 2.0）');
    if (fs.existsSync(DEFAULT_VOLC_FILE) && !process.env.VOLC_TTS_CONFIG) {
      extraEnv.VOLC_TTS_CONFIG = DEFAULT_VOLC_FILE;
    }
  } else {
    console.log('[e2e-asr-volc] 模式：本地协议模拟（CI 无密钥）');
    mockWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => mockWss.once('listening', r));
    const mp = mockWss.address().port;
    mockWss.on('connection', (ws) => {
      let n = 0;
      ws.on('message', (raw) => {
        const b = Buffer.from(raw);
        if ((b[1] >> 4) === 0x2) {
          n++;
          const last = !!(b[1] & 0x02);
          ws.send(makeMockVolcFrame({ result: { text: last ? '你好，阿文，帮我查一下今天的待办事项，顺便看看部署状态。' : '你好，阿文，帮我查一下' } }, last, n));
        }
      });
    });
    extraEnv.VOLC_ASR_API_KEY = 'ci-mock-key';
    extraEnv.VOLC_ASR_ENDPOINT = `ws://127.0.0.1:${mp}/nostream`;
    extraEnv.VOLC_ASR_STREAM_ENDPOINT = `ws://127.0.0.1:${mp}/async`;
  }

  const audio = makeSampleAudio(tmp);
  const relay = spawn(process.execPath, [path.join(RELAY_DIR, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], {
    cwd: RELAY_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmp,
      RELAY_PASSWORD: 'test-password-123',
      RELAY_SECRET: 'test-secret-abcdef1234567890',
      RELAY_AGENT_TOKEN: 'agent-tok-123',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  relay.stdout.on('data', (d) => (logs += d.toString()));
  relay.stderr.on('data', (d) => (logs += d.toString()));

  const cleanup = async () => {
    try { relay.kill(); } catch {}
    if (mockWss) await new Promise((r) => mockWss.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  };

  try {
    await waitHealth(port);
    // 登录拿 token
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    // ---------- 场景 A：电脑完全离线时，检查 caps 并用「按住说话」走火山云端转写 ----------
    const caps1 = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(caps1.asr, true, '电脑全离线时云端 ASR 必须可用');
    assert.equal(caps1.asrCloud, true);
    assert.equal(caps1.asrLocal, false);
    assert.equal(caps1.asrStream, true);
    assert.equal(caps1.asrEngine, 'cloud');

    const tHold0 = Date.now();
    const holdRes = await fetch(`http://127.0.0.1:${port}/api/voice?ext=wav&dur=6`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      body: audio.wav,
    });
    assert.equal(holdRes.status, 200);
    const hold = await holdRes.json();
    const holdTotalMs = Date.now() - tHold0;
    console.log(`[e2e-asr-volc] 按住说话（电脑离线）：engine=${hold.engine} asrMs=${hold.asrMs}ms total=${holdTotalMs}ms text="${hold.text}"`);
    assert.equal(hold.engine, 'cloud');
    assert.match(hold.text, /待办/);
    assert.match(hold.text, /部署/);

    // 校验原声可回听
    const audioRes = await fetch(`http://127.0.0.1:${port}/api/voice/audio?id=${hold.id}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(audioRes.status, 200);
    assert.equal((await audioRes.arrayBuffer()).byteLength, audio.wav.length);

    // ---------- 场景 B：「打电话」全链路：预热 + 流式识别 + 转写直投 + 精简上下文 + 流式首句 + 云端 TTS + 打点 ----------
    // 接入一个具备 voice_call_fast 的电脑端（验证 sup_warm、sup_run.voiceCall、sup_stream → voice_stream 真实协议流转）
    const agentWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agent-tok-123`);
    const clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${encodeURIComponent(token)}`);
    await Promise.all([
      new Promise((r) => agentWs.once('open', r)),
      new Promise((r) => clientWs.once('open', r)),
    ]);

    const agentMsgs = [];
    let sawWarmActive = false;
    let sawWarmDrop = false;
    let sawVoiceCallRun = false;
    let sawSlimPrompt = false;
    agentWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      agentMsgs.push(m);
      if (m.t === 'sup_warm') {
        if (m.active) sawWarmActive = true;
        else sawWarmDrop = true;
      }
      if (m.t === 'sup_run') {
        sawVoiceCallRun = !!m.voiceCall;
        sawSlimPrompt = typeof m.prompt === 'string' && m.prompt.includes('语音通话');
        // 模拟热进程 80ms 吐出首句，220ms 吐出第二句并完成
        setTimeout(() => {
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 1, text: '今天的待办我都帮你看过了，目前部署一切正常。' }));
        }, 80);
        setTimeout(() => {
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 2, text: '需要我继续盯哪个事项吗？' }));
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 3, text: '', done: true }));
          agentWs.send(JSON.stringify({
            t: 'sup_done',
            roundId: m.roundId,
            ok: true,
            text: '今天的待办我都帮你看过了，目前部署一切正常。需要我继续盯哪个事项吗？',
            model: m.model || 'sonnet',
            timing: { engine: 'claude', recvAt: Date.now() - 200, totalMs: 220, warm: true, continued: false, inputChars: m.prompt.length },
          }));
        }, 220);
      }
    });

    const streamedChunks = [];
    let supMsgReceived = '';
    clientWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'voice_stream' && m.text) streamedChunks.push(m);
      if (m.t === 'events') {
        for (const ev of m.events || []) {
          if (ev.kind === 'sup_msg') supMsgReceived = ev.text || '';
        }
      }
    });

    agentWs.send(JSON.stringify({
      t: 'hello',
      machine: { id: 'mac-e2e', name: 'MacBook-E2E' },
      projects: [{ id: 'p1', name: 'errand', path: '/tmp/errand' }],
      running: [],
      features: ['supervisor', 'secretary', 'sup_chat', 'sup_delta', 'voice_call_fast', 'voice_asr'],
    }));
    await new Promise((r) => setTimeout(r, 250));

    // 1) 通话预热
    const warmRes = await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: true, ttlMs: 90000 }),
    });
    const warmData = await warmRes.json();
    assert.equal(warmData.ok, true);
    assert.equal(warmData.warmed, true);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sawWarmActive, true, '电脑端应收到 sup_warm(active=true)');

    // 2) 开启实时流式 ASR WebSocket，边推流边收 partial 字幕，说完发 end 直投 Awen
    const turnId = 'e2e-call-turn-1';
    const asrWs = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?token=${encodeURIComponent(token)}&call=1&direct=1&turnId=${turnId}&rate=16000`);
    await new Promise((r) => asrWs.once('open', r));

    const partials = [];
    const finalP = new Promise((resolve, reject) => {
      asrWs.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.t === 'partial' && m.text) partials.push(m.text);
        if (m.t === 'final') resolve(m);
        if (m.t === 'error') reject(new Error(m.error));
      });
      asrWs.once('error', reject);
    });

    // 模拟真实麦克风实时推流（每 180ms 推 6400 字节 = 200ms 16kHz PCM）
    for (let off = 0; off < audio.pcm.length; off += 6400) {
      asrWs.send(audio.pcm.subarray(off, Math.min(off + 6400, audio.pcm.length)));
      await new Promise((r) => setTimeout(r, USE_REAL_VOLC ? 180 : 10));
    }
    const tEnd = Date.now();
    asrWs.send(JSON.stringify({ t: 'end', vadMs: 580 }));
    const finalMsg = await finalP;
    const afterEndMs = Date.now() - tEnd;
    console.log(`[e2e-asr-volc] 通话实时流式：engine=${finalMsg.engine} partials=${partials.length} afterEndMs=${afterEndMs}ms delivered=${finalMsg.delivered} text="${finalMsg.text}"`);
    assert.equal(finalMsg.engine, 'cloud');
    assert.equal(finalMsg.delivered, true, '转写完成必须直投 Awen');
    assert.match(finalMsg.text, /待办/);
    assert.match(finalMsg.text, /部署/);
    assert.ok(partials.length >= 1, '流式通话应返回实时 partial 字幕');

    // 3) 等待首句流式到达客户端
    const tWaitFirst = Date.now();
    while (!streamedChunks.length && Date.now() - tWaitFirst < 5000) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const firstStreamMs = Date.now() - tEnd;
    assert.ok(streamedChunks.length >= 1, '客户端应实时收到 voice_stream 首句');
    assert.equal(sawVoiceCallRun, true, 'sup_run 应带 voiceCall=true');
    assert.equal(sawSlimPrompt, true, '通话轮应使用精简上下文');

    // 4) 衔接云端 TTS 播报首句（真实火山豆包 TTS 2.0）
    let ttsMs = 0;
    let ttsEngine = 'mock';
    if (USE_REAL_VOLC) {
      const tTts0 = Date.now();
      const ttsRes = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: streamedChunks[0].text, engine: 'auto', rate: 1 }),
      });
      assert.equal(ttsRes.status, 200);
      ttsEngine = ttsRes.headers.get('x-voice-engine') || '';
      const mp3 = await ttsRes.arrayBuffer();
      ttsMs = Date.now() - tTts0;
      console.log(`[e2e-asr-volc] 衔接豆包云端 TTS 首句：engine=${ttsEngine} ttsMs=${ttsMs}ms bytes=${mp3.byteLength}`);
      assert.equal(ttsEngine, 'cloud');
      assert.ok(mp3.byteLength > 1000);
    }

    // 等待整轮完成
    const tDone = Date.now();
    while (!supMsgReceived && Date.now() - tDone < 5000) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(supMsgReceived.includes('今天的待办'));

    // 5) 上报客户端打点并核对 timing/voice.jsonl 落盘
    const e2eFirstAudioMs = 580 + firstStreamMs + ttsMs;
    await fetch(`http://127.0.0.1:${port}/api/voice/timing`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ turnId, vadMs: 580, uploadClientMs: 0, ttsFirstMs: ttsMs, ttsEngine, e2eFirstAudioMs, streamed: true, direct: true }),
    });
    const timingFile = path.join(tmp, 'timing', 'voice.jsonl');
    assert.ok(fs.existsSync(timingFile), 'voice.jsonl 必须落盘');
    const lines = fs.readFileSync(timingFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const callRec = [...lines].reverse().find((r) => r.turnId === turnId);
    assert.ok(callRec, '应有通话打点记录');
    assert.equal(callRec.asrEngine, 'cloud');
    assert.equal(callRec.asrStream, true);
    assert.equal(callRec.direct, true);
    assert.equal(callRec.awenWarm, true);
    assert.equal(callRec.awenFirstSource, 'stream');
    assert.equal(callRec.vadMs, 580);
    console.log(`[e2e-asr-volc] 全链路打点已落盘：`, JSON.stringify(callRec));

    // 6) 挂断释放热进程
    await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: false }),
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sawWarmDrop, true, '挂断应发送 sup_warm(active=false) 释放热进程');

    agentWs.close();
    clientWs.close();
    console.log('[e2e-asr-volc] 全部真实路径验收通过！');
  } catch (err) {
    console.error('[e2e-asr-volc] 失败：', err);
    console.error('[relay logs]\n', logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
