import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_VOLC_ASR_ENDPOINT,
  DEFAULT_VOLC_ASR_RESOURCE_ID,
  DEFAULT_VOLC_ASR_STREAM_ENDPOINT,
  buildAudioChunkRequest,
  buildFullClientRequest,
  createVolcAsrConfigLoader,
  createVolcAsrStream,
  parseAsrServerFrame,
  pcmToWav,
  readVolcAsrConfig,
  transcribeVolc,
} from './volcasr';
import { createVoice, type VoiceMachine } from './voicemsg';
import { VoiceTimings } from './voicetiming';

function makeServerFrame(obj: Record<string, unknown>, { isFinal = false, seq = 1, gzip = true } = {}): Buffer {
  const raw = Buffer.from(JSON.stringify(obj), 'utf8');
  const body = gzip ? zlib.gzipSync(raw) : raw;
  const flags = (isFinal ? 0x02 : 0x00) | 0x01; // with sequence
  const hdr = Buffer.from([0x11, (0x9 << 4) | flags, (0x1 << 4) | (gzip ? 0x1 : 0x0), 0x00]);
  const seqBuf = Buffer.alloc(4);
  seqBuf.writeInt32BE(isFinal ? -Math.abs(seq) : seq, 0);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([hdr, seqBuf, len, body]);
}

function makeErrorFrame(code: number, message: string): Buffer {
  const body = Buffer.from(JSON.stringify({ message }), 'utf8');
  const hdr = Buffer.from([0x11, 0xf0, 0x10, 0x00]);
  const codeBuf = Buffer.alloc(4);
  codeBuf.writeUInt32BE(code, 0);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([hdr, codeBuf, len, body]);
}

function startWss(): Promise<{ wss: WebSocketServer; port: number }> {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    wss.once('listening', () => resolve({ wss, port: (wss.address() as { port: number }).port }));
    wss.once('error', reject);
  });
}

