/**
 * 端到端真人录音验收：LiveKit 实时语音通话接入 CAM++ 零注册声纹 + 后台探测防误打断
 *
 * 覆盖真实 LiveKitCallSession 逐帧（512 采样 = 32ms @ 16kHz）完整链路：
 * 1. 首句自动建主说话人锚点 + 正常流式 TTS 出声 + voice.jsonl 打点；
 * 2. listening 期：7 段近距离同音量旁人全部拦截 + 本人全部放行；
 * 3. thinking 期：旁人近距离插话不打断思考、主说话人短声“嗯”不打断思考、主说话人新指令/打断词生效；
 * 4. speaking 期：旁人插话不停播、主说话人短声“嗯”不停播、主说话人主动插话低延迟停播且零丢字接管；
 * 5. 挂断即清零声纹锚点（零留存）。
 *
 * 全部运行在隔离的临时 DATA_DIR 与空闲端口，绝不触碰真实数据目录或运行中的电脑端。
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
import { CallSpeakerManager, createCamppEmbedder } from '../src/speakersv.ts';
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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-livekit-speaker-'));
  const timingDir = path.join(tmpDir, 'timing');

  let nextAsrText = '帮我看一下今天的部署状态';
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

  let ttsHold = false;
  let ttsWaiters = [];
  const releaseTts = () => {
    const list = ttsWaiters;
    ttsWaiters = [];
    for (const fn of list) fn();
  };
  const ttsSrv = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'text/plain' });
    const pcm20ms = Buffer.alloc(480 * 2, 7);
    res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
    if (ttsHold) {
      await new Promise((r) => {
        ttsWaiters.push(r);
        res.once('close', r);
      });
    }
    if (!res.writableEnded) {
      res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
      res.end(JSON.stringify({ code: 20000000 }) + '\n');
    }
  });
  await new Promise((r) => ttsSrv.listen(0, '127.0.0.1', r));
  const ttsPort = ttsSrv.address().port;

  const spk = {
    user: [
      readWav16kInt16(path.join(SR_DATA, 'enroll/fangjun-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'enroll/fangjun-sr-2.wav')),
      readWav16kInt16(path.join(SR_DATA, 'enroll/fangjun-sr-3.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/fangjun-test-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/fangjun-test-sr-2.wav')),
    ],
    bystanders: [
      readWav16kInt16(path.join(SR_DATA, 'enroll/leijun-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'enroll/leijun-sr-2.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/leijun-test-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'enroll/liudehua-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/liudehua-test-sr-1.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/3d-speaker/speaker1_a_cn_16k.wav')),
      readWav16kInt16(path.join(SR_DATA, 'test/3d-speaker/speaker2_a_cn_16k.wav')),
    ],
  };

  const embedder = createCamppEmbedder({ modelPath: MODEL_PATH, autoDownload: false, idleReleaseMs: 0 });
  const speakerMgr = new CallSpeakerManager(embedder);
  await embedder.ensureReady();

  const timings = new VoiceTimings(timingDir, Date.now, () => {});
  const delivered = [];
  const canceled = [];
  let capturedFrames = 0;
  let clearQueueCount = 0;

  const sess = new LiveKitCallSession(
    'awen-lk-e2e-real',
    'acc-real',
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
      speakerManager: speakerMgr,
      timings,
      warmCall: () => {},
      deliverTurn: (acc, input) => {
        const roundId = `rd-${delivered.length + 1}`;
        delivered.push({ text: input.text, turnId: input.turnId, roundId });
        timings.bindRound(acc, input.turnId, roundId);
        return { delivered: true, roundId };
      },
      cancelTurn: (_acc, input) => {
        canceled.push(input);
      },
    },
    '',
    'zh_female_vv_uranus_bigtts',
    1.0,
    'natural',
    null,
    () => {},
  );

  // 真实真人音频走自适应能量 VAD 判定语音帧 + 100% 真实 CAM++ ONNX 声纹识别
  sess.vad = {
    mode: 'energy-e2e',
    reset() {},
    async processFrame512(chunk) {
      return computeFrameRms(chunk) >= 0.012 ? 0.92 : 0.05;
    },
  };
  sess.rtcMod = {
    AudioFrame: class {
      constructor(data, sr, ch, samples) {
        this.data = data;
        this.sr = sr;
        this.ch = ch;
        this.samples = samples;
      }
    },
  };
  sess.audioSource = {
    captureFrame: async () => {
      capturedFrames++;
    },
    waitForPlayout: async () => {},
    clearQueue: () => {
      clearQueueCount++;
    },
    close: async () => {},
  };
  sess.sendUi = () => {};

  const feedFrames = async (pcm, paceMs = 0) => {
    for (let off = 0; off + 512 <= pcm.length; off += 512) {
      await sess.onAudioFrame512(pcm.subarray(off, off + 512));
      if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
    }
  };
  const feedSilence = async (sec) => feedFrames(new Int16Array(Math.floor(16000 * sec)));

  const completeTurnAndReturnToListen = async (turn) => {
    ttsHold = false;
    releaseTts();
    timings.markAwenFirst(turn.roundId, 'stream');
    sess.onVoiceStream({ voiceTurnId: turn.turnId, roundId: turn.roundId, text: '好的，已经帮你确认好了。' });
    sess.onSupMsg({ voiceTurnId: turn.turnId, text: '好的，已经帮你确认好了。' });
    for (let i = 0; i < 60 && sess.state !== 'listening'; i++) await new Promise((r) => setTimeout(r, 20));
    timings.markAwenDone(turn.roundId, { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true });
    assert.equal(sess.state, 'listening', '回复播完应回到 listening');
  };

  try {
    // === 1. 首句建锚点 + 正常流式出声 ===
    nextAsrText = '帮我看一下今天的部署状态。';
    await feedFrames(trimActiveInt16(spk.user[0], 2.5));
    await feedSilence(1.1);
    assert.equal(delivered.length, 1, '首句应投递给 Awen');
    assert.equal(speakerMgr.hasAnchor('acc-real', 'awen-lk-e2e-real'), true, '首句后必须已建立真实 CAM++ 声纹锚点');
    await completeTurnAndReturnToListen(delivered[0]);
    assert.ok(capturedFrames >= 2, '首轮应真实推流 TTS PCM 音频');

    // === 2. listening 期：7 段旁人近距离同音量 vs 4 段本人 ===
    let listenBystanderAccepted = 0;
    for (const b of spk.bystanders) {
      const before = delivered.length;
      nextAsrText = '你中午吃什么呀。';
      await feedFrames(trimActiveInt16(b, 2.0));
      await feedSilence(1.1);
      if (delivered.length > before) {
        listenBystanderAccepted++;
        await completeTurnAndReturnToListen(delivered[delivered.length - 1]);
      }
    }

    let listenUserMissed = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const before = delivered.length;
      nextAsrText = '顺便查一下昨天的日志。';
      await feedFrames(trimActiveInt16(spk.user[i], 2.0));
      await feedSilence(1.1);
      if (delivered.length === before) {
        listenUserMissed++;
      } else {
        await completeTurnAndReturnToListen(delivered[delivered.length - 1]);
      }
    }

    // === 3. thinking 期：旁人 7 段 vs 主说话人短声“嗯” vs 主说话人打断 ===
    nextAsrText = '帮我核对一下线上状态。';
    await feedFrames(trimActiveInt16(spk.user[1], 1.8));
    await feedSilence(1.1);
    assert.equal(sess.state, 'thinking');

    let thinkBystanderInterrupts = 0;
    for (const b of spk.bystanders) {
      const beforeCancel = canceled.length;
      nextAsrText = '外面下雨了吗';
      await feedFrames(trimActiveInt16(b, 1.4), 2);
      await feedSilence(0.5);
      if (canceled.length > beforeCancel) {
        thinkBystanderInterrupts++;
        break;
      }
    }

    let thinkShortInterrupts = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const beforeCancel = canceled.length;
      nextAsrText = '嗯';
      await feedFrames(trimActiveInt16(spk.user[i], 0.28), 2);
      await feedSilence(0.5);
      if (canceled.length > beforeCancel) thinkShortInterrupts++;
    }

    // 主说话人 thinking 期明确打断
    const cancelBeforeThinkBarge = canceled.length;
    nextAsrText = '停一下，先别查那个。';
    await feedFrames(trimActiveInt16(spk.user[2], 1.4), 2);
    assert.equal(canceled.length, cancelBeforeThinkBarge + 1, 'thinking 期主说话人明确打断必须生效');
    assert.equal(sess.state, 'user_speaking');
    await feedSilence(1.1);
    assert.equal(delivered[delivered.length - 1].text, '停一下，先别查那个。');

    // === 4. speaking 期：旁人 7 段不停播 + 短声“嗯”不停播 + 主说话人插话低延迟停播 ===
    ttsHold = true;
    const speakTurn = delivered[delivered.length - 1];
    timings.markAwenFirst(speakTurn.roundId, 'stream');
    sess.onVoiceStream({ voiceTurnId: speakTurn.turnId, roundId: speakTurn.roundId, text: '好的，我暂停之前的查询，现在说你的新问题吧。' });
    sess.onSupMsg({ voiceTurnId: speakTurn.turnId, text: '好的，我暂停之前的查询，现在说你的新问题吧。' });
    for (let i = 0; i < 40 && sess.state !== 'speaking'; i++) await new Promise((r) => setTimeout(r, 15));
    assert.equal(sess.state, 'speaking');

    let speakBystanderStops = 0;
    for (const b of spk.bystanders) {
      const beforeClear = clearQueueCount;
      nextAsrText = '这事明天再说吧';
      await feedFrames(trimActiveInt16(b, 1.4), 2);
      await feedSilence(0.5);
      if (clearQueueCount > beforeClear || sess.state !== 'speaking') {
        speakBystanderStops++;
        break;
      }
    }

    let speakShortStops = 0;
    for (let i = 1; i < spk.user.length; i++) {
      const beforeClear = clearQueueCount;
      nextAsrText = '嗯';
      await feedFrames(trimActiveInt16(spk.user[i], 0.28), 2);
      await feedSilence(0.5);
      if (clearQueueCount > beforeClear || sess.state !== 'speaking') speakShortStops++;
    }

    // 主说话人 speaking 期实时步进（32ms 真实节奏）插话，测量真实“开口到停播”延迟
    const clearBeforeSpeakBarge = clearQueueCount;
    nextAsrText = '停一下我换个问题。';
    const userClip = trimActiveInt16(spk.user[3], 1.4);
    const tBargeStart = Date.now();
    let speakStopLatencyMs = -1;
    for (let off = 0; off + 512 <= userClip.length; off += 512) {
      await sess.onAudioFrame512(userClip.subarray(off, off + 512));
      if ((clearQueueCount > clearBeforeSpeakBarge || sess.state === 'user_speaking') && speakStopLatencyMs < 0) {
        speakStopLatencyMs = Date.now() - tBargeStart;
        break;
      }
      await new Promise((r) => setTimeout(r, 32));
    }
    assert.ok(speakStopLatencyMs > 0 && speakStopLatencyMs < 1100, `播报期本人插话停播延迟应 < 1100ms，实测 ${speakStopLatencyMs}ms`);
    assert.equal(sess.state, 'user_speaking');
    await feedSilence(1.1);
    assert.equal(delivered[delivered.length - 1].text, '停一下我换个问题。');
    await completeTurnAndReturnToListen(delivered[delivered.length - 1]);

    // === 5. 挂断即清零声纹 ===
    await sess.close('user_leave');
    assert.equal(speakerMgr.hasAnchor('acc-real', 'awen-lk-e2e-real'), false, '挂断后声纹锚点必须立即清零');

    const rows = fs
      .readFileSync(path.join(timingDir, 'voice.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.ok(rows.some((r) => r.channel === 'livekit' && r.speakerVerdict === 'primary'), 'voice.jsonl 应记录 LiveKit 真实声纹判定');

    console.log('\n================ LiveKit 真人录音端到端验收结果 ================');
    console.log(`[listen]   旁人同音量误放：${listenBystanderAccepted}/${spk.bystanders.length} | 本人漏听：${listenUserMissed}/${spk.user.length - 1}`);
    console.log(`[think]    旁人误打断思考：${thinkBystanderInterrupts}/${spk.bystanders.length} | 短声“嗯”误打断：${thinkShortInterrupts}/${spk.user.length - 1} | 本人打断：生效`);
    console.log(`[speak]    旁人误停播：${speakBystanderStops}/${spk.bystanders.length} | 短声“嗯”误停播：${speakShortStops}/${spk.user.length - 1} | 本人插话停播延迟：${speakStopLatencyMs}ms`);
    console.log(`[隐私/打点] 挂断锚点清零：true | voice.jsonl 记录数：${rows.length}`);
    console.log('================================================================\n');

    assert.equal(listenBystanderAccepted, 0, 'listen 期旁人应 0 误放');
    assert.equal(listenUserMissed, 0, 'listen 期本人应 0 漏听');
    assert.equal(thinkBystanderInterrupts, 0, 'think 期旁人应 0 误打断');
    assert.equal(thinkShortInterrupts, 0, 'think 期短声“嗯”应 0 误打断');
    assert.equal(speakBystanderStops, 0, 'speak 期旁人应 0 误停播');
    assert.equal(speakShortStops, 0, 'speak 期短声“嗯”应 0 误停播');
    console.log('ALL LIVEKIT REAL-AUDIO E2E ASSERTIONS PASSED');
  } finally {
    releaseTts();
    await sess.close('cleanup');
    await embedder.release();
    ttsSrv.closeAllConnections?.();
    ttsSrv.close();
    for (const c of asrWss.clients) c.terminate();
    await new Promise((r) => asrWss.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E FAIL:', err);
  process.exit(1);
});
