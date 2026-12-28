import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { WebSocketServer } from 'ws';
import {
  cleanTextForSpeech,
  computeFrameRms,
  computeNearFieldGate,
  computeSilenceLimitMs,
  createLiveKitCall,
  extractSpeakableChunks,
  LiveKitCallSession,
} from './livekitcall';
import { CallSpeakerManager, l2Normalize, type SpeakerEmbedder } from './speakersv';
import { VoiceTimings, type VoiceTurnRecord } from './voicetiming';
import { streamVolcPcm, type VolcTtsSettings } from './volctts';

test('cleanTextForSpeech 清理 Markdown、代码块、提交号和链接', () => {
  const input = '你好！**重点**如下：```ts\nconst x = 1;\n``` 提交号 85e2eb8e4d 已合入，见 https://example.com/a/b 。';
  const out = cleanTextForSpeech(input);
  assert.ok(out.includes('你好！重点如下'));
  assert.ok(!out.includes('const x'));
  assert.ok(!out.includes('85e2eb8e4d'));
  assert.ok(!out.includes('https://'));
  assert.ok(!out.includes('**'));
});

test('extractSpeakableChunks 首句短句/首分句快出声且后续按自然句末切段', () => {
  // 短开场逗号 <10 字仍等句末，避免把极短句切碎
  const r1 = extractSpeakableChunks('今天天气不错，我们一会儿去看看', { emittedCount: 0, flush: false });
  assert.deepEqual(r1.chunks, []);
  assert.equal(r1.rest, '今天天气不错，我们一会儿去看看');

  // 长首句在首个 >=10 字分句处立刻送 TTS，不再干等到 60 字
  const rFast = extractSpeakableChunks('不是认我的声音，现在已经认准你的声音了——要真是误锁成我的声音或者刚才的背景声', {
    emittedCount: 0,
    flush: false,
  });
  assert.deepEqual(rFast.chunks, ['不是认我的声音，现在已经认准你的声音了——']);
  assert.ok(rFast.rest.startsWith('要真是误锁成我的声音'));

  // 短句末（>=4 字）立即送出
  const rShort = extractSpeakableChunks('能听到。后面继续说。', { emittedCount: 0, flush: false });
  assert.deepEqual(rShort.chunks, ['能听到。']);
  assert.equal(rShort.rest, '后面继续说。');

  const r2 = extractSpeakableChunks('今天天气不错，我们一会儿去看看。接下来再把测试跑完，看看效果怎么样，如果稳了就可以继续。', {
    emittedCount: 0,
    flush: false,
  });
  assert.deepEqual(r2.chunks, ['今天天气不错，我们一会儿去看看。', '接下来再把测试跑完，看看效果怎么样，如果稳了就可以继续。']);
  assert.equal(r2.rest, '');
});

test('computeSilenceLimitMs 按中文犹豫词、definite 与快答模式动态判停', () => {
  assert.equal(computeSilenceLimitMs('帮我查一下今天的待办。', true, 'natural'), 650);
  assert.equal(computeSilenceLimitMs('那个，我想让你帮我', false, 'natural'), 1300);
  assert.equal(computeSilenceLimitMs('但是', true, 'natural'), 1300);
  assert.equal(computeSilenceLimitMs('查好了吗？', true, 'fast'), 520);
  assert.equal(computeSilenceLimitMs('嗯，就是', false, 'fast'), 950);
});

test('createLiveKitCall 开关检查与未开启时返回 503', async () => {
  const lk = createLiveKitCall({
    env: {},
    getVolcTts: () => null,
    getVolcAsr: () => null,
    warmCall: () => {},
    deliverTurn: () => ({ delivered: true }),
    cancelTurn: () => {},
  });
  assert.equal(lk.isEnabled(), false);

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const handled = await lk.handle(req, res, url, 'acc1');
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  try {
    const rJoin = await fetch(`http://127.0.0.1:${port}/api/voice/livekit/join`, { method: 'POST', body: '{}' });
    assert.equal(rJoin.status, 503);
    const rLeave = await fetch(`http://127.0.0.1:${port}/api/voice/livekit/leave`, { method: 'POST', body: '{}' });
    assert.equal(rLeave.status, 200);
  } finally {
    srv.close();
  }
});

