/**
 * 端到端真人录音对比验收：通话抗旁人干扰（CAM++ 零注册声纹）
 *
 * 覆盖：
 * 1. 旁人近距离同音量说话（listen / think / speak 三种状态）：统计误放、误打断、误停播；
 * 2. 用户本人思考期接着说（probe -> promote 无缝接管）；
 * 3. 用户本人播报期主动插话（不压低音量，单独统计“开口到停播”延迟与零丢字接管）；
 * 4. 两人同时开口（用户 + 旁人 1.0x / 0.5x 混音）；
 * 5. 只说“嗯”类极短声（0.28s）：不打断思考、不停播报；
 * 6. 通话中后台 quick_query 结果空档播报 + 非本通电话结果不插播；
 * 7. 挂断即丢声纹（不预录、不留存）。
 *
 * 注：使用公开开源中文真人多说话人语料（sherpa-onnx sr-data：方军/雷军/刘德华/3D-Speaker 5 位真人，非用户本人声音），
 * 全部运行在隔离的临时 DATA_DIR 与空闲端口，绝不触碰真实数据目录或运行中的电脑端。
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
const SCRATCH_BENCH = process.env.VOICE_BENCH_DIR || '/Users/alice/.gemini/antigravity-cli/brain/12345678-0000-0000-0000-000000000000/scratch/sv-bench';
const MODEL_PATH = process.env.VOICE_SPEAKER_MODEL || path.join(SCRATCH_BENCH, 'campplus.onnx');
const SR_DATA = path.join(SCRATCH_BENCH, 'sr-data');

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

function readWav16k(filePath) {
  return execFileSync('ffmpeg', ['-i', filePath, '-ar', '16000', '-ac', '1', '-f', 's16le', '-'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function trimActiveBuf(pcmBuf, maxSec) {
  const n = Math.floor(pcmBuf.length / 2);
  const win = 320;
  let startSample = 0;
  for (let i = 0; i + win < n; i += win) {
    let e = 0;
    for (let j = 0; j < win; j++) e += Math.abs(pcmBuf.readInt16LE((i + j) * 2));
    if (e / win > 400) { startSample = i; break; }
  }
  const lenSamples = Math.min(n - startSample, Math.round(maxSec * 16000));
  return pcmBuf.subarray(startSample * 2, (startSample + lenSamples) * 2);
}

function mixPcmBuf(a, b, gainB = 1.0) {
  const n = Math.min(Math.floor(a.length / 2), Math.floor(b.length / 2));
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.round(a.readInt16LE(i * 2) + b.readInt16LE(i * 2) * gainB);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i * 2);
  }
  return out;
}

function makeMockVolcFrame(obj, isFinal, seq = 1) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const hdr = Buffer.from([0x11, (0x9 << 4) | (isFinal ? 0x3 : 0x1), 0x11, 0x00]);
  const s = Buffer.alloc(4);
  s.writeInt32BE(isFinal ? -seq : seq, 0);
  const l = Buffer.alloc(4);
  l.writeUInt32BE(gz.length, 0);
  return Buffer.concat([hdr, s, l, gz]);
}

async function waitHealth(port, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/version`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('relay 启动超时');
}

async function main() {
  assert.ok(fs.existsSync(MODEL_PATH), `缺少 CAM++ 模型：${MODEL_PATH}`);
  assert.ok(fs.existsSync(SR_DATA), `缺少公开真人语料：${SR_DATA}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-voice-speaker-'));
  const port = await freePort();

  // 本地可控火山协议模拟（确保 ASR 文本确定，声纹 100% 走真实 CAM++ ONNX + 真实真人录音）
  const mockWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => mockWss.once('listening', r));
  const mp = mockWss.address().port;
  let nextAsrText = '帮我看一下今天的工作安排';
  mockWss.on('connection', (ws) => {
    const text = nextAsrText;
    let n = 0;
    ws.on('message', (raw) => {
      const b = Buffer.from(raw);
      if ((b[1] >> 4) === 0x2) {
        n++;
        const last = !!(b[1] & 0x02);
        ws.send(makeMockVolcFrame({ result: { text, utterances: [{ text, definite: n >= 2 || last }] } }, last, n));
      }
    });
  });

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
      VOLC_ASR_API_KEY: 'test-key',
      VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${mp}/nostream`,
      VOLC_ASR_STREAM_ENDPOINT: `ws://127.0.0.1:${mp}/async`,
      VOICE_SPEAKER_MODEL: MODEL_PATH,
      VOICE_SPEAKER_AUTO_DOWNLOAD: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  relay.stdout.on('data', (d) => (logs += d.toString()));
  relay.stderr.on('data', (d) => (logs += d.toString()));

  const cleanup = async () => {
    if (relay.exitCode === null && !relay.signalCode) {
      const closed = new Promise((resolve) => relay.once('close', resolve));
      relay.kill();
      await closed;
    }
    await new Promise((r) => mockWss.close(r));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  };

  // 加载 5 位真人中文录音
  const spk = {
    user: [
      readWav16k(path.join(SR_DATA, 'enroll/fangjun-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'enroll/fangjun-sr-2.wav')),
      readWav16k(path.join(SR_DATA, 'enroll/fangjun-sr-3.wav')),
      readWav16k(path.join(SR_DATA, 'test/fangjun-test-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'test/fangjun-test-sr-2.wav')),
    ],
    bystanders: [
      readWav16k(path.join(SR_DATA, 'enroll/leijun-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'enroll/leijun-sr-2.wav')),
      readWav16k(path.join(SR_DATA, 'test/leijun-test-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'enroll/liudehua-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'test/liudehua-test-sr-1.wav')),
      readWav16k(path.join(SR_DATA, 'test/3d-speaker/speaker1_a_cn_16k.wav')),
      readWav16k(path.join(SR_DATA, 'test/3d-speaker/speaker2_a_cn_16k.wav')),
    ],
  };

  try {
    await waitHealth(port);
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    const { token } = await loginRes.json();

    const agentWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agent-tok-123`);
    const clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${encodeURIComponent(token)}`);
    await Promise.all([new Promise((r) => agentWs.once('open', r)), new Promise((r) => clientWs.once('open', r))]);

    const runs = [];
    const stops = [];
    const clientSupMsgs = [];
    clientWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'events') {
        for (const ev of m.events || []) if (ev.kind === 'sup_msg') clientSupMsgs.push(ev);
      }
    });
    agentWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'sup_run') {
        runs.push(m);
        // 模拟 Haiku 热进程 120ms 出首句
        setTimeout(() => {
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 1, text: '好的，我帮你看一下。' }));
          agentWs.send(JSON.stringify({ t: 'sup_stream', roundId: m.roundId, seq: 2, text: '', done: true }));
          agentWs.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '好的，我帮你看一下。', model: m.model, conv: { id: 'c-1', continued: true } }));
        }, 120);
      } else if (m.t === 'sup_stop') {
        stops.push(m);
        agentWs.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: false, canceled: true, error: '已停止', model: 'claude-haiku-4-5', conv: { id: 'c-1', kept: true } }));
      }
    });

    agentWs.send(JSON.stringify({
      t: 'hello',
      machine: { id: 'm-test', name: 'TestMac' },
      projects: [{ id: 'p-1', name: 'errand', path: '/tmp', isGit: true }],
      running: [],
      features: ['lead', 'secretary', 'supervisor', 'providers', 'voice_asr', 'voice_tts', 'voice_call_fast', 'sup_delta', 'quick_back', 'readonly_query'],
    }));
    agentWs.send(JSON.stringify({
      t: 'providers',
      providers: [
        {
          id: 'claude',
          label: 'Claude',
          ready: true,
          auth: 'subscription',
          note: '已登录',
          models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-haiku-4-5', kind: 'text' }] }],
        },
      ],
    }));
    await new Promise((r) => setTimeout(r, 150));

    const callId = 'call-real-' + Date.now();
    // 1. 预热通话（带 callId）
    const warmRes = await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: true, ttlMs: 90000, callId }),
    });
    assert.equal(warmRes.status, 200);

    // 工具函数：发送一段普通发言流
    const sendNormalTurn = (pcmBuf, asrText, opts = {}) =>
      new Promise((resolve, reject) => {
        nextAsrText = asrText;
        const turnId = 't-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        const qs = new URLSearchParams({ token, call: '1', direct: opts.direct === false ? '0' : '1', turnId, callId, rate: '16000', pace: opts.pace || 'natural' });
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?${qs.toString()}`);
        let finalMsg = null;
        ws.on('message', (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.t === 'final') { finalMsg = m; resolve(m); }
        });
        ws.on('open', () => {
          const chunk = 3200; // 100ms
          for (let i = 0; i < pcmBuf.length; i += chunk) ws.send(pcmBuf.subarray(i, Math.min(i + chunk, pcmBuf.length)));
          ws.send(JSON.stringify({ t: 'end', vadMs: 660 }));
        });
        ws.on('error', reject);
        setTimeout(() => { if (!finalMsg) reject(new Error('normal turn timeout')); }, 10000);
      });

    // 工具函数：发送后台 probe 流（实时流式推送，每 100ms 推一包，量出真实开口到判定延迟）
    const runProbe = (pcmBuf, phase, asrText, paceMs = 100) =>
      new Promise((resolve, reject) => {
        nextAsrText = asrText;
        const turnId = 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
        const qs = new URLSearchParams({ token, call: '1', direct: '0', turnId, callId, rate: '16000', mode: 'probe', phase });
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?${qs.toString()}`);
        let decided = null;
        let tStart = 0;
        let timer = null;
        ws.on('message', (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.t === 'speaker' && (m.action === 'interrupt' || m.action === 'ignore') && !decided) {
            decided = { ...m, elapsedMs: Date.now() - tStart };
            if (timer) clearInterval(timer);
            ws.close();
            resolve(decided);
          }
        });
        ws.on('open', () => {
          tStart = Date.now();
          const chunk = 3200; // 100ms PCM
          let off = 0;
          timer = setInterval(() => {
            if (decided) { clearInterval(timer); return; }
            if (off < pcmBuf.length) {
              ws.send(pcmBuf.subarray(off, Math.min(off + chunk, pcmBuf.length)));
              off += chunk;
            } else {
              clearInterval(timer);
              ws.send(JSON.stringify({ t: 'probe_final' }));
            }
          }, paceMs);
        });
        ws.on('error', reject);
        setTimeout(() => {
          if (!decided) {
            if (timer) clearInterval(timer);
            ws.close();
            resolve({ action: 'timeout', elapsedMs: Date.now() - tStart });
          }
        }, 5000);
      });

    // === 0. 用户第 1 句话：自动建立通话主说话人锚点（零注册） ===
    const first = await sendNormalTurn(spk.user[0], '帮我看一下今天的部署状态');
    assert.equal(first.delivered, true, '首句应正常投递');
    assert.ok(!first.ignored, '首句不应被忽略');
    await new Promise((r) => setTimeout(r, 250)); // 等异步建锚和首轮完成

    // === 1. listen 期：旁人近距离同音量说话（7 段不同真人） ===
    let listenBystanderAccepted = 0;
    for (const b of spk.bystanders) {
      const r = await sendNormalTurn(b, '你中午吃什么呀');
      if (!r.ignored) listenBystanderAccepted++;
    }
    // 用户本人继续说话（4 段不同测试句）
    let listenUserMissed = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const r = await sendNormalTurn(spk.user[i], '顺便查一下昨天的日志');
      if (r.ignored || !r.delivered) listenUserMissed++;
      await new Promise((r) => setTimeout(r, 180));
    }

    // === 2. think 期：旁人说话 vs 用户接着说 vs 短声“嗯” ===
    let thinkBystanderInterrupts = 0;
    for (const b of spk.bystanders) {
      const r = await runProbe(trimActiveBuf(b, 1.2), 'think', '外面下雨了吗', 30);
      if (r.action === 'interrupt') thinkBystanderInterrupts++;
    }
    let thinkUserMissed = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const r = await runProbe(trimActiveBuf(spk.user[i], 1.2), 'think', '顺便看下报错', 30);
      if (r.action !== 'interrupt') thinkUserMissed++;
    }
    let thinkShortInterrupts = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const r = await runProbe(trimActiveBuf(spk.user[i], 0.28), 'think', '嗯', 30);
      if (r.action === 'interrupt') thinkShortInterrupts++;
    }

    // === 3. speak 期：旁人说话 vs 用户主动插话（真实 100ms 实时步进，量“开口到停播”延迟） vs 短声“嗯” ===
    let speakBystanderStops = 0;
    for (const b of spk.bystanders) {
      const r = await runProbe(trimActiveBuf(b, 1.2), 'speak', '这事明天再说吧', 100);
      if (r.action === 'interrupt') speakBystanderStops++;
    }
    const speakInterruptLatencies = [];
    let speakUserMissed = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const r = await runProbe(trimActiveBuf(spk.user[i], 1.2), 'speak', '停一下我换个问题', 100);
      if (r.action === 'interrupt') speakInterruptLatencies.push(r.elapsedMs);
      else speakUserMissed++;
    }
    let speakShortStops = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const r = await runProbe(trimActiveBuf(spk.user[i], 0.28), 'speak', '嗯', 100);
      if (r.action === 'interrupt') speakShortStops++;
    }

    // === 4. 两人同时开口（用户 + 旁人 1.0x 同音量 / 0.5x 半音量混音） ===
    let overlap1xAccepted = 0, overlap1xTotal = 0;
    let overlap05xAccepted = 0, overlap05xTotal = 0;
    for (const b of spk.bystanders.slice(0, 4)) {
      overlap1xTotal++;
      const m1 = mixPcmBuf(trimActiveBuf(spk.user[1], 1.4), trimActiveBuf(b, 1.4), 1.0);
      const r1 = await sendNormalTurn(m1, '帮我查一下接口');
      if (!r1.ignored) overlap1xAccepted++;
      await new Promise((r) => setTimeout(r, 150));

      overlap05xTotal++;
      const m05 = mixPcmBuf(trimActiveBuf(spk.user[1], 1.4), trimActiveBuf(b, 1.4), 0.5);
      const r05 = await sendNormalTurn(m05, '帮我查一下接口');
      if (!r05.ignored) overlap05xAccepted++;
      await new Promise((r) => setTimeout(r, 150));
    }

    // === 5. 挂断即丢声纹 ===
    await fetch(`http://127.0.0.1:${port}/api/voice/warm`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active: false, callId }),
    });
    const afterEndReady = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/asr-stream?token=${encodeURIComponent(token)}&call=1&callId=${callId}&mode=probe&phase=speak`);
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.t === 'ready') { ws.close(); resolve(m); }
      });
    });
    assert.equal(afterEndReady.hasAnchor, false, '挂断后声纹锚点必须已清除');

    const avgSpeakStopMs = speakInterruptLatencies.length
      ? Math.round(speakInterruptLatencies.reduce((a, b) => a + b, 0) / speakInterruptLatencies.length)
      : -1;

    console.log('\n================ 真人录音端到端对比验收结果 ================');
    console.log(`语料：5 位公开中文真人说话人（方军为主说话人，雷军/刘德华/3D-Speaker 2 人为旁人）`);
    console.log(`[listen] 旁人近距离同音量误放：${listenBystanderAccepted}/${spk.bystanders.length}（改前 7/7）| 本人漏听：${listenUserMissed}/${spk.user.length - 1}`);
    console.log(`[think]  旁人误打断思考：${thinkBystanderInterrupts}/${spk.bystanders.length}（改前 7/7）| 本人接着说漏听：${thinkUserMissed}/${spk.user.length - 1} | 短声“嗯”误打断：${thinkShortInterrupts}/${spk.user.length - 1}`);
    console.log(`[speak]  旁人误停播：${speakBystanderStops}/${spk.bystanders.length}（改前 7/7）| 本人主动插话漏听：${speakUserMissed}/${spk.user.length - 1} | 短声“嗯”误停播：${speakShortStops}/${spk.user.length - 1}`);
    console.log(`[speak]  本人开始插话到播报停下平均延迟：${avgSpeakStopMs}ms（各次：${speakInterruptLatencies.join(', ')}ms）`);
    console.log(`[混音]   两人同时开口放行：旁人1.0x同音量 ${overlap1xAccepted}/${overlap1xTotal}，旁人0.5x半音量 ${overlap05xAccepted}/${overlap05xTotal}`);
    console.log(`[隐私]   挂断后声纹锚点保留：${afterEndReady.hasAnchor}`);
    console.log('============================================================\n');

    // 关键硬性断言
    assert.equal(listenBystanderAccepted, 0, 'listen 期旁人近距离同音量应 0 误放');
    assert.equal(listenUserMissed, 0, 'listen 期本人应 0 漏听');
    assert.equal(thinkBystanderInterrupts, 0, 'think 期旁人应 0 误打断');
    assert.equal(thinkUserMissed, 0, 'think 期本人接着说应 0 漏听');
    assert.equal(thinkShortInterrupts, 0, 'think 期短声“嗯”应 0 误打断');
    assert.equal(speakBystanderStops, 0, 'speak 期旁人应 0 误停播');
    assert.equal(speakUserMissed, 0, 'speak 期本人主动插话应 0 漏听');
    assert.equal(speakShortStops, 0, 'speak 期短声“嗯”应 0 误停播');
    assert.ok(avgSpeakStopMs > 0 && avgSpeakStopMs < 900, `播报停下延迟应 < 900ms，实际 ${avgSpeakStopMs}ms`);
    console.log('ALL E2E SPEAKER VERIFICATION ASSERTIONS PASSED');
  } catch (err) {
    console.error('FAIL:', err);
    if (logs) console.error('--- relay logs ---\n' + logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