describe('volcasr config & protocol', () => {
  it('复用 TTS 的 volc-tts.json 凭证但不把 seed-tts-2.0 当成 ASR resourceId', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volcasr-cfg-'));
    try {
      const deployFile = path.join(tmp, 'volc.json');
      fs.writeFileSync(deployFile, JSON.stringify({ apiKey: 'test-api-key-1234', resourceId: 'seed-tts-2.0', speaker: 'zh_female_vv_uranus_bigtts' }));
      const st = readVolcAsrConfig({ deployFile, env: {} });
      assert.ok(st.settings);
      assert.equal(st.settings.authMode, 'apiKey');
      assert.equal(st.settings.apiKey, 'test-api-key-1234');
      assert.equal(st.settings.resourceId, DEFAULT_VOLC_ASR_RESOURCE_ID);
      assert.equal(st.settings.endpoint, DEFAULT_VOLC_ASR_ENDPOINT);
      assert.equal(st.settings.streamEndpoint, DEFAULT_VOLC_ASR_STREAM_ENDPOINT);
      assert.equal(st.settings.source, 'file');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('支持 VOLC_ASR_* 优先级高于 VOLC_TTS_* 及热重载', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volcasr-reload-'));
    try {
      const uiFile = path.join(tmp, 'tts-cloud.json');
      const loader = createVolcAsrConfigLoader({ uiFile, deployFile: '', env: {} });
      assert.equal(loader.get().settings, null);

      fs.writeFileSync(uiFile, JSON.stringify({ appId: '6450527466', accessToken: 'tok-abc-123456' }));
      const s1 = loader.get().settings;
      assert.ok(s1);
      assert.equal(s1.authMode, 'appToken');
      assert.equal(s1.appId, '6450527466');
      assert.equal(s1.resourceId, DEFAULT_VOLC_ASR_RESOURCE_ID);

      const envSt = readVolcAsrConfig({
        uiFile,
        deployFile: '',
        env: { VOLC_ASR_API_KEY: 'env-key-999', VOLC_ASR_RESOURCE_ID: 'volc.seedasr.sauc.concurrent' },
      });
      assert.equal(envSt.settings?.authMode, 'apiKey');
      assert.equal(envSt.settings?.apiKey, 'env-key-999');
      assert.equal(envSt.settings?.resourceId, 'volc.seedasr.sauc.concurrent');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('SAUC V3 二进制帧编解码与 pcmToWav 正确', () => {
    const req = buildFullClientRequest({ user: { uid: 'u1' }, audio: { format: 'pcm' } });
    assert.equal(req[0], 0x11);
    assert.equal(req[1], 0x10);
    assert.equal(req[2], 0x11);
    const len = req.readUInt32BE(4);
    const decoded = JSON.parse(zlib.gunzipSync(req.subarray(8, 8 + len)).toString('utf8'));
    assert.equal(decoded.user.uid, 'u1');

    const lastAudio = buildAudioChunkRequest(Buffer.from([1, 2, 3, 4]), true);
    assert.equal(lastAudio[1], 0x22); // audio + last flag

    const okFrame = parseAsrServerFrame(makeServerFrame({ result: { text: '你好 Awen' } }, { isFinal: true, seq: 3 }));
    assert.equal(okFrame.isFinal, true);
    assert.equal(okFrame.text, '你好 Awen');

    const errFrame = parseAsrServerFrame(makeErrorFrame(45000001, 'quota exceeded'));
    assert.equal(errFrame.errorCode, 45000001);
    assert.match(errFrame.errorMessage ?? '', /quota exceeded/);

    const wav = pcmToWav(Buffer.alloc(3200), 16000, 1, 16);
    assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.equal(wav.readUInt32LE(40), 3200);
  });

  it('transcribeVolc 与 createVolcAsrStream 完整收发协议帧', async () => {
    const { wss, port } = await startWss();
    let seenHeaders: http.IncomingHttpHeaders = {};
    wss.on('connection', (ws, req) => {
      seenHeaders = req.headers;
      let audioFrames = 0;
      ws.on('message', (raw) => {
        const buf = Buffer.from(raw as Buffer);
        const mt = buf[1] >> 4;
        const fl = buf[1] & 0x0f;
        if (mt === 0x2) {
          audioFrames++;
          const isLast = (fl & 0x02) !== 0;
          if (!isLast) {
            ws.send(makeServerFrame({ result: { text: '帮我查一下' } }, { isFinal: false, seq: audioFrames }));
          } else {
            ws.send(makeServerFrame({ result: { text: '帮我查一下今天的待办' } }, { isFinal: true, seq: audioFrames }));
          }
        }
      });
    });

    try {
      const cfg = {
        authMode: 'apiKey' as const,
        apiKey: 'k-secret',
        resourceId: DEFAULT_VOLC_ASR_RESOURCE_ID,
        endpoint: `ws://127.0.0.1:${port}/nostream`,
        streamEndpoint: `ws://127.0.0.1:${port}/async`,
        source: 'env' as const,
      };
      const r1 = await transcribeVolc(cfg, { buf: pcmToWav(Buffer.alloc(3200)), ext: 'wav', uid: 'u1' });
      assert.equal(r1.text, '帮我查一下今天的待办');
      assert.equal(seenHeaders['x-api-key'], 'k-secret');
      assert.equal(seenHeaders['x-api-resource-id'], DEFAULT_VOLC_ASR_RESOURCE_ID);

      const partials: { text: string; definite?: boolean }[] = [];
      let initReqPayload: any = null;
      const stream = createVolcAsrStream(cfg, {
        endWindowMs: 850,
        forceToSpeechMs: 1000,
        onPartial: (t, info) => partials.push({ text: t, definite: info?.definite }),
      });
      stream.push(Buffer.alloc(3200));
      await new Promise((r) => setTimeout(r, 40));
      stream.push(Buffer.alloc(3200));
      const r2 = await stream.finish();
      assert.equal(r2.text, '帮我查一下今天的待办');
      assert.ok(partials.some((p) => p.text === '帮我查一下'));
      void initReqPayload;
    } finally {
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });

  it('bigmodel_async 初始化携带 end_window_size/force_to_speech_time 并透传 definite 定稿信号', async () => {
    const { wss, port } = await startWss();
    let capturedInit: any = null;
    wss.on('connection', (ws) => {
      let audioCount = 0;
      ws.on('message', (raw) => {
        const buf = Buffer.from(raw as Buffer);
        const mt = buf[1] >> 4;
        const fl = buf[1] & 0x0f;
        if (mt === 0x1) {
          const len = buf.readUInt32BE(4);
          capturedInit = JSON.parse(zlib.gunzipSync(buf.subarray(8, 8 + len)).toString('utf8'));
        } else if (mt === 0x2) {
          audioCount++;
          const isLast = (fl & 0x02) !== 0;
          if (audioCount === 1) {
            ws.send(makeServerFrame({ result: { text: '帮我查待办', utterances: [{ text: '帮我查待办', definite: false }] } }, { isFinal: false, seq: 1 }));
          } else if (!isLast) {
            // 文本不变，但火山给出了 definite=true 定稿信号，必须再次触发 onPartial
            ws.send(makeServerFrame({ result: { text: '帮我查待办', utterances: [{ text: '帮我查待办', definite: true }] } }, { isFinal: false, seq: 2 }));
          } else {
            ws.send(makeServerFrame({ result: { text: '帮我查待办', utterances: [{ text: '帮我查待办', definite: true }] } }, { isFinal: true, seq: 3 }));
          }
        }
      });
    });

    try {
      const cfg = {
        authMode: 'apiKey' as const,
        apiKey: 'k-secret',
        resourceId: DEFAULT_VOLC_ASR_RESOURCE_ID,
        endpoint: `ws://127.0.0.1:${port}/nostream`,
        streamEndpoint: `ws://127.0.0.1:${port}/async`,
        source: 'env' as const,
      };
      const events: { text: string; definite?: boolean }[] = [];
      const stream = createVolcAsrStream(cfg, {
        endWindowMs: 900,
        forceToSpeechMs: 1100,
        onPartial: (text, info) => events.push({ text, definite: info?.definite }),
      });
      stream.push(Buffer.alloc(3200));
      await new Promise((r) => setTimeout(r, 60));
      stream.push(Buffer.alloc(3200));
      await new Promise((r) => setTimeout(r, 60));
      const fin = await stream.finish();
      assert.equal(fin.text, '帮我查待办');
      assert.equal(capturedInit?.request?.end_window_size, 900);
      assert.equal(capturedInit?.request?.force_to_speech_time, 1100);
      assert.equal(events.length, 2);
      assert.equal(events[0].definite, false);
      assert.equal(events[1].definite, true);
    } finally {
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});

describe('voicemsg dual-track ASR & direct call delivery', () => {
  it('云端配置就绪时电脑全离线也能识别，且 direct=1 直接投递给 Awen', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voicemsg-cloud-'));
    const { wss: mockVolc, port: vPort } = await startWss();
    mockVolc.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const buf = Buffer.from(raw as Buffer);
        if ((buf[1] >> 4) === 0x2 && (buf[1] & 0x02)) {
          ws.send(makeServerFrame({ result: { text: '电脑离线也能云端识别' } }, { isFinal: true, seq: 1 }));
        }
      });
    });

    const delivered: any[] = [];
    const timings = new VoiceTimings(path.join(tmp, 'timing'), Date.now, () => {});
    const voice = createVoice({
      dataDir: tmp,
      machines: () => [], // 电脑全部离线！
      volcConfigFile: '',
      env: {
        VOLC_ASR_API_KEY: 'key-cloud-test',
        VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${vPort}/nostream`,
        VOLC_ASR_STREAM_ENDPOINT: `ws://127.0.0.1:${vPort}/async`,
      },
      timings,
      deliverCall: (acc, input) => {
        delivered.push({ acc, ...input });
        return { delivered: true, roundId: 'round-1' };
      },
    });

    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (await voice.handle(req, res, url, 'admin')) return;
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;

    try {
      const capsRes = await fetch(`http://127.0.0.1:${port}/api/voice/caps`);
      const caps = (await capsRes.json()) as any;
      assert.equal(caps.asr, true);
      assert.equal(caps.asrCloud, true);
      assert.equal(caps.asrLocal, false);
      assert.equal(caps.asrStream, true);
      assert.equal(caps.asrEngine, 'cloud');

      const wav = pcmToWav(Buffer.alloc(6400));
      const res = await fetch(`http://127.0.0.1:${port}/api/voice?ext=wav&dur=2&call=1&direct=1&turnId=turn-abc`, {
        method: 'POST',
        body: new Uint8Array(wav),
      });
      const body = (await res.json()) as any;
      assert.equal(body.engine, 'cloud');
      assert.equal(body.text, '电脑离线也能云端识别');
      assert.equal(body.delivered, true);
      assert.equal(body.roundId, 'round-1');
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].text, '电脑离线也能云端识别');
      assert.equal(delivered[0].call, true);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
      await new Promise<void>((r) => mockVolc.close(() => r()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('云端异常时自动平滑回退在线电脑本机 Whisper', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voicemsg-fb-'));
    const { wss: failVolc, port: vPort } = await startWss();
    failVolc.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const buf = Buffer.from(raw as Buffer);
        if ((buf[1] >> 4) === 0x2 && (buf[1] & 0x02)) {
          ws.send(makeErrorFrame(55000001, 'service unavailable'));
        }
      });
    });

    let localCalled = 0;
    const localMachine: VoiceMachine = {
      name: 'MacBook',
      online: true,
      asr: true,
      tts: false,
      async call<T>() {
        localCalled++;
        return { text: '本机兜底识别结果' } as T;
      },
    };

    const voice = createVoice({
      dataDir: tmp,
      machines: () => [localMachine],
      volcConfigFile: '',
      env: {
        VOLC_ASR_API_KEY: 'key-fail-test',
        VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${vPort}/nostream`,
      },
    });

    try {
      const m = voice.save('admin', pcmToWav(Buffer.alloc(3200)), 'wav', 1);
      const r = await voice.asr('admin', m);
      assert.ok(!('reason' in r));
      assert.equal(r.engine, 'local');
      assert.equal(r.text, '本机兜底识别结果');
      assert.equal(localCalled, 1);
    } finally {
      await new Promise<void>((r) => failVolc.close(() => r()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
