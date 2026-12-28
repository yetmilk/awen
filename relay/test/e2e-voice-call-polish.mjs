/**
 * 真人音频 + 真实 HTTP/LiveKit 端到端验收：
 * 1. 固定声纹 API（POST/GET/DELETE /api/voice/speaker-profile + /api/voice/caps）真实 CAM++ ONNX 录入、持久化与删除；
 * 2. 启用固定声纹后，LiveKit 通话接通第 1 句旁人（leijun）即被拦截，本人（fangjun）首句即通过，且挂断后固定声纹不丢失；
 * 3. 未录固定声纹 + 嘈杂环境底噪下，接通初期的短促旁人碎词（"Mini."）与低信噪比远场旁人被过滤且绝不污染零注册声纹底板，
 *    随后本人近场清晰发言正常建底板并进入对话；
 * 4. 长首句流式分句出声：首个分句（~20 字）到达即推入 Volc TTS 开始出声，不等 60 字长句写完。
 *
 * 全部运行在隔离临时目录与空闲端口，绝不触碰真实数据目录。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer } from 'ws';
import { computeFrameRms, LiveKitCallSession } from '../src/livekitcall.ts';
import { createVoice } from '../src/voicemsg.ts';
import { pcmToWav } from '../src/volcasr.ts';
import { VoiceTimings } from '../src/voicetiming.ts';

const SCRATCH_BENCH = process.env.VOICE_BENCH_DIR || '/Users/alice/.gemini/antigravity-cli/brain/12345678-0000-0000-0000-000000000000/scratch/sv-bench';
const MODEL_PATH = process.env.VOICE_SPEAKER_MODEL || path.join(SCRATCH_BENCH, 'campplus.onnx');
const SR_DATA = path.join(SCRATCH_BENCH, 'sr-data');

function readWav16kInt16(filePath) {
  const buf = execFileSync('ffmpeg', ['-i', filePath, '-ar', '16000', '-ac', '1', '-f', 's16le', '-'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const n = Math.floor(buf.length / 2);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}

function int16ToBuf(arr) {
  const b = Buffer.alloc(arr.length * 2);
  for (let i = 0; i < arr.length; i++) b.writeInt16LE(arr[i], i * 2);
  return b;
}

function scaleInt16(arr, factor) {
  const out = new Int16Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    out[i] = Math.max(-32768, Math.min(32767, Math.round(arr[i] * factor)));
  }
  return out;
}

function trimActiveInt16(pcm, maxSec) {
  const win = 320;
  let start = 0;
  for (let i = 0; i + win < pcm.length; i += win) {
    let e = 0;
    for (let j = 0; j < win; j++) e += Math.abs(pcm[i + j]);
    if (e / win > 450) {
      start = i;
      break;
    }
  }
  const len = Math.min(pcm.length - start, Math.round(maxSec * 16000));
  return pcm.subarray(start, start + len);
}

function makeNoiseInt16(sec, amp = 450) {
  const n = Math.floor(16000 * sec);
  const out = new Int16Array(n);
  let seed = 1337;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    out[i] = Math.round(((seed / 0x7fffffff) * 2 - 1) * amp);
  }
  return out;
}

function makeMockVolcAsrFrame(obj, isFinal, seq = 1) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const hdr = Buffer.from([0x11, (0x9 << 4) | (isFinal ? 0x3 : 0x1), 0x11, 0x00]);
  const s = Buffer.alloc(4);
  s.writeInt32BE(isFinal ? -seq : seq, 0);
  const l = Buffer.alloc(4);
  l.writeUInt32BE(gz.length, 0);
  return Buffer.concat([hdr, s, l, gz]);
}

async function main() {
  assert.ok(fs.existsSync(MODEL_PATH), `缺少 CAM++ 模型：${MODEL_PATH}`);
  assert.ok(fs.existsSync(SR_DATA), `缺少公开真人语料：${SR_DATA}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-voice-polish-'));
  const timingDir = path.join(tmpDir, 'timing');

  const userEnrollPcm = trimActiveInt16(readWav16kInt16(path.join(SR_DATA, 'enroll/fangjun-sr-1.wav')), 3.2);
  const userTestPcm = trimActiveInt16(readWav16kInt16(path.join(SR_DATA, 'test/fangjun-test-sr-1.wav')), 2.4);
  const bystanderPcm = trimActiveInt16(readWav16kInt16(path.join(SR_DATA, 'enroll/leijun-sr-1.wav')), 2.2);

  // 1. 启动真实 createVoice HTTP 服务，测试固定声纹 API 全流程
  const voice = createVoice({
    dataDir: tmpDir,
    env: { VOICE_SPEAKER_MODEL: MODEL_PATH, VOICE_SPEAKER_AUTO_DOWNLOAD: '0' },
    machines: () => [],
  });
  const apiSrv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const handled = await voice.handle(req, res, url, 'acc-polish');
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => apiSrv.listen(0, '127.0.0.1', r));
  const apiPort = apiSrv.address().port;

  // 2. 启动可控本地 ASR & TTS 服务
  let nextAsrText = '';
  const asrWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => asrWss.once('listening', r));
  const asrPort = asrWss.address().port;
  asrWss.on('connection', (ws) => {
    const text = nextAsrText;
    let seq = 0;
    ws.on('message', (raw) => {
      const b = Buffer.from(raw);
      if ((b[1] >> 4) === 0x2) {
        seq++;
        const last = !!(b[1] & 0x02);
        ws.send(makeMockVolcAsrFrame({ result: { text, utterances: [{ text, definite: seq >= 2 || last }] } }, last, seq));
      }
    });
  });

  const ttsTexts = [];
  const ttsSrv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      ttsTexts.push(body?.req_params?.text || '');
    } catch {}
    res.writeHead(200, { 'content-type': 'text/plain' });
    const pcm20ms = Buffer.alloc(480 * 2, 7);
    res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
    res.end(JSON.stringify({ code: 20000000 }) + '\n');
  });
  await new Promise((r) => ttsSrv.listen(0, '127.0.0.1', r));
  const ttsPort = ttsSrv.address().port;

  const makeSession = (roomName) => {
    const delivered = [];
    const timings = new VoiceTimings(timingDir, Date.now, () => {});
    const sess = new LiveKitCallSession(
      roomName,
      'acc-polish',
      'ws://127.0.0.1:7880',
      'fake-token',
      {
        getVolcTts: () => ({
          authMode: 'apiKey',
          apiKey: 'fake-key',
          resourceId: 'seed-tts-2.0',
          speaker: 'zh_female_vv_uranus_bigtts',
          endpoint: `http://127.0.0.1:${ttsPort}/tts`,
          source: 'env',
        }),
        getVolcAsr: () => ({
          authMode: 'apiKey',
          apiKey: 'fake-key',
          resourceId: 'volc.seedasr.sauc.duration',
          endpoint: `ws://127.0.0.1:${asrPort}/nostream`,
          streamEndpoint: `ws://127.0.0.1:${asrPort}/async`,
          source: 'env',
        }),
        speakerManager: voice.speakerManager,
        timings,
        warmCall: () => {},
        deliverTurn: (acc, input) => {
          const roundId = `rd-${delivered.length + 1}`;
          delivered.push({ text: input.text, turnId: input.turnId, roundId });
          timings.bindRound(acc, input.turnId, roundId);
          return { delivered: true, roundId };
        },
        cancelTurn: () => {},
      },
      '',
      'zh_female_vv_uranus_bigtts',
      1.0,
      'natural',
      null,
      () => {},
    );
    sess.vad = {
      mode: 'energy-e2e',
      reset() {},
      async processFrame512(chunk) {
        return computeFrameRms(chunk) >= 0.015 ? 0.92 : 0.05;
      },
    };
    sess.rtcMod = { AudioFrame: class { constructor(data, sr, ch, samples) { this.data = data; } } };
    sess.audioSource = { captureFrame: async () => {}, waitForPlayout: async () => {}, clearQueue: () => {}, close: async () => {} };
    sess.sendUi = () => {};
    return { sess, delivered };
  };

  const feed = async (sess, pcm) => {
    for (let off = 0; off + 512 <= pcm.length; off += 512) {
      await sess.onAudioFrame512(pcm.subarray(off, off + 512));
    }
  };
  const silence = (sec) => new Int16Array(Math.floor(16000 * sec));

  try {
    // === 场景 1：固定声纹录入 API（真实 CAM++ ONNX 提取）===
    const initCaps = await (await fetch(`http://127.0.0.1:${apiPort}/api/voice/caps`)).json();
    assert.equal(initCaps.speakerProfile.enrolled, false, '初始未录入固定声纹');

    const enrollWav = pcmToWav(int16ToBuf(userEnrollPcm), 16000, 1, 16);
    const rPost = await fetch(`http://127.0.0.1:${apiPort}/api/voice/speaker-profile?rate=16000`, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: enrollWav,
    });
    assert.equal(rPost.status, 200, '固定声纹 POST 应成功');
    const postData = await rPost.json();
    assert.equal(postData.enrolled, true);
    assert.ok(postData.voicedSec >= 1.2);

    const afterCaps = await (await fetch(`http://127.0.0.1:${apiPort}/api/voice/caps`)).json();
    assert.equal(afterCaps.speakerProfile.enrolled, true, '/api/voice/caps 应立刻反映固定声纹已录入');

    // === 场景 2：固定声纹接通第 1 句就拦旁人、认本人 ===
    const c1 = makeSession('room-fixed-1');
    nextAsrText = '旁边同事随便说了一句话。';
    await feed(c1.sess, bystanderPcm);
    await feed(c1.sess, silence(1.0));
    assert.equal(c1.delivered.length, 0, '启用固定声纹后，接通第 1 句旁人应被直接拦截');

    nextAsrText = '帮我看一下今天的部署情况。';
    await feed(c1.sess, userTestPcm);
    await feed(c1.sess, silence(1.0));
    assert.equal(c1.delivered.length, 1, '本人第 1 句应立即识别并投递');

    // === 场景 3：首句分句快速出声（未到句号、首分句 >=10 字即推 TTS）===
    const d1 = c1.delivered[0];
    ttsTexts.length = 0;
    c1.sess.onVoiceStream({
      voiceTurnId: d1.turnId,
      roundId: d1.roundId,
      text: '不是认我的声音，现在已经认准你的声音了——要真是误锁成我的声音',
    });
    for (let i = 0; i < 30 && ttsTexts.length === 0; i++) await new Promise((r) => setTimeout(r, 15));
    assert.ok(ttsTexts.length >= 1, '长首句到达首个分句时应立刻启动 TTS，不等句号/60字');
    assert.equal(ttsTexts[0], '不是认我的声音，现在已经认准你的声音了——');
    await c1.sess.close('done');
    assert.equal(voice.speakerManager.hasFixedProfile('acc-polish'), true, '挂断后固定声纹必须保留');

    // === 场景 4：删除固定声纹，测试未注册嘈杂环境下零注册门限 ===
    const rDel = await fetch(`http://127.0.0.1:${apiPort}/api/voice/speaker-profile`, { method: 'DELETE' });
    assert.equal(rDel.status, 200);
    assert.equal(voice.speakerManager.hasFixedProfile('acc-polish'), false);

    const c2 = makeSession('room-zeroreg-noisy');
    // 先喂 1 秒环境底噪（RMS ~0.008）建立环境底噪估计
    await feed(c2.sess, makeNoiseInt16(1.0, 450));
    assert.ok(c2.sess.ambientRms > 0.004, `应建立环境底噪基线，实际 ${c2.sess.ambientRms}`);

    // 接通初期旁人极短碎词 "Mini."（0.45s）-> 过滤且不锁锚点
    nextAsrText = 'Mini.';
    await feed(c2.sess, bystanderPcm.subarray(0, Math.floor(16000 * 0.45)));
    await feed(c2.sess, silence(1.0));
    assert.equal(c2.delivered.length, 0, '未建锚前极短碎词 "Mini." 应被过滤');
    assert.equal(voice.speakerManager.hasAnchor('acc-polish', 'room-zeroreg-noisy'), false, '"Mini." 绝不能锁成声纹底板');

    // 远处低信噪比旁人（缩放至 ~0.011 < ambient*1.9）-> 连开口门限都不触发
    nextAsrText = 'online CK 我不知道。';
    await feed(c2.sess, scaleInt16(bystanderPcm, 0.12));
    await feed(c2.sess, silence(1.0));
    assert.equal(c2.delivered.length, 0, '远场低音量旁人不应触发接通初期误收');
    assert.equal(voice.speakerManager.hasAnchor('acc-polish', 'room-zeroreg-noisy'), false, '远场旁人绝不能锁成声纹底板');

    // 本人近场清晰完整发言 -> 正常投递并建立零注册底板
    nextAsrText = '你能听到我说话吗，帮我看一下部署。';
    await feed(c2.sess, userTestPcm);
    await feed(c2.sess, silence(1.0));
    assert.equal(c2.delivered.length, 1, '本人近场清晰发言应正常投递');
    assert.equal(voice.speakerManager.hasAnchor('acc-polish', 'room-zeroreg-noisy'), true, '本人近场清晰首句应成功建立零注册底板');
    await c2.sess.close('done');

    console.log('✅ e2e-voice-call-polish 全部通过（固定声纹真实 CAM++ 录入/首句拦旁人 + 零注册噪声过滤 + 首分句快出声）');
  } finally {
    await voice.speakerManager.clearCall('acc-polish');
    apiSrv.closeAllConnections?.();
    apiSrv.close();
    ttsSrv.closeAllConnections?.();
    ttsSrv.close();
    for (const c of asrWss.clients) c.terminate();
    await new Promise((r) => asrWss.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ e2e-voice-call-polish 失败:', err);
  process.exit(1);
});
