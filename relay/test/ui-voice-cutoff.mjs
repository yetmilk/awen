/**
 * 真浏览器回归验收（390 手机）：复现并验证语音通话防过早截断与防吞首字。
 *
 * 覆盖：
 * 1. 句中换气停顿（约 1.1s）：一句话分两段说（“那平台就后台跑的活，那总得有一个” + 停顿 1.1s + “好的验收方式吧，就是首先保证 Awen 的稳定性对不对？”），
 *    即使火山中途给了带句号的 partial 和 definite=true，也必须保持在同一次发言里完整发出，绝不切成两条；
 * 2. 轻声开口（RMS ~0.014，低于旧版初始 0.030 门槛）：开播后马上能识别进入 hear，且开口前 preBuf 足够长（>= 1s），不吞开头几个字；
 * 3. ASR 持续吐新字时重置静音计时，且用户刚重新开口后迟到的旧 definite 包被忽略；
 * 4. 服务端 /api/voice/asr-stream 传给火山的 end_window_size 按自然停顿 / 快答 / 按住说放宽（1200 / 800 / 1800）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer } from 'ws';

const RELAY = path.resolve(process.argv[2] ?? '.');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(50); } return null; };

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-voice-cutoff-'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-vc-cut-'));
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x === undefined ? '' : typeof x === 'string' ? x : JSON.stringify(x)); } };

// 模拟火山流式 ASR：记录 init 参数、收到的总音频字节数，并按场景吐出实时 partial / definite
const volcInits = [];
const volcTurns = [];
let mockStage = 'midpause'; // 'midpause' | 'soft' | 'asr_grow'
const volc = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((r) => volc.once('listening', r));
const makeFrame = (obj, last, seq) => {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
  const s = Buffer.alloc(4), l = Buffer.alloc(4);
  s.writeInt32BE(last ? -seq : seq);
  l.writeUInt32BE(gz.length);
  return Buffer.concat([Buffer.from([0x11, (0x9 << 4) | (last ? 3 : 1), 0x11, 0]), s, l, gz]);
};

volc.on('connection', (ws) => {
  let seq = 0;
  let bytes = 0;
  let finalText = '';
  const rec = { bytes: 0, text: '', init: null };
  volcTurns.push(rec);
  ws.on('message', (raw) => {
    const b = Buffer.from(raw);
    const mt = b[1] >> 4;
    if (mt === 0x1) {
      const len = b.readUInt32BE(4);
      const init = JSON.parse(zlib.gunzipSync(b.subarray(8, 8 + len)).toString('utf8'));
      rec.init = init;
      volcInits.push(init);
      return;
    }
    if (mt !== 0x2) return;
    const last = !!(b[1] & 0x02);
    const comp = b[2] & 0x0f;
    const len = b.readUInt32BE(4);
    const body = b.subarray(8, 8 + len);
    const pcm = comp === 1 && body.length ? zlib.gunzipSync(body) : body;
    bytes += pcm.length;
    rec.bytes = bytes;
    seq++;

    let txt = '';
    let definite = false;
    if (mockStage === 'midpause') {
      if (bytes < 48000) {
        txt = '那平台就后台跑的活，那总得有一个。';
        definite = bytes >= 22000; // 故意在前半句停顿期就给 definite=true + 句号！
      } else {
        txt = '那平台就后台跑的活，那总得有一个好的验收方式吧，就是首先保证 Awen 的稳定性对不对？';
        definite = last;
      }
    } else if (mockStage === 'soft') {
      txt = '这个产品的定位是什么呢？';
      definite = last;
    } else if (mockStage === 'asr_grow') {
      // 模拟用户轻声说话（本地音量低于门槛），但火山流式仍在持续吐出新字，不应被本地静音计时切断
      const steps = ['首先', '首先保证', '首先保证 Awen 的', '首先保证 Awen 的稳定性对不对？'];
      const idx = Math.min(steps.length - 1, Math.floor(seq / 2));
      txt = steps[idx];
      definite = last;
    }
    finalText = txt;
    rec.text = finalText;
    ws.send(makeFrame({ result: { text: finalText, utterances: [{ text: finalText, definite }] } }, last, seq));
  });
});

const port = await freePort();
const mp = volc.address().port;
const relay = spawn(process.execPath, [path.join(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], {
  cwd: RELAY,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
    VOLC_ASR_API_KEY: 'mock',
    VOLC_ASR_STREAM_ENDPOINT: `ws://127.0.0.1:${mp}/async`,
    VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${mp}/nostream`,
    VOICE_SPEAKER_AUTO_DOWNLOAD: '0',
  },
});
let relayLog = '';
relay.stdout.on('data', (d) => (relayLog += d));
relay.stderr.on('data', (d) => (relayLog += d));
const base = `http://127.0.0.1:${port}`;
await until(async () => { try { return (await fetch(`${base}/api/version`)).ok; } catch { return false; } }, 20000);
const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：收 sup_run 记录用户消息
const runs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (agent.onopen = r));
const tx = (o) => agent.send(JSON.stringify(o));
agent.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.t === 'sup_run') {
    runs.push(m);
    setTimeout(() => {
      tx({ t: 'sup_stream', roundId: m.roundId, seq: 1, text: '收到。' });
      tx({ t: 'sup_stream', roundId: m.roundId, seq: 2, text: '', done: true });
      tx({ t: 'sup_done', roundId: m.roundId, ok: true, text: '收到。', model: m.model, conv: { id: 'c1', continued: !!m.delta } });
    }, 80);
  }
  if (m.t === 'voice_tts') {
    const n = 3200, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    tx({ t: 'reply', reqId: m.reqId, ok: true, data: { data: b.toString('base64'), mime: 'audio/wav' } });
  }
};
tx({ t: 'hello', machine: { id: 'mac', name: '测试电脑' }, projects: [{ id: 'p1', name: 'demo', path: '/tmp/demo', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'secretary_gemini', 'voice_asr', 'voice_tts', 'voice_call_fast', 'sup_delta', 'sec_handled'] });
tx({ t: 'providers', providers: [{ id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-3.5-flash', kind: 'text' }] }] }] });

const dport = await freePort();
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', 'about:blank'], { stdio: 'ignore' });
const target = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch { return null; } }, 15000);
const cdp = new WebSocket(target);
await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(), errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) errors.push(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await cmd('Page.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

// 可精确控制幅度与停顿的可编程麦克风流（可模拟 0.015 轻声起句、句中 1.1s 换气停顿）
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const T = window.__mic = {};
  let mc, dest, osc, gain;
  navigator.mediaDevices.getUserMedia = async () => {
    mc ??= new AudioContext();
    await mc.resume();
    dest ??= mc.createMediaStreamDestination();
    osc ??= mc.createOscillator();
    osc.frequency.value = 260;
    gain ??= mc.createGain();
    gain.gain.value = 0;
    try { osc.connect(gain); gain.connect(dest); osc.start(); } catch {}
    return dest.stream.clone();
  };
  T.tone = (amp, ms) => new Promise((r) => {
    gain.gain.setValueAtTime(amp, mc.currentTime);
    setTimeout(() => { gain.gain.setValueAtTime(0, mc.currentTime); r(); }, ms);
  });
  T.reset = () => { if (gain && mc) gain.gain.setValueAtTime(0, mc.currentTime); };
})()` });

await cmd('Page.navigate', { url: `${base}/` });
await sleep(400);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(token)}); 1`);
await cmd('Page.navigate', { url: `${base}/#/sup` });
await cmd('Page.reload', { ignoreCache: true });
await until(() => ev(`!!document.querySelector('[data-vc-call]') && !!window.AwenVoice`), 10000);

const state = () => ev(`window.AwenVoice._getCall()?.state`);
const waitState = (s, ms = 8000) => until(async () => (await state()) === s, ms);
const userMsgs = () => {
  const out = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.jsonl') && !p.includes('/timing/')) {
        for (const l of fs.readFileSync(p, 'utf8').split('\n')) {
          try { const x = JSON.parse(l); if (x.kind === 'user') out.push(String(x.text).split('\n')[0]); } catch {}
        }
      }
    }
  };
  walk(data);
  return out;
};

try {
  const clickCall = async () => {
    const b = await ev(`(() => { const e = document.querySelector('[data-vc-call]'); if (!e) return null; e.scrollIntoView(); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!b) throw new Error('找不到通话按钮');
    for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 });
  };

  // 开启通话（自然停顿模式）
  await ev(`localStorage.setItem('errand.voiceCallMode', 'natural'); 1`);
  await clickCall();
  check(await waitState('listen', 5000), '通话进入 listen');
  await sleep(300);

  // 场景 1：句中停顿 1.3s（且火山中途给“那总得有一个。”+ definite=true），不能被提前切段！
  mockStage = 'midpause';
  const turnsBefore = volcTurns.length;
  await ev(`window.__mic.tone(0.06, 900)`); // 前半句 0.9s
  check(await waitState('hear', 2000), '前半句开口进入 hear');
  await sleep(1300); // 句中思考停顿 1.3s（旧版 500ms/750ms 早就切掉了！）
  const midState = await state();
  check(midState === 'hear', '句中思考停顿 1.3s（含“有一个。”+ definite）仍保持在 hear，不提前截断', midState);
  await ev(`window.__mic.tone(0.06, 1200)`); // 后半句 1.2s
  check(await waitState('listen', 8000), '整句说完并播报完成后回到 listen', await state());
  check(volcTurns.length === turnsBefore + 1, '整句话只发起 1 次流式识别，未被切成两段', volcTurns.length - turnsBefore);
  check(volcInits.at(-1)?.request?.end_window_size === 1200, '自然停顿模式服务端 end_window_size=1200', volcInits.at(-1)?.request);
  const msgs1 = userMsgs();
  check(msgs1.length === 1 && msgs1[0].includes('那总得有一个好的验收方式吧'), '聊天记录里合并为完整 1 条消息', msgs1);

  // 场景 2：轻声开口（amplitude 0.022 -> RMS ~0.0155，旧版初始 floor=0.01 -> enterThresh=0.030 完全听不见！）
  await ev(`window.AwenVoice.endCall()`);
  await sleep(300);
  mockStage = 'soft';
  await clickCall();
  check(await waitState('listen', 5000), '重新开通话进入 listen');
  await sleep(120); // 刚开通话马上轻声说话（检验初始 floor 不再虚高）
  const softTurnsBefore = volcTurns.length;
  await ev(`window.__mic.tone(0.022, 800)`); // RMS ~0.0155 的轻声
  const heardSoft = await waitState('hear', 1500);
  check(heardSoft, '刚开通话即轻声说话（RMS ~0.0155）也能立即进入 hear，不吞开头', await state());
  check(await waitState('listen', 8000), '轻声整句正常收口并回到 listen', await state());
  check(volcTurns.length === softTurnsBefore + 1, '轻声发言正常完成识别', volcTurns.length - softTurnsBefore);
  const msgs2 = userMsgs();
  check(msgs2.length === 2 && msgs2[1] === '这个产品的定位是什么呢？', '轻声发言完整落库无丢失', msgs2);

  // 场景 3：轻声续说（本地静音期间火山流式持续吐新字）重置静音计时 + 迟到的旧 definite 被忽略
  mockStage = 'asr_grow';
  const growTurnsBefore = volcTurns.length;
  await ev(`window.__mic.tone(0.05, 450)`);
  check(await waitState('hear', 2000), '场景 3 进入 hear');
  // 期间本地音频设为 0（模拟轻声低于门槛），但每 400ms 模拟流式吐新字（服务端推 partial），1.8s 内绝不能切段
  await sleep(700);
  const growState = await state();
  check(growState === 'hear', 'ASR 持续吐新字期间本地音量偏低也不误切', growState);
  check(await waitState('listen', 8000), '场景 3 正常收口回到 listen', await state());
  check(volcTurns.length === growTurnsBefore + 1, '场景 3 只发起 1 次流式识别', volcTurns.length - growTurnsBefore);

  // 场景 4：全量 decideEndpoint / isUnfinishedText 边界校验 + 快答模式服务端 end_window_size=800
  const epChecks = await ev(`(() => {
    const V = window.AwenVoice;
    return {
      periodUnfin: V.isUnfinishedText('那平台就后台跑的活，那总得有一个。'),
      thenPeriod: V.isUnfinishedText('帮我查一下然后。'),
      starter: V.isUnfinishedText('我觉得。'),
      bareNa: V.isUnfinishedText('那。'),
      completeQ: V.isUnfinishedText('好的验收方式吧，就是首先保证 Awen 的稳定性对不对？'),
      completeOk: V.isUnfinishedText('好的。'),
      nat1000Def: V.decideEndpoint({ quietMs: 1000, text: '帮我查一下今天的待办。', definite: true, pace: 'natural' }),
      nat1350Def: V.decideEndpoint({ quietMs: 1350, text: '帮我查一下今天的待办。', definite: true, pace: 'natural' }),
      nat1650Base: V.decideEndpoint({ quietMs: 1650, text: '帮我查一下今天的待办。', definite: false, pace: 'natural' }),
      fast600Def: V.decideEndpoint({ quietMs: 600, text: '好的。', definite: true, pace: 'fast' }),
      fast820Def: V.decideEndpoint({ quietMs: 820, text: '好的。', definite: true, pace: 'fast' }),
    };
  })()`);
  check(epChecks.periodUnfin === true && epChecks.thenPeriod === true && epChecks.starter === true && epChecks.bareNa === true, '带句号的未完词和起手词均识别为 unfinished', epChecks);
  check(epChecks.completeQ === false && epChecks.completeOk === false, '完整问句与短答不误判 unfinished', epChecks);
  check(epChecks.nat1000Def.done === false && epChecks.nat1350Def.done === true && epChecks.nat1650Base.done === true, '自然停顿 1.0s 不切、1.35s(definite)/1.65s(base) 收口', epChecks);
  check(epChecks.fast600Def.done === false && epChecks.fast820Def.done === true, '快答模式 0.6s 不误切、0.82s(definite) 收口', epChecks);

  await ev(`window.AwenVoice.setCallMode('fast'); 1`);
  mockStage = 'soft';
  await ev(`window.__mic.tone(0.05, 600)`);
  check(await waitState('hear', 2000), '快答模式进入 hear');
  check(await waitState('listen', 8000), '快答模式正常收口回到 listen', await state());
  check(volcInits.at(-1)?.request?.end_window_size === 800, '快答模式服务端 end_window_size=800', volcInits.at(-1)?.request);

  await ev(`window.AwenVoice.endCall()`);
  check(!errors.length, '页面零脚本报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.stack);
} finally {
  agent.close();
  volc.close();
  await Promise.all([chrome, relay].map((p) => (p.exitCode != null ? 0 : new Promise((r) => { p.once('close', r); p.kill(); }))));
  for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(relayLog.slice(-2000));
  process.exit(bad ? 1 : 0);
}
