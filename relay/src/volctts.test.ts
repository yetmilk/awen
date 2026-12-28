// npx tsx --test src/volctts.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_VOLC_RESOURCE_ID,
  DEFAULT_VOLC_SPEAKER,
  VOLC_VOICES,
  VolcTtsError,
  createVolcConfigLoader,
  maskSecret,
  parseVolcLine,
  publicVolcConfig,
  rateToSpeechRate,
  readVolcConfig,
  synthVolc,
} from './volctts';
import { DEFAULT_TTS_TIMEOUTS, createVoice, type VoiceMachine } from './voicemsg';
import vm from 'node:vm';

function startFakeVolcServer(handler: (req: http.IncomingMessage, body: any, res: http.ServerResponse) => void) {
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      let body: any = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {}
      handler(req, body, res);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/api/v3/tts/unidirectional`,
        close: () => new Promise<void>((r) => srv.close(() => r())),
      });
    });
  });
}

function callVoiceHandle(
  voice: ReturnType<typeof createVoice>,
  method: string,
  reqPath: string,
  acc: string,
  body?: unknown,
): Promise<{ status: number; headers: Record<string, string>; buf: Buffer; json: () => any }> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      const handled = await voice.handle(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'), acc);
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    srv.listen(0, '127.0.0.1', async () => {
      try {
        const port = (srv.address() as { port: number }).port;
        const r = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
          method,
          headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const buf = Buffer.from(await r.arrayBuffer());
        const headers: Record<string, string> = {};
        r.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
        resolve({ status: r.status, headers, buf, json: () => JSON.parse(buf.toString('utf8')) });
      } catch (e) {
        reject(e);
      } finally {
        srv.close();
      }
    });
  });
}

test('rateToSpeechRate 正确映射 0.5~2.0 倍速到 -50~100', () => {
  assert.equal(rateToSpeechRate(0.5), -50);
  assert.equal(rateToSpeechRate(0.8), -20);
  assert.equal(rateToSpeechRate(1), 0);
  assert.equal(rateToSpeechRate(1.25), 25);
  assert.equal(rateToSpeechRate(1.5), 50);
  assert.equal(rateToSpeechRate(2), 100);
  assert.equal(rateToSpeechRate(3), 100);
  assert.equal(rateToSpeechRate(0.1), -50);
});

test('parseVolcLine 解析纯 JSON 行、SSE 行、结束码和报错码', () => {
  const b64 = Buffer.from('ID3audio').toString('base64');
  assert.equal(parseVolcLine(`{"code":0,"message":"","data":"${b64}"}`)?.audio?.toString(), 'ID3audio');
  assert.equal(parseVolcLine(`data: {"code":0,"data":"${b64}"}`)?.audio?.toString(), 'ID3audio');
  assert.equal(parseVolcLine('{"code":20000000,"message":"OK","data":null}')?.done, true);
  assert.equal(parseVolcLine('event: message'), null);
  const err = parseVolcLine('{"code":55000000,"message":"resource ID is mismatched"}')?.error;
  assert.ok(err instanceof VolcTtsError);
  assert.equal(err.opts.code, 55000000);
  assert.equal(err.opts.authOrQuota, true);
});

test('readVolcConfig 优先级（env > uiFile > deployFile）、双鉴权模式与热重载', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volc-cfg-'));
  try {
    const deployFile = path.join(tmp, 'volc.json');
    const uiFile = path.join(tmp, 'tts-cloud.json');

    // 未配置
    assert.equal(readVolcConfig({ uiFile, deployFile, env: {} }).settings, null);

    // 部署文件：App ID + Access Token
    fs.writeFileSync(deployFile, JSON.stringify({ appId: 'app-123456', accessToken: 'tok-abcdef123456', speaker: 'zh_female_xiaohe_uranus_bigtts' }));
    const r1 = readVolcConfig({ uiFile, deployFile, env: {} });
    assert.equal(r1.settings?.authMode, 'appToken');
    assert.equal(r1.settings?.source, 'file');
    assert.equal(r1.settings?.speaker, 'zh_female_xiaohe_uranus_bigtts');
    assert.equal(r1.settings?.resourceId, DEFAULT_VOLC_RESOURCE_ID);

    // 脱敏输出不含明文
    const pub = publicVolcConfig(r1);
    assert.equal(pub.configured, true);
    assert.equal(pub.appIdMasked, maskSecret('app-123456'));
    assert.ok(!JSON.stringify(pub).includes('tok-abcdef123456'));

    // UI 文件覆盖部署文件（API Key 模式）
    const loader = createVolcConfigLoader({ uiFile, deployFile, env: {} });
    assert.equal(loader.get().settings?.source, 'file');
    fs.writeFileSync(uiFile, JSON.stringify({ apiKey: 'key-secret-999999', resourceId: 'seed-tts-2.0' }));
    assert.equal(loader.get().settings?.source, 'ui');
    assert.equal(loader.get().settings?.authMode, 'apiKey');

    // 环境变量覆盖文件
    const rEnv = readVolcConfig({
      uiFile,
      deployFile,
      env: { VOLC_TTS_API_KEY: 'env-key-12345678', VOLC_TTS_SPEAKER: 'zh_male_taocheng_uranus_bigtts' },
    });
    assert.equal(rEnv.settings?.source, 'env');
    assert.equal(rEnv.settings?.speaker, 'zh_male_taocheng_uranus_bigtts');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthVolc 流式拼接分片音频，兼容 X-Api-Key 与 X-Api-App-Id/X-Api-Access-Key', async () => {
  const seenHeaders: Record<string, string | string[] | undefined>[] = [];
  const seenBodies: any[] = [];
  const srv = await startFakeVolcServer((req, body, res) => {
    seenHeaders.push(req.headers);
    seenBodies.push(body);
    res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
    const p1 = JSON.stringify({ code: 0, message: '', data: Buffer.from('MP3_PART_1_').toString('base64') });
    const p2 = JSON.stringify({ code: 0, message: '', data: Buffer.from('MP3_PART_2').toString('base64') });
    const done = JSON.stringify({ code: 20000000, message: 'OK', data: null });
    // 故意把一行拆到两次 write 里，测试跨 TCP 分包解析
    res.write(p1.slice(0, 15));
    setTimeout(() => {
      res.write(`${p1.slice(15)}\n${p2}\n${done}\n`);
      res.end();
    }, 10);
  });

  try {
    const r1 = await synthVolc(
      { authMode: 'apiKey', apiKey: 'my-api-key', resourceId: 'seed-tts-2.0', speaker: DEFAULT_VOLC_SPEAKER, endpoint: srv.url, source: 'env' },
      { text: '你好，测试一下流式语音。', rate: 1.25 },
    );
    assert.equal(r1.buf.toString(), 'MP3_PART_1_MP3_PART_2');
    assert.equal(r1.mime, 'audio/mpeg');
    assert.equal(seenHeaders[0]['x-api-key'], 'my-api-key');
    assert.equal(seenHeaders[0]['x-api-resource-id'], 'seed-tts-2.0');
    assert.equal(seenBodies[0].req_params.audio_params.speech_rate, 25);
    assert.equal(seenBodies[0].req_params.speaker, DEFAULT_VOLC_SPEAKER);

    const r2 = await synthVolc(
      { authMode: 'appToken', appId: 'app-01', accessToken: 'acc-02', resourceId: 'seed-tts-2.0', speaker: DEFAULT_VOLC_SPEAKER, endpoint: srv.url, source: 'file' },
      { text: '换个音色试试', speaker: 'zh_female_xiaohe_uranus_bigtts', rate: 0.8 },
    );
    assert.equal(r2.speaker, 'zh_female_xiaohe_uranus_bigtts');
    assert.equal(seenHeaders[1]['x-api-app-id'], 'app-01');
    assert.equal(seenHeaders[1]['x-api-access-key'], 'acc-02');
    assert.equal(seenBodies[1].req_params.audio_params.speech_rate, -20);
  } finally {
    await srv.close();
  }
});

test('createVoice 双轨架构：云端优先（Mac 离线可播）、缓存隔离、云端异常自动回退本机 Kokoro', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-dual-'));
  let cloudCalls = 0;
  let failCloud: 'none' | 'auth' = 'none';
  const srv = await startFakeVolcServer((_req, body, res) => {
    cloudCalls += 1;
    if (failCloud === 'auth') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 55000000, message: 'resource ID is mismatched' }) + '\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    const tag = `CLOUD:${body.req_params.speaker}:${body.req_params.audio_params.speech_rate}:${body.req_params.text}`;
    res.end(
      JSON.stringify({ code: 0, data: Buffer.from(tag).toString('base64') }) +
        '\n' +
        JSON.stringify({ code: 20000000, message: 'OK', data: null }) +
        '\n',
    );
  });

  let localCalls = 0;
  let macOnline = false;
  const fakeMachine = (): VoiceMachine => ({
    name: '测试 Mac',
    online: macOnline,
    asr: macOnline,
    tts: macOnline,
    async call(msg: any) {
      localCalls += 1;
      return { data: Buffer.from(`LOCAL:${msg.voice}:${msg.rate}:${msg.text}`).toString('base64'), mime: 'audio/wav' } as any;
    },
  });

  try {
    const voice = createVoice({
      dataDir: tmp,
      machines: () => [fakeMachine()],
      isAdmin: (acc) => acc === 'admin',
      volcConfigFile: path.join(tmp, 'missing-volc.json'),
      env: {
        VOLC_TTS_API_KEY: 'test-key-123456',
        VOLC_TTS_ENDPOINT: srv.url,
      },
    });

    // 1. Mac 离线但云端已配：caps 报 tts=true / ttsCloud=true / ttsLocal=false，朗读走云端成功
    const caps1 = (await callVoiceHandle(voice, 'GET', '/api/voice/caps', 'admin')).json();
    assert.equal(caps1.tts, true);
    assert.equal(caps1.ttsCloud, true);
    assert.equal(caps1.ttsLocal, false);
    assert.equal(caps1.ttsEngine, 'cloud');
    assert.equal(caps1.ttsDefaultVoice, DEFAULT_VOLC_SPEAKER);
    assert.equal(VOLC_VOICES.length, 5);
    assert.equal(caps1.ttsVoices.length, VOLC_VOICES.length);
    assert.ok(caps1.ttsVoices.some((v: any) => v.id === 'zh_female_sophie_uranus_bigtts' && v.name.includes('魅力苏菲')));

    const r1 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '你好世界', rate: 1 });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['x-voice-engine'], 'cloud');
    assert.equal(r1.headers['x-voice-cache'], 'miss');
    assert.equal(r1.buf.toString(), `CLOUD:${DEFAULT_VOLC_SPEAKER}:0:你好世界`);
    assert.equal(cloudCalls, 1);

    // 2. 同音色同文本命中云端缓存，不再调云端
    const r1Hit = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '你好世界', rate: 1 });
    assert.equal(r1Hit.headers['x-voice-cache'], 'hit');
    assert.equal(cloudCalls, 1);

    // 3. 切换音色（包括新增的魅力苏菲）：不串旧缓存，重新合成
    const r2 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', {
      text: '你好世界',
      rate: 1,
      voice: 'zh_female_xiaohe_uranus_bigtts',
    });
    assert.equal(r2.headers['x-voice-voice'], 'zh_female_xiaohe_uranus_bigtts');
    assert.equal(r2.headers['x-voice-cache'], 'miss');
    assert.equal(r2.buf.toString(), 'CLOUD:zh_female_xiaohe_uranus_bigtts:0:你好世界');
    assert.equal(cloudCalls, 2);

    const rSophie = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', {
      text: '你好世界',
      rate: 1,
      voice: 'zh_female_sophie_uranus_bigtts',
    });
    assert.equal(rSophie.headers['x-voice-voice'], 'zh_female_sophie_uranus_bigtts');
    assert.equal(rSophie.headers['x-voice-cache'], 'miss');
    assert.equal(rSophie.buf.toString(), 'CLOUD:zh_female_sophie_uranus_bigtts:0:你好世界');
    assert.equal(cloudCalls, 3);

    // 4. Mac 上线后显式选 local：不命中云端缓存，走本机 Kokoro
    macOnline = true;
    const rLocal = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '你好世界', rate: 1, engine: 'local' });
    assert.equal(rLocal.status, 200);
    assert.equal(rLocal.headers['x-voice-engine'], 'local');
    assert.equal(rLocal.headers['content-type'], 'audio/wav');
    assert.equal(rLocal.buf.toString(), 'LOCAL:default:1:你好世界');
    assert.equal(localCalls, 1);

    // 5. 云端异常时，auto 模式平滑回退到本机 Kokoro，且触发短暂退避不再重复撞云端
    failCloud = 'auth';
    const rFallback1 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '云端失败回退测试', rate: 1 });
    assert.equal(rFallback1.status, 200);
    assert.equal(rFallback1.headers['x-voice-engine'], 'local');
    assert.equal(cloudCalls, 4);
    assert.equal(localCalls, 2);

    const rFallback2 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '退避期间直接走本机', rate: 1 });
    assert.equal(rFallback2.status, 200);
    assert.equal(rFallback2.headers['x-voice-engine'], 'local');
    assert.equal(cloudCalls, 4); // 退避期内不再撞云端
    assert.equal(localCalls, 3);

    // 6. 未配云端凭证（例如同事部署）：直接走本机，不调云端
    const localOnlyVoice = createVoice({
      dataDir: path.join(tmp, 'local-only'),
      machines: () => [fakeMachine()],
      volcConfigFile: path.join(tmp, 'none.json'),
      env: {},
    });
    const cLocalOnly = (await callVoiceHandle(localOnlyVoice, 'GET', '/api/voice/caps', 'u1')).json();
    assert.equal(cLocalOnly.ttsCloud, false);
    assert.equal(cLocalOnly.ttsLocal, true);
    assert.equal(cLocalOnly.ttsEngine, 'local');
    const rNoCloud = await callVoiceHandle(localOnlyVoice, 'POST', '/api/voice/tts', 'u1', { text: '未配云端走本机', rate: 1 });
    assert.equal(rNoCloud.status, 200);
    assert.equal(rNoCloud.headers['x-voice-engine'], 'local');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('管理员云端配置接口：权限校验、在线验证保存、脱敏读取与清除', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-admin-'));
  const srv = await startFakeVolcServer((req, _body, res) => {
    if (req.headers['x-api-key'] !== 'good-key-123456') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 45000001, message: 'invalid api key' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ code: 0, data: Buffer.from('PROBE_MP3').toString('base64') }) +
        '\n' +
        JSON.stringify({ code: 20000000, message: 'OK' }) +
        '\n',
    );
  });

  try {
    const voice = createVoice({
      dataDir: tmp,
      machines: () => [],
      isAdmin: (acc) => acc === 'admin',
      volcConfigFile: path.join(tmp, 'none.json'),
      env: {},
    });

    // 非管理员被拒
    const denied = await callVoiceHandle(voice, 'GET', '/api/voice/cloud-config', 'member');
    assert.equal(denied.status, 403);

    // 错凭证验证失败且不落盘
    const bad = await callVoiceHandle(voice, 'POST', '/api/voice/cloud-config', 'admin', {
      apiKey: 'wrong-key',
      endpoint: srv.url,
      test: true,
    });
    assert.equal(bad.status, 400);
    assert.match(bad.json().error, /凭证验证失败/);
    assert.equal(fs.existsSync(path.join(tmp, 'voice', 'tts-cloud.json')), false);

    // 正确凭证验证通过并落盘（权限 600）
    const ok = await callVoiceHandle(voice, 'POST', '/api/voice/cloud-config', 'admin', {
      apiKey: 'good-key-123456',
      endpoint: srv.url,
      test: true,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json().config.configured, true);
    assert.equal(ok.json().config.source, 'ui');
    assert.ok(!JSON.stringify(ok.json()).includes('good-key-123456'));
    const mode = fs.statSync(path.join(tmp, 'voice', 'tts-cloud.json')).mode & 0o777;
    assert.equal(mode, 0o600);

    // 清除后恢复未配置
    const del = await callVoiceHandle(voice, 'DELETE', '/api/voice/cloud-config', 'admin');
    assert.equal(del.status, 200);
    assert.equal(del.json().config.configured, false);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TTS 前后端超时对齐：auto 有本机时云端短超时快速回退，无本机时云端拿满总预算，并输出耗时日志', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-align-'));
  let volcDelayMs = 200;
  let cloudCalls = 0;
  const srv = await startFakeVolcServer((_req, body, res) => {
    cloudCalls += 1;
    const t = setTimeout(() => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ code: 0, data: Buffer.from(`CLOUD:${body.req_params.text}`).toString('base64') }) +
          '\n' +
          JSON.stringify({ code: 20000000, message: 'OK' }) +
          '\n',
      );
    }, volcDelayMs);
    res.on('close', () => clearTimeout(t));
  });

  let localOnline = true;
  let lastLocalTimeout = 0;
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => logs.push(args.map(String).join(' '));

  try {
    const voice = createVoice({
      dataDir: tmp,
      machines: () => [
        {
          name: 'MacBook Pro',
          online: localOnline,
          asr: localOnline,
          tts: localOnline,
          async call(msg: any, timeoutMs: number) {
            lastLocalTimeout = timeoutMs;
            return { data: Buffer.from(`LOCAL:${msg.text}`).toString('base64'), mime: 'audio/wav' } as any;
          },
        },
      ],
      volcConfigFile: path.join(tmp, 'none.json'),
      env: { VOLC_TTS_API_KEY: 'test-key-align', VOLC_TTS_ENDPOINT: srv.url },
      ttsTimeouts: {
        firstTotalMs: 320,
        nextTotalMs: 500,
        firstAutoCloudMs: 120,
        nextAutoCloudMs: 220,
        minFallbackLocalMs: 100,
      },
    });

    // 1. auto + 有在线本机：豆包慢于 firstAutoCloudMs(120ms) 时及时超时并回退本机，且总耗时受控
    volcDelayMs = 220;
    const r1 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '首句超时回退测试', rate: 1, first: true });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['x-voice-engine'], 'local');
    assert.ok(Number(r1.headers['x-voice-synth-ms']) >= 100);
    assert.ok(lastLocalTimeout <= 320 && lastLocalTimeout >= 100, `local budget 应在 [100,320] 内，实际 ${lastLocalTimeout}`);
    assert.ok(logs.some((l) => l.includes('[voice] tts ok') && l.includes('fallback=cloud') && l.includes('first=1') && l.includes('cloud=') && l.includes('local=')));

    // 2. auto + 无在线本机：豆包耗时 220ms（大于 firstAutoCloudMs=120ms 但小于 firstTotalMs=320ms）应直接成功，不提前掐断
    localOnline = false;
    const r2 = await callVoiceHandle(voice, 'POST', '/api/voice/tts', 'admin', { text: '离线电脑给足云端预算', rate: 1, first: true });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers['x-voice-engine'], 'cloud');
    assert.equal(r2.buf.toString(), 'CLOUD:离线电脑给足云端预算');
    assert.ok(cloudCalls >= 2);
    assert.ok(logs.some((l) => l.includes('[voice] tts ok engine=cloud') && l.includes('chars=10')));
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('前端取消 HTTP 请求时联动中止上游豆包合成：不回退本机、不触发冷却退避、记 canceled 日志', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cancel-'));
  let upstreamAborted = false;
  let upstreamStartedResolve: (() => void) | null = null;
  const upstreamStarted = new Promise<void>((r) => {
    upstreamStartedResolve = r;
  });
  let mode: 'hang' | 'fast' = 'hang';

  const srv = await startFakeVolcServer((req, body, res) => {
    if (mode === 'hang') {
      upstreamStartedResolve?.();
      req.on('close', () => {
        if (!res.writableEnded) upstreamAborted = true;
      });
      res.on('close', () => {
        if (!res.writableEnded) upstreamAborted = true;
      });
      // 故意挂住不返回，等客户端取消
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ code: 0, data: Buffer.from(`FAST:${body.req_params.text}`).toString('base64') }) +
        '\n' +
        JSON.stringify({ code: 20000000, message: 'OK' }) +
        '\n',
    );
  });

  let localCalls = 0;
  const logs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => logs.push(args.map(String).join(' '));

  const voice = createVoice({
    dataDir: tmp,
    machines: () => [
      {
        name: 'MacBook Pro',
        online: true,
        asr: true,
        tts: true,
        async call() {
          localCalls += 1;
          return { data: Buffer.from('LOCAL').toString('base64'), mime: 'audio/wav' } as any;
        },
      },
    ],
    volcConfigFile: path.join(tmp, 'none.json'),
    env: { VOLC_TTS_API_KEY: 'test-key-cancel', VOLC_TTS_ENDPOINT: srv.url },
    ttsTimeouts: { firstTotalMs: 5_000, nextTotalMs: 5_000, firstAutoCloudMs: 4_000, nextAutoCloudMs: 4_000, minFallbackLocalMs: 1_000 },
  });

  const relaySrv = http.createServer(async (req, res) => {
    await voice.handle(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'), 'admin');
  });

  try {
    await new Promise<void>((r) => relaySrv.listen(0, '127.0.0.1', () => r()));
    const port = (relaySrv.address() as { port: number }).port;

    // 连续取消 3 次：每次都应联动中止上游、不回退本机、不触发冷却
    for (let k = 0; k < 3; k++) {
      upstreamAborted = false;
      const ac = new AbortController();
      const p = fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `取消测试第${k}次`, rate: 1, first: true }),
        signal: ac.signal,
      }).catch((e) => e);
      if (k === 0) await upstreamStarted;
      else await new Promise((r) => setTimeout(r, 40));
      ac.abort();
      await p;
      // 给事件循环一点时间传播断连信号到假豆包服务器
      for (let w = 0; w < 20 && !upstreamAborted; w++) await new Promise((r) => setTimeout(r, 15));
      assert.equal(upstreamAborted, true, `第 ${k + 1} 次前端取消应联动中止上游豆包连接`);
    }

    assert.equal(localCalls, 0, '前端取消后不应继续回退调本机 Kokoro');
    assert.ok(logs.some((l) => l.includes('[voice] tts canceled')), '应记录 canceled 日志');

    // 取消 3 次后豆包不应被误判进入冷却：立刻切回正常模式应直接走云端成功
    mode = 'fast';
    const rOk = await fetch(`http://127.0.0.1:${port}/api/voice/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '取消后立刻恢复云端', rate: 1, first: true }),
    });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.headers.get('x-voice-engine'), 'cloud');
    assert.equal(Buffer.from(await rOk.arrayBuffer()).toString(), 'FAST:取消后立刻恢复云端');
    assert.equal(localCalls, 0);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    await new Promise<void>((r) => relaySrv.close(() => r()));
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('前端 voice.js：msgText 保留段落换行、云端切分长度收紧且超时与后端对齐', () => {
  const voiceJsPath = path.resolve(import.meta.dirname, '../public/voice.js');
  const code = fs.readFileSync(voiceJsPath, 'utf8');

  // 验证前后端超时对齐关系（前端响应头超时 > 后端总预算）
  const firstMatch = /TTS_FIRST_TIMEOUT_MS\s*=\s*(\d+)/.exec(code);
  const nextMatch = /TTS_NEXT_TIMEOUT_MS\s*=\s*(\d+)/.exec(code);
  assert.ok(firstMatch && nextMatch);
  assert.ok(Number(firstMatch[1]) > DEFAULT_TTS_TIMEOUTS.firstTotalMs, '前端首句超时应略大于后端首句总预算');
  assert.ok(Number(nextMatch[1]) > DEFAULT_TTS_TIMEOUTS.nextTotalMs, '前端后续段超时应略大于后端后续总预算');

  // 在轻量沙箱里执行 voice.js 提取真实 AwenVoice.msgText 和 AwenVoice.sentenceChunks
  const sandbox: any = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    AbortController,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    addEventListener() {},
    document: {
      addEventListener() {},
      querySelectorAll: () => [],
      getElementById: () => null,
      body: {},
      visibilityState: 'visible',
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    innerWidth: 1280,
    matchMedia: () => ({ matches: false }),
    location: { protocol: 'https:', host: 'example.com' },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  const av = sandbox.AwenVoice;
  assert.ok(av && typeof av.msgText === 'function' && typeof av.sentenceChunks === 'function');

  // 模拟脱离 DOM 的克隆节点（浏览器里 cloneNode.innerText 会退化为 textContent 丢掉 <p> 换行）
  const makeEl = (tag: string, children: any[] = [], cls = '') => {
    const node: any = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      cls,
      childNodes: children,
      removed: false,
      get innerText() {
        // 故意模拟 detached node 退化：直接拼接文本、不加任何换行
        const walk = (n: any): string => (n.nodeType === 3 ? n.nodeValue : (n.childNodes || []).map(walk).join(''));
        return walk(this);
      },
      querySelector(sel: string) {
        if (sel === '.md-body') return this.cls === 'md-body' ? this : (this.childNodes || []).find((c: any) => c.cls === 'md-body');
        return null;
      },
      querySelectorAll(sel: string) {
        const wanted = new Set(sel.split(',').map((s) => s.trim()));
        const hit: any[] = [];
        const walk = (n: any, parent?: any) => {
          if (n.nodeType !== 1) return;
          if (wanted.has(n.tagName.toLowerCase()) || (n.cls && wanted.has(`.${n.cls}`))) {
            hit.push({
              remove() {
                if (parent) parent.childNodes = parent.childNodes.filter((x: any) => x !== n);
              },
            });
            return;
          }
          for (const ch of [...(n.childNodes || [])]) walk(ch, n);
        };
        walk(this);
        return hit;
      },
      cloneNode() {
        const clone = (n: any): any => (n.nodeType === 3 ? { ...n } : makeEl(n.tagName, (n.childNodes || []).map(clone), n.cls));
        return clone(this);
      },
    };
    return node;
  };
  const txt = (s: string) => ({ nodeType: 3, nodeValue: s });

  const msgEl = makeEl('div', [
    makeEl(
      'div',
      [
        makeEl('p', [txt('「接入火山云端语音识别与通话快答」已经全部做完上线了。')]),
        makeEl('p', [
          txt(
            '主要做了两块：一是把按住说话和打电话都切到了火山流式语音识别 2.0，由服务端直连云端转写，不再强依赖 Mac 本机 Whisper，未配凭证或异常时自动回退；二是把语音通话链路提速了，加上 Awen 热进程保活、精简通话上下文、云端转写直投省掉往返、首句尽早播报衔接豆包云端朗读，并补了全链路耗时打点。',
          ),
        ]),
        makeEl('p', [
          txt(
            '23:25 核对结果：提交 d4987bdcb650 已合入 main 并部署上线（版本 2026.12.21.41），MacBook Pro 电脑端也已更新重启，23:25 启动的新进程正跑着同一提交。类型检查、单测、语音回归和真实火山接口端到端验收都过了（离线按住说话 100% 准确，通话流式 618ms 收口直投）。',
          ),
        ]),
        makeEl('p', [txt('注意点：你手机真机上的实际手感还没实测过，网页看到更新提示点一下刷新，回头直接按住说话或打个电话试试延迟就行。')]),
      ],
      'md-body',
    ),
    makeEl('div', [txt('#415 卡片内容不应被朗读')], 'wcards'),
  ]);

  const extracted = av.msgText(msgEl);
  assert.equal(extracted.split('\n').length, 4, 'msgText 应保留 4 个段落换行');
  assert.ok(!extracted.includes('卡片内容'), '应过滤 .wcards');

  const chunks = av.sentenceChunks(extracted, 'cloud');
  assert.ok(chunks.length >= 5, `402 字 4 段回复应拆成至少 5 段小块，实际 ${chunks.length}`);
  assert.ok(chunks[0].text.length <= 55, `首块应 ≤55 字，实际 ${chunks[0].text.length}`);
  for (const ch of chunks) {
    assert.ok(ch.text.length <= 120, `云端单块应 ≤120 字避免长合成超时，实际 ${ch.text.length}：${ch.text}`);
  }

  // 极端情况：300 字无标点长文也会被安全硬切到 ≤120 字
  const noPunct = av.sentenceChunks('测试无标点长文本'.repeat(40), 'cloud');
  assert.ok(noPunct[0].text.length <= 55);
  for (const ch of noPunct) {
    assert.ok(ch.text.length <= 120, `无标点长文单块也应 ≤120 字，实际 ${ch.text.length}`);
  }
});
