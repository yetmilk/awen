/**
 * 通话端到端验收（真 Chrome + 真 relay + 真人录音当麦克风 + 真 CAM++ 声纹；只有火山识别协议、电脑端模型和本机音色是假的）：
 * 1. 思考时接着说：两句各是一条消息，不拼接，合成一轮回；
 * 2. 识别中就接着说：前一句照样进聊天，不丢；
 * 3. 播报时插话：马上停声，不打断服务端那一轮，新话单独一句；
 * 4. 没出声的几种：合成失败再要一次、元素被系统拦、问不到朗读能力——最后都要放出来，并把原因报给服务端；
 * 5. 先应一声、隔很久才有正文：正文照样念。
 * 用法：node test/ui-voice-turns.mjs [relay 目录] [只跑这几组，逗号分隔]
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer } from 'ws';

const RELAY = path.resolve(process.argv[2] ?? '.');
const ONLY = (process.argv[3] ?? '').split(',').filter(Boolean);
const BENCH = process.env.VOICE_BENCH_DIR || '/Users/alice/.gemini/antigravity-cli/brain/12345678-0000-0000-0000-000000000000/scratch/sv-bench';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(40); } return null; };
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-voice-turns-'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-vt-'));
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x === undefined ? '' : typeof x === 'string' ? x : JSON.stringify(x)); } };

// 假的火山流式识别：每次连接认出 asrText 当时的内容；asrDelay 是说完后多久才给终稿
let asrText = '你好', asrDelay = 0;
const volc = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await new Promise((r) => volc.once('listening', r));
const frame = (obj, last, seq) => {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
  const s = Buffer.alloc(4), l = Buffer.alloc(4);
  s.writeInt32BE(last ? -seq : seq); l.writeUInt32BE(gz.length);
  return Buffer.concat([Buffer.from([0x11, (0x9 << 4) | (last ? 3 : 1), 0x11, 0]), s, l, gz]);
};
volc.on('connection', (ws) => {
  let n = 0; const text = asrText, delay = asrDelay;
  ws.on('message', (raw) => {
    const b = Buffer.from(raw);
    if ((b[1] >> 4) !== 2) return;
    const last = !!(b[1] & 2), seq = ++n;
    const out = () => ws.readyState === 1 && ws.send(frame({ result: { text, utterances: text ? [{ text, definite: last }] : [] } }, last, seq));
    if (last && delay) setTimeout(out, delay); else out();
  });
});

const port = await freePort();
const mp = volc.address().port;
const relay = spawn(process.execPath, [path.join(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], {
  cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', VOLC_ASR_API_KEY: 'mock', VOLC_ASR_STREAM_ENDPOINT: `ws://127.0.0.1:${mp}/async`, VOLC_ASR_ENDPOINT: `ws://127.0.0.1:${mp}/nostream`, VOICE_SPEAKER_MODEL: path.join(BENCH, 'campplus.onnx'), VOICE_SPEAKER_AUTO_DOWNLOAD: '0' },
});
let relayLog = '';
relay.stdout.on('data', (d) => (relayLog += d));
relay.stderr.on('data', (d) => (relayLog += d));
const base = `http://127.0.0.1:${port}`;
await until(async () => { try { return (await fetch(`${base}/api/version`)).ok; } catch { return false; } }, 20000);
const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：plan 决定这一轮怎么回；朗读回一段嘟声
const runs = [], stops = [], tts = [];
let plan = () => {}, ttsFail = 0, ttsSec = 0.5;
const wav = (sec) => { const n = Math.round(sec * 16000), b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 6)), 44 + i * 2); return b.toString('base64'); };
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (agent.onopen = r));
const tx = (o) => agent.send(JSON.stringify(o));
const say = (m, seq, text) => tx({ t: 'sup_stream', roundId: m.roundId, seq, text });
const done = (m, text) => { tx({ t: 'sup_stream', roundId: m.roundId, seq: 99, text: '', done: true }); tx({ t: 'sup_done', roundId: m.roundId, ok: true, text, model: m.model, conv: { id: 'c1', continued: !!m.delta } }); };
agent.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.t === 'sup_run') { runs.push(m); plan(m); }
  if (m.t === 'sup_stop') { stops.push(m); tx({ t: 'sup_done', roundId: m.roundId, ok: false, canceled: true, error: '已停止', model: 'claude-haiku-5-5', conv: { id: 'c1', kept: true } }); }
  if (m.t === 'voice_tts') {
    if (ttsFail > 0) { ttsFail--; return tx({ t: 'reply', reqId: m.reqId, ok: false, error: '假的合成失败' }); }
    tts.push(m.text);
    tx({ t: 'reply', reqId: m.reqId, ok: true, data: { data: wav(ttsSec), mime: 'audio/wav' } });
  }
};
tx({ t: 'hello', machine: { id: 'mac', name: '测试电脑' }, projects: [{ id: 'p1', name: 'demo', path: '/tmp/demo', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'voice_asr', 'voice_tts', 'voice_call_fast', 'sup_delta', 'sec_handled'] });
tx({ t: 'providers', providers: [{ id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-haiku-5-5', kind: 'text' }] }] }] });

const dport = await freePort();
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', 'about:blank'], { stdio: 'ignore' });
const target = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch { return null; } }, 15000);
const cdp = new WebSocket(target);
await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(), errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) errors.push(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await cmd('Page.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
// 麦克风换成能随时放真人录音的假流；记下真的放出去的声音
const voicePcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(BENCH, 'sr-data/enroll/fangjun-sr-1.wav'), '-af', 'silenceremove=start_periods=1:start_threshold=-35dB,volume=1.5', '-t', '3', '-ar', '16000', '-ac', '1', '-f', 'wav', '-']).toString('base64');
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const T = window.__t = { plays: [], toasts: [], live: new Set() };
  delete window.speechSynthesis; Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }); // 和安卓 App 一样没有自带朗读
  let mc, dest, buf;
  navigator.mediaDevices.getUserMedia = async () => {
    mc ??= new AudioContext(); await mc.resume(); dest ??= mc.createMediaStreamDestination();
    buf ??= await mc.decodeAudioData(Uint8Array.from(atob('${voicePcm}'), (c) => c.charCodeAt(0)).buffer);
    return dest.stream.clone();
  };
  T.speak = (sec) => new Promise((r) => { const s = mc.createBufferSource(); s.buffer = buf; s.connect(dest); T.live.add(s); s.__mic = true; s.onended = () => { r(); }; s.start(0, 0, sec); });
  const st = AudioBufferSourceNode.prototype.start, sp = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (...a) { if (!this.__mic) T.plays.push({ via: 'ctx', at: Date.now(), node: this }); return st.apply(this, a); };
  AudioBufferSourceNode.prototype.stop = function (...a) { const p = T.plays.find((x) => x.node === this); if (p) p.stopAt = Date.now(); return sp.apply(this, a); };
  const pl = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { if (String(this.src).startsWith('data:')) return pl.call(this); if (T.blockEl) return Promise.reject(new DOMException('被拦了', 'NotAllowedError')); T.plays.push({ via: 'el', at: Date.now() }); return pl.call(this); };
  // 声音通道挂起、resume 叫不醒（模拟系统把它停了）
  const rs = AudioContext.prototype.resume; const gd = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state');
  Object.defineProperty(BaseAudioContext.prototype, 'state', { get() { return T.ctxDown > 0 && this !== mc ? 'suspended' : gd.get.call(this); } });
  AudioContext.prototype.resume = function () { if (T.ctxDown > 0 && this !== mc) { T.ctxDown--; return new Promise(() => {}); } return rs.call(this); };
  const rf = window.fetch;
  window.fetch = (u, o) => (T.capsDown && String(u).startsWith('/api/voice/caps') ? Promise.reject(new TypeError('断网')) : rf(u, o));
})()` });
await cmd('Page.navigate', { url: `${base}/` });
await sleep(400);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(token)}); 1`);
await cmd('Page.navigate', { url: `${base}/#/sup` });
await cmd('Page.reload', { ignoreCache: true });
await until(() => ev(`!!document.querySelector('[data-vc-call]') && !!window.AwenVoice`), 10000);

const state = () => ev(`window.AwenVoice._getCall()?.state`);
const waitState = (s, ms) => until(async () => (await state()) === s, ms);
const plays = () => ev(`window.__t.plays.map(({ node, ...x }) => x)`);
const chat = () => { // 聊天记录（真存盘的）
  const out = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.jsonl') && !p.includes('/timing/')) for (const l of fs.readFileSync(p, 'utf8').split('\n')) { try { const x = JSON.parse(l); if (x.kind === 'user' || x.kind === 'sup_msg') out.push({ kind: x.kind, text: String(x.text).split('\n')[0], seq: x.seq }); } catch {} } } };
  walk(data);
  return out.sort((a, b) => a.seq - b.seq);
};
const timing = () => { try { return fs.readFileSync(path.join(data, 'timing/voice.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const speakMic = async (text, sec = 1.5) => { asrText = text; await ev(`window.__t.speak(${sec})`); };
const scene = async (name, fn) => {
  if (ONLY.length && !ONLY.includes(name)) return;
  plan = () => {}; asrDelay = 0; ttsFail = 0; ttsSec = 0.5; runs.length = stops.length = tts.length = 0;
  await ev(`Object.assign(window.__t, { plays: [], blockEl: false, ctxDown: 0, capsDown: false }); 1`);
  const from = chat().at(-1)?.seq ?? 0;
  const b = await ev(`(() => { const e = document.querySelector('[data-vc-call]'); e.scrollIntoView(); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 });
  if (!await waitState('listen', 5000)) check(false, `${name}：通话没开起来`);
  await sleep(350);
  try { await fn(() => chat().filter((x) => x.seq > from)); } catch (e) { check(false, name + ' 异常', e.stack); }
  await ev(`window.AwenVoice.endCall()`);
  await sleep(500);
};

try {
  await scene('think', async (msgs) => {
    plan = (m) => { if (runs.length === 2) { say(m, 1, '两件都看好了。'); setTimeout(() => done(m, '两件都看好了。'), 150); } }; // 第一轮一直想着
    await speakMic('帮我看一下今天的安排。');
    check(await waitState('think'), '思考接着说：第一句发出去了');
    await speakMic('还有昨天部署的情况。', 2.2);
    check(await until(() => runs.length === 2), '思考接着说：第二句开了新的一轮', runs.length);
    await until(async () => (await plays()).length);
    const u = msgs().filter((x) => x.kind === 'user').map((x) => x.text);
    check(u.join('|') === '帮我看一下今天的安排。|还有昨天部署的情况。', '两句各是一条消息，没有拼接', u);
    const p = runs[1].delta?.prompt ?? runs[1].prompt;
    check(p.includes('今天的安排') && p.includes('昨天部署的情况'), '新的一轮两句都带上了，没丢前一句');
    check(stops.length === 1 && stops[0].keepWarm === true, '旧的一轮静默停掉一次、热进程保留', stops);
    check(runs.every((x) => x.effort === 'low'), '通话轮思考强度 low');
    check(tts.join('') === '两件都看好了。' && (await plays()).length === 1, '回复只念一遍', { tts, plays: await plays() });
  });

  await scene('asr', async (msgs) => {
    plan = (m) => { say(m, 1, '一起说。'); setTimeout(() => done(m, '一起说。'), 100); };
    asrDelay = 1500;
    await speakMic('第一句还在识别。');
    check(await waitState('asr'), '识别中接着说：第一句在转文字');
    asrDelay = 0;
    await speakMic('第二句接着来了。', 2.4);
    await until(async () => (await plays()).length);
    const u = msgs().filter((x) => x.kind === 'user').map((x) => x.text);
    check(u.join('|') === '第一句还在识别。|第二句接着来了。', '前一句没丢，也没拼接', u);
    check(runs.length === 1 && /第一句还在识别/.test(runs[0].delta?.prompt ?? runs[0].prompt), '两句合成一轮回，不白开一轮', runs.length);
  });

  await scene('empty', async (msgs) => {
    plan = (m) => { if (runs.length === 2) { say(m, 1, '接着回你。'); setTimeout(() => done(m, '接着回你。'), 100); } };
    await speakMic('查一下订单系统。');
    await waitState('think');
    asrText = '';
    await ev(`document.querySelector('.vc-cb[data-vc-break]').click()`); // 点了“打断”却没再说话
    check(await until(() => runs.length === 2, 6000), '接着说却没内容：原来那句照样回');
    check(!!await until(async () => (await plays()).length), '并且念出来', await state());
    check(msgs().filter((x) => x.kind === 'user').length === 1, '不多出空消息');
  });

  await scene('barge', async (msgs) => {
    ttsSec = 6;
    plan = (m) => { if (runs.length === 1) { say(m, 1, '今天有三件事，第一件是官网改版。'); setTimeout(() => done(m, '今天有三件事，第一件是官网改版。'), 1200); } else { say(m, 1, '好，先说第二件。'); setTimeout(() => done(m, '好，先说第二件。'), 100); } };
    await speakMic('今天有什么事。');
    check(await waitState('speak'), '播报插话：开始念了');
    await until(async () => (await plays()).length);
    await sleep(300);
    const t0 = Date.now();
    const talking = speakMic('先说第二件。', 2.4);
    const cut = await until(async () => (await plays())[0]?.stopAt, 4000);
    check(cut && cut - t0 < 1500, `开口后 ${cut - t0}ms 停声`);
    await talking;
    check(await until(() => runs.length === 2), '新话单独开一轮');
    await until(async () => (await plays()).length === 2);
    check(!stops.length, '插话只停播报，不打断服务端那一轮', stops);
    await until(() => msgs().length === 4, 3000);
    check(msgs().map((x) => x.text).join('|') === '今天有什么事。|今天有三件事，第一件是官网改版。|先说第二件。|好，先说第二件。', '聊天里四条都完整', msgs());
    check(!(runs[1].delta?.prompt ?? '').includes('还没等你回完'), '上一句已经回过，不再重复回');
  });

  await scene('fail', async () => {
    plan = (m) => { say(m, 1, '合成会失败一次。'); setTimeout(() => done(m, '合成会失败一次。'), 100); };
    ttsFail = 1;
    await speakMic('试一下朗读。');
    check(!!await until(async () => (await plays()).length), '合成失败一次：再要一次就放出来了');
    check(!!await until(() => timing().some((x) => /^合成/.test(x.playError ?? ''))), '失败原因记到服务端', timing().at(-1));
  });

  await scene('blocked', async () => {
    plan = (m) => { say(m, 1, '被系统拦住的声音。'); setTimeout(() => done(m, '被系统拦住的声音。'), 100); };
    await speakMic('再试一下朗读。');
    await waitState('think', 6000);
    await ev(`Object.assign(window.__t, { blockEl: true, ctxDown: 0 }); 1`);
    check(!!await until(async () => (await plays()).length), '元素被拦时走声音通道能出声', await state());
  });

  await scene('ctxdown', async () => {
    plan = (m) => setTimeout(() => { say(m, 1, '声音通道挂起了。'); setTimeout(() => done(m, '声音通道挂起了。'), 100); }, 700);
    await speakMic('通道挂起试试。');
    await waitState('think', 6000);
    await ev(`Object.assign(window.__t, { blockEl: true, ctxDown: 4 }); 1`);
    const p = await until(async () => (await plays()).at(-1), 9000);
    check(p?.via === 'ctx', '通道挂起、元素也被拦：恢复后补放，没有丢', p);
    check(!!await until(() => timing().some((x) => /播放: NotAllowedError/.test(x.playError ?? ''))), '拦截原因记到服务端', timing().at(-1));
  });

  await scene('ptt', async (msgs) => {
    plan = (m) => { if (runs.length === 2) { say(m, 1, '还是回你这句。'); setTimeout(() => done(m, '还是回你这句。'), 100); } };
    await speakMic('查一下订单。');
    await waitState('think');
    await ev(`document.querySelector('[data-vc-cmode="ptt"]').click()`);
    const p = await ev(`(() => { const r = document.querySelector('[data-vc-ptt]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    check(await until(() => runs.length === 2, 3000), '按住说误碰一下：原来那句马上接着回，不干等', { runs: runs.length, state: await state() });
    check(!!await until(async () => (await plays()).length), '并且念出来');
    check(msgs().filter((x) => x.kind === 'user').length === 1, '不多出消息');
    await ev(`document.querySelector('[data-vc-cmode="natural"]').click()`);
  });

  await scene('tail', async () => {
    plan = (m) => { say(m, 1, '好的，已经开了事项。'); setTimeout(() => done(m, '已经开了事项。'), 5000); };
    await speakMic('开个事项。');
    await until(async () => (await plays()).length);
    check(await until(async () => stops.length === 0 && (await state()) === 'think', 6000), '念完一段还没结束：接着等');
    check(await waitState('listen', 7000), '结果没有新内容：回到听你说，不干等两分钟', await state());
    check((await plays()).length === 1, '不重复念', await plays());
  });

  await scene('late', async (msgs) => {
    plan = (m) => { const t = `第${runs.length}次回。`; setTimeout(() => { say(m, 1, t); setTimeout(() => done(m, t), 100); }, 1500); };
    asrDelay = 4500;
    await speakMic('转得很慢的一句。');
    await waitState('asr');
    asrDelay = 0;
    await speakMic('后一句先到。', 2.2);
    await until(() => msgs().filter((x) => x.kind === 'user').length === 2, 8000);
    check(!!await until(async () => (await plays()).length, 8000), '前一句比后一句还晚转完：用户等的回复照样念', { state: await state(), runs: runs.length });
    check(msgs().filter((x) => x.kind === 'user').length === 2, '晚到的那句也进了聊天', msgs());
  });

  await scene('caps', async () => {
    plan = (m) => { say(m, 1, '照样能念。'); setTimeout(() => done(m, '照样能念。'), 100); };
    await ev(`window.__t.capsDown = true; 1`);
    await sleep(100);
    await speakMic('问不到能力也要念。');
    check(!!await until(async () => (await plays()).length), '一次没问到朗读能力，不当成不能朗读');
  });

  await scene('gap', async () => {
    plan = (m) => { say(m, 1, '我查一下。'); setTimeout(() => done(m, '我查一下。查到了，一共三条。'), 5500); };
    await speakMic('查一下反馈有几条。');
    check(!!await until(() => tts.some((x) => x.includes('查到了')), 12000), '先应一声、隔 5 秒多才有正文：正文照样念', { tts, state: await state() });
    check(!!await until(async () => (await plays()).length === 2, 3000) && tts.join('') === '我查一下。查到了，一共三条。', '不重复念开头', tts);
  });

  check(!errors.length, '页面零脚本报错', errors.join('\n'));
} finally {
  agent.close(); volc.close();
  await Promise.all([chrome, relay].map((p) => p.exitCode != null ? 0 : new Promise((r) => { p.once('close', r); p.kill(); })));
  for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(relayLog.slice(-Number(process.env.LOG || 2500)));
  process.exit(bad ? 1 : 0);
}