test('streamVolcPcm 逐块回调 24kHz PCM 音频', async () => {
  const cfg: VolcTtsSettings = {
    authMode: 'apiKey',
    apiKey: 'test-key',
    resourceId: 'seed-tts-2.0',
    speaker: 'zh_female_vv_uranus_bigtts',
    endpoint: 'https://example.invalid/tts',
    source: 'env',
  };
  const p1 = Buffer.from([1, 2, 3, 4]);
  const p2 = Buffer.from([5, 6, 7, 8]);
  const bodyLines = [
    JSON.stringify({ code: 0, data: p1.toString('base64') }),
    JSON.stringify({ code: 0, data: p2.toString('base64') }),
    JSON.stringify({ code: 20000000 }),
  ].join('\n');

  const received: Buffer[] = [];
  let seenSpeaker = '';
  const fakeFetch: typeof fetch = async (_url, init) => {
    const reqBody = JSON.parse(String(init?.body || '{}'));
    seenSpeaker = reqBody.req_params.speaker;
    assert.equal(reqBody.req_params.audio_params.format, 'pcm');
    assert.equal(reqBody.req_params.audio_params.sample_rate, 24000);
    return new Response(bodyLines, { status: 200, headers: { 'content-type': 'text/plain' } });
  };

  const res = await streamVolcPcm(
    cfg,
    { text: '你好', speaker: 'zh_female_sophie_uranus_bigtts', onChunk: (b) => { received.push(b); } },
    fakeFetch,
  );
  assert.equal(seenSpeaker, 'zh_female_sophie_uranus_bigtts');
  assert.equal(res.speaker, 'zh_female_sophie_uranus_bigtts');
  assert.equal(res.chunks, 2);
  assert.equal(res.totalBytes, 8);
  assert.deepEqual(Buffer.concat(received), Buffer.concat([p1, p2]));
});

test('computeFrameRms 与 computeNearFieldGate 近场门限按主说话人音量自适应且防误杀轻声设备', () => {
  const silent = new Int16Array(512);
  assert.equal(computeFrameRms(silent), 0);

  const tone = new Int16Array(512);
  for (let i = 0; i < 512; i++) tone[i] = Math.round(Math.sin((2 * Math.PI * 300 * i) / 16000) * 8000);
  const rms = computeFrameRms(tone);
  assert.ok(rms > 0.15 && rms < 0.2, `期望 RMS ~0.17, 实际 ${rms}`);

  // 建锚前门限极低，不阻挡无 AGC 的偏小麦克风
  assert.equal(computeNearFieldGate(0, 'listen'), 0.004);
  assert.equal(computeNearFieldGate(0, 'probe'), 0.005);
  // 声音偏小设备仍能正常过门限
  assert.equal(computeNearFieldGate(0.015, 'listen'), 0.005);
  assert.equal(computeNearFieldGate(0.015, 'probe'), 0.006);
  // 正常近场音量按比例抬高门限挡远处旁人
  assert.ok(Math.abs(computeNearFieldGate(0.08, 'listen') - 0.0176) < 1e-6);
  assert.ok(Math.abs(computeNearFieldGate(0.08, 'probe') - 0.0224) < 1e-6);
  // 极高音量封顶，防后续正常轻声说话被误挡
  assert.equal(computeNearFieldGate(0.3, 'listen'), 0.022);
  assert.equal(computeNearFieldGate(0.3, 'probe'), 0.028);
  // 嘈杂底噪（ambientRms）自动抬高未建锚/监听门限，挡住远场旁人
  assert.ok(Math.abs(computeNearFieldGate(0, 'listen', 0.012) - 0.0228) < 1e-6);
  assert.ok(Math.abs(computeNearFieldGate(0, 'probe', 0.012) - 0.0252) < 1e-6);
  // 极高底噪也设上限（0.032 / 0.038），保证近场说话仍能触发
  assert.equal(computeNearFieldGate(0, 'listen', 0.05), 0.032);
  assert.equal(computeNearFieldGate(0, 'probe', 0.05), 0.038);
});

function makeMockVolcAsrFrame(obj: Record<string, unknown>, isFinal: boolean, seq = 1): Buffer {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const hdr = Buffer.from([0x11, (0x9 << 4) | (isFinal ? 0x3 : 0x1), 0x11, 0x00]);
  const s = Buffer.alloc(4);
  s.writeInt32BE(isFinal ? -seq : seq, 0);
  const l = Buffer.alloc(4);
  l.writeUInt32BE(gz.length, 0);
  return Buffer.concat([hdr, s, l, gz]);
}

function makeTonePcm(freqHz: number, durSec: number, amp = 7000): Int16Array {
  const n = Math.floor(16000 * durSec);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * freqHz * i) / 16000) * amp);
  }
  return out;
}

test('LiveKitCallSession 零注册声纹与防误打断：首句建锚、旁人/短声不打断思考与播报、本人明确打断生效、挂断清零', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-lk-sv-'));
  const timingDir = path.join(tmpDir, 'timing');

  // 1. 本地可控火山流式 ASR 服务
  let nextAsrText = '帮我看一下今天的部署状态';
  const asrWss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => asrWss.once('listening', r));
  const asrPort = (asrWss.address() as { port: number }).port;
  asrWss.on('connection', (ws) => {
    const text = nextAsrText;
    let seq = 0;
    ws.on('message', (raw) => {
      const b = Buffer.from(raw as Buffer);
      if ((b[1] >> 4) === 0x2) {
        seq++;
        const last = !!(b[1] & 0x02);
        ws.send(makeMockVolcAsrFrame({ result: { text, utterances: [{ text, definite: seq >= 2 || last }] } }, last, seq));
      }
    });
  });

  // 2. 本地可控火山流式 TTS 服务（可挂起以便测播报期插话/旁人）
  let ttsRelease: (() => void) | null = null;
  const releaseTts = () => ttsRelease?.();
  let ttsHoldSecondChunk = false;
  const ttsSrv = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'text/plain' });
    const pcm20ms = Buffer.alloc(480 * 2, 5);
    res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
    if (ttsHoldSecondChunk) {
      await new Promise<void>((r) => {
        ttsRelease = r;
        res.once('close', r);
      });
    }
    if (!res.writableEnded) {
      res.write(JSON.stringify({ code: 0, data: pcm20ms.toString('base64') }) + '\n');
      res.end(JSON.stringify({ code: 20000000 }) + '\n');
    }
  });
  await new Promise<void>((r) => ttsSrv.listen(0, '127.0.0.1', r));
  const ttsPort = (ttsSrv.address() as { port: number }).port;

  let sess: LiveKitCallSession | null = null;
  try {
    // 确定性声纹嵌入器：按主频区分主说话人(300Hz)与旁人(750Hz)
    const userVec = l2Normalize([1, 0, 0, 0]);
    const otherVec = l2Normalize([0, 1, 0, 0]);
    const fakeEmbedder: SpeakerEmbedder = {
      ready: () => true,
      ensureReady: async () => true,
      embed: async (pcm16) => {
        let crossings = 0;
        for (let i = 1; i < pcm16.length; i++) {
          if ((pcm16[i - 1] < 0 && pcm16[i] >= 0) || (pcm16[i - 1] >= 0 && pcm16[i] < 0)) crossings++;
        }
        const estHz = (crossings / 2) / (pcm16.length / 16000);
        return { vec: estHz < 500 ? userVec : otherVec, inferMs: 3 };
      },
      release: async () => {},
    };
    const speakerMgr = new CallSpeakerManager(fakeEmbedder);
    const timings = new VoiceTimings(timingDir, Date.now, () => {});
    const delivered: Array<{ text: string; turnId: string; roundId: string }> = [];
    const canceled: Array<{ turnId?: string; roundId?: string; reason: string }> = [];
    const uiMsgs: Array<Record<string, unknown>> = [];
    let capturedFrames = 0;
    let clearQueueCount = 0;

    sess = new LiveKitCallSession(
      'awen-sv-room',
      'acc-sv',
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

    const anySess = sess as unknown as Record<string, any>;
    // 确定性 VAD：RMS >= 0.01 返回 0.9，否则 0.05
    anySess.vad = {
      mode: 'test-vad',
      reset() {},
      async processFrame512(chunk: Int16Array) {
        return computeFrameRms(chunk) >= 0.01 ? 0.9 : 0.05;
      },
    };
    anySess.rtcMod = {
      AudioFrame: class {
        constructor(public data: Int16Array, public sr: number, public ch: number, public samples: number) {}
      },
    };
    anySess.audioSource = {
      captureFrame: async () => { capturedFrames++; },
      waitForPlayout: async () => {},
      clearQueue: () => { clearQueueCount++; },
      close: async () => {},
    };
    anySess.sendUi = (p: Record<string, unknown>) => uiMsgs.push(p);

    const feedFrames = async (pcm: Int16Array, stepDelayMs = 0) => {
      for (let off = 0; off + 512 <= pcm.length; off += 512) {
        await anySess.onAudioFrame512(pcm.subarray(off, off + 512));
        if (stepDelayMs > 0) await new Promise((r) => setTimeout(r, stepDelayMs));
      }
    };
    const feedSilence = async (sec: number) => feedFrames(new Int16Array(Math.floor(16000 * sec)));

    // === 场景 1：首句建锚点（主说话人 300Hz）===
    nextAsrText = '帮我看一下今天的部署状态。';
    await feedFrames(makeTonePcm(300, 1.0, 7000));
    await feedSilence(0.95);
    assert.equal(delivered.length, 1, '首句应正常投递给 Awen');
    assert.equal(anySess.state, 'thinking');
    assert.equal(speakerMgr.hasAnchor('acc-sv', 'awen-sv-room'), true, '首句完成后应自动建立声纹锚点');

    // === 场景 2：thinking 期旁人同音量连续插话（750Hz，1.2s）-> 绝不打断思考 ===
    nextAsrText = '你中午吃什么呀';
    await feedFrames(makeTonePcm(750, 1.2, 7000), 2);
    await feedSilence(0.45);
    assert.equal(canceled.length, 0, '旁人插话绝不应打断思考期 Awen');
    assert.equal(anySess.state, 'thinking', '旁人插话后应继续保持 thinking');
    assert.equal(delivered.length, 1, '旁人插话绝不应进入对话');

    // === 场景 3：thinking 期主说话人短语气词“嗯”（0.28s）-> 不打断思考 ===
    nextAsrText = '嗯';
    await feedFrames(makeTonePcm(300, 0.28, 7000), 2);
    await feedSilence(0.45);
    assert.equal(canceled.length, 0, '主说话人极短“嗯”不应打断思考期 Awen');
    assert.equal(anySess.state, 'thinking');

    // 让第一轮顺利进入 speaking 并保持播报中，测试 speaking 期旁人 vs 主说话人打断
    ttsHoldSecondChunk = true;
    const d1 = delivered[0];
    timings.markAwenFirst(d1.roundId, 'stream');
    sess.onVoiceStream({ voiceTurnId: d1.turnId, roundId: d1.roundId, text: '现在线上一切正常，部署版本都是最新的。' });
    sess.onSupMsg({ voiceTurnId: d1.turnId, text: '现在线上一切正常，部署版本都是最新的。' });
    for (let i = 0; i < 40 && String(anySess.state) !== 'speaking'; i++) await new Promise((r) => setTimeout(r, 15));
    assert.equal(anySess.state, 'speaking', '第一轮应正常流式出声进入 speaking');
    assert.ok(capturedFrames >= 1, '应已推送流式 PCM 音频帧');

    // === 场景 4：speaking 期旁人插话（750Hz，1.0s）-> 不停播 ===
    const clearBeforeBystanderSpeak = clearQueueCount;
    nextAsrText = '旁边随便聊天';
    await feedFrames(makeTonePcm(750, 1.0, 7000), 2);
    await feedSilence(0.45);
    assert.equal(clearQueueCount, clearBeforeBystanderSpeak, '播报期旁人插话不应清空 TTS 播放队列');
    assert.equal(anySess.state, 'speaking', '播报期旁人插话后仍应保持 speaking');

    // === 场景 5：speaking 期主说话人明确打断 -> 低延迟停播并无缝接管新轮次 ===
    nextAsrText = '停一下，帮我查下日志。';
    await feedFrames(makeTonePcm(300, 0.9, 7000), 2);
    assert.ok(clearQueueCount > clearBeforeBystanderSpeak, '播报期主说话人明确打断应立刻清空 TTS 队列停播');
    assert.equal(anySess.state, 'user_speaking', '确认打断后应无缝转入 user_speaking');
    await feedSilence(0.95);
    assert.equal(delivered.length, 2, '打断后的新指令应完整投递给 Awen');
    assert.equal(delivered[1].text, '停一下，帮我查下日志。');
    assert.equal(anySess.state, 'thinking');

    // 让第二轮正常出声结束（释放 TTS）
    ttsHoldSecondChunk = false;
    releaseTts();
    const d2 = delivered[1];
    timings.markAwenFirst(d2.roundId, 'stream');
    sess.onVoiceStream({ voiceTurnId: d2.turnId, roundId: d2.roundId, text: '好的，我这就帮你查。' });
    sess.onSupMsg({ voiceTurnId: d2.turnId, text: '好的，我这就帮你查。' });
    for (let i = 0; i < 60 && String(anySess.state) !== 'listening'; i++) await new Promise((r) => setTimeout(r, 20));
    timings.markAwenDone(d2.roundId, { ok: true, engine: 'gemini', model: 'gemini-4-carbon-low', warm: true, continued: true });
    assert.equal(anySess.state, 'listening', '第二轮播完后应回到 listening');

    // === 场景 6：listening 期旁人同音量说话 -> 被声纹静默拦截，不进对话 ===
    nextAsrText = '旁人说了一整句';
    await feedFrames(makeTonePcm(750, 1.0, 7000), 2);
    await feedSilence(0.95);
    assert.equal(delivered.length, 2, 'listening 期旁人发言应被声纹拦截，不投递给 Awen');
    assert.equal(anySess.state, 'listening');

    // === 场景 7：listening 期远处弱音量旁人 -> 被近场能量门限直接挡住，连 user_speaking 都不进 ===
    await feedFrames(makeTonePcm(750, 0.8, 350)); // RMS ~0.0075 < gate ~0.022
    assert.equal(anySess.state, 'listening', '远处弱音量声音应被近场能量门限直接拦在 listening 之外');

    // === 场景 8：thinking 期主说话人明确打断 -> 生效 ===
    nextAsrText = '再帮我看一下内存余量。';
    await feedFrames(makeTonePcm(300, 0.9, 7000), 2);
    await feedSilence(0.95);
    assert.equal(delivered.length, 3);
    assert.equal(anySess.state, 'thinking');

    const cancelBeforeThinkBarge = canceled.length;
    nextAsrText = '等等，先看线上日志吧。';
    await feedFrames(makeTonePcm(300, 0.9, 7000), 2);
    assert.equal(canceled.length, cancelBeforeThinkBarge + 1, 'thinking 期主说话人明确打断应生效并取消在途 Awen 轮次');
    assert.equal(anySess.state, 'user_speaking');
    await feedSilence(0.95);
    assert.equal(delivered.length, 4);
    assert.equal(delivered[3].text, '等等，先看线上日志吧。');

    // 核对 voice.jsonl 已写入声纹分
    const rows = fs
      .readFileSync(path.join(timingDir, 'voice.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as VoiceTurnRecord);
    const secondRow = rows.find((r) => r.turnId === d2.turnId);
    assert.ok(secondRow && secondRow.speakerVerdict === 'primary' && (secondRow.speakerScore ?? 0) >= 0.9, `voice.jsonl 应记录主说话人声纹判定: ${JSON.stringify(secondRow)}`);

    // === 场景 9：挂断即忘声纹 ===
    await sess.close('user_leave');
    assert.equal(speakerMgr.hasAnchor('acc-sv', 'awen-sv-room'), false, '挂断后应立即清空该通电话的声纹锚点');
  } finally {
    releaseTts();
    await sess?.close('cleanup').catch(() => {});
    ttsSrv.closeAllConnections?.();
    ttsSrv.close();
    for (const c of asrWss.clients) c.terminate();
    await new Promise<void>((r) => asrWss.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
