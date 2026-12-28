// 前端朗读防卡死端到端验证（隔离 relay + 无头 Chrome）：
// 1) 区分「正在准备朗读」和「正在朗读」状态：等待 /api/voice/tts 时显示 spinner 与“正在准备朗读…”，音频真正开播后才切到“正在朗读”和声波；
// 2) /api/voice/tts 超时保护：接口挂住时按超时自动中止并平滑回退系统自带语音，不干等 60 秒静音；
// 3) 试听超时：strict 模式下超时明确提示并干净收尾。
// 用法（仓库根目录）：node relay/test/e2e-tts-antihang.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tts-antihang-')));
const procs = [];
const port = await freePort();
const relay = spawn(path.join(ROOT, 'relay/node_modules/.bin/tsx'), ['src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', AUTO_UPDATE_AGENTS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
});
procs.push(relay);
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-antihang-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`,
  '--no-first-run', '--lang=zh-CN', '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: 'ignore' });
procs.push(chrome);

let wsUrl;
for (let i = 0; i < 150 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {}
  await sleep(150);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const waitFor = async (fn, what, ms = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error('等不到 ' + what);
};

// 生成 0.45 秒合法 24kHz 16-bit mono WAV（静音正弦）供浏览器 Web Audio 真解码播放
function makeWavBase64(sec = 0.45, sr = 24000) {
  const samples = Math.floor(sr * sec);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 4000), 44 + i * 2);
  }
  return buf.toString('base64');
}

let ok = 0, bad = 0;
const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };

try {
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(400);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`!!window.AwenVoice && typeof S !== 'undefined' && !!S.token`), 'AwenVoice 加载完成');

  const wavB64 = makeWavBase64(0.5);

  // 1. 验证「正在准备朗读…」→ 音频真正开播后才切「正在朗读」
  const phaseRes = await ev(`(async () => {
    const raw = Uint8Array.from(atob(${JSON.stringify(wavB64)}), (c) => c.charCodeAt(0));
    const orig = window.fetch;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/voice/caps')) {
        return Promise.resolve(new Response(JSON.stringify({ asr: false, tts: true, ttsCloud: true, ttsLocal: false, ttsEngine: 'cloud', ttsVoices: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (String(url).includes('/api/voice/tts')) {
        return new Promise((resolve) => setTimeout(() => {
          resolve(new Response(raw.slice(0), { status: 200, headers: { 'content-type': 'audio/wav', 'x-voice-engine': 'cloud' } }));
        }, 550));
      }
      return orig(url, init);
    };
    const p = window.AwenVoice.speak('测试状态切换。', { label: '正在朗读' });
    await new Promise((r) => setTimeout(r, 150));
    const bar1 = document.getElementById('vc-player');
    const prepSnap = {
      phase: window.AwenVoice.speakPhase(),
      barPhase: bar1?.dataset.vcPhase,
      barText: bar1?.querySelector('.vc-pt')?.textContent,
      hasSpin: !!bar1?.querySelector('.vc-spin'),
      hasEq: !!bar1?.querySelector('.vc-eq'),
    };
    await new Promise((r) => setTimeout(r, 550));
    const bar2 = document.getElementById('vc-player');
    const playSnap = {
      phase: window.AwenVoice.speakPhase(),
      barPhase: bar2?.dataset.vcPhase,
      barText: bar2?.querySelector('.vc-pt')?.textContent,
      hasSpin: !!bar2?.querySelector('.vc-spin'),
      hasEq: !!bar2?.querySelector('.vc-eq'),
    };
    await p;
    window.fetch = orig;
    return { prepSnap, playSnap, endPhase: window.AwenVoice.speakPhase(), endBar: !!document.getElementById('vc-player') };
  })()`);

  check(
    phaseRes.prepSnap.phase === 'preparing' &&
      phaseRes.prepSnap.barPhase === 'preparing' &&
      phaseRes.prepSnap.barText === '正在准备朗读…' &&
      phaseRes.prepSnap.hasSpin &&
      !phaseRes.prepSnap.hasEq,
    '等待音频期间显示「正在准备朗读…」+ 加载圈（未提前显示正在朗读）',
    JSON.stringify(phaseRes.prepSnap),
  );
  check(
    phaseRes.playSnap.phase === 'playing' &&
      phaseRes.playSnap.barPhase === 'playing' &&
      phaseRes.playSnap.barText === '正在朗读' &&
      phaseRes.playSnap.hasEq &&
      !phaseRes.playSnap.hasSpin,
    '拿到音频真正开播后切换为「正在朗读」+ 声波',
    JSON.stringify(phaseRes.playSnap),
  );
  check(phaseRes.endPhase === 'idle' && !phaseRes.endBar, '播完后自动收起播放条并回到 idle', JSON.stringify(phaseRes));

  // 2. 验证 /api/voice/tts 挂住时超时中止并平滑回退系统自带语音（不干等 60 秒）
  const timeoutRes = await ev(`(async () => {
    const origFetch = window.fetch;
    let aborted = false;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/voice/caps')) {
        return Promise.resolve(new Response(JSON.stringify({ asr: false, tts: true, ttsCloud: true, ttsLocal: false, ttsEngine: 'cloud', ttsVoices: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (String(url).includes('/api/voice/tts')) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return origFetch(url, init);
    };
    // 观测系统自带 speechSynthesis.speak 调用
    const sysSpoken = [];
    const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
    window.speechSynthesis.speak = (u) => {
      sysSpoken.push(u.text);
      setTimeout(() => { u.onstart?.({}); }, 20);
      setTimeout(() => { u.onend?.({}); }, 120);
    };
    const t0 = Date.now();
    await window.AwenVoice.speak('超时兜底测试。', { label: '正在朗读', timeoutMs: 650 });
    const elapsed = Date.now() - t0;
    const toastTxt = document.getElementById('toasts')?.innerText || '';
    window.speechSynthesis.speak = origSpeak;
    window.fetch = origFetch;
    return { aborted, elapsed, sysSpoken, toastTxt, endPhase: window.AwenVoice.speakPhase() };
  })()`);

  check(
    timeoutRes.aborted && timeoutRes.elapsed >= 600 && timeoutRes.elapsed < 3000,
    `接口挂住时按超时主动中止（实测 ${timeoutRes.elapsed}ms，不干等 60 秒）`,
    JSON.stringify(timeoutRes),
  );
  check(
    timeoutRes.sysSpoken.length === 1 && timeoutRes.sysSpoken[0].includes('超时兜底测试') && /超时.*自带的声音/.test(timeoutRes.toastTxt),
    '超时后弹出提示并平滑回退到系统自带语音播完',
    JSON.stringify(timeoutRes),
  );

  // 3. strict 试听模式超时：提示超时并干净结束，不误报系统声音
  const strictRes = await ev(`(async () => {
    const origFetch = window.fetch;
    let aborted = false;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/voice/caps')) {
        return Promise.resolve(new Response(JSON.stringify({ asr: false, tts: true, ttsCloud: true, ttsLocal: false, ttsEngine: 'cloud', ttsVoices: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (String(url).includes('/api/voice/tts')) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return origFetch(url, init);
    };
    const t0 = Date.now();
    await window.AwenVoice.speak('试听一下。', { label: '试听', engine: 'cloud', strict: true, timeoutMs: 500 });
    const elapsed = Date.now() - t0;
    const toastTxt = document.getElementById('toasts')?.innerText || '';
    window.fetch = origFetch;
    return { aborted, elapsed, toastTxt, speaking: window.AwenVoice.speaking(), phase: window.AwenVoice.speakPhase() };
  })()`);

  check(
    strictRes.aborted && strictRes.elapsed >= 450 && strictRes.elapsed < 2500 && !strictRes.speaking && strictRes.phase === 'idle' && /试听超时/.test(strictRes.toastTxt),
    `试听模式超时明确提示并干净收尾（${strictRes.elapsed}ms）`,
    JSON.stringify(strictRes),
  );

  check(!errs.length, '页面零脚本报错', JSON.stringify(errs));
} catch (e) {
  bad++;
  fails.push(String(e));
  console.log('✘ 异常:', e.message, '\n--- rlog ---\n', rlog.slice(-1000));
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  for (const p of procs) { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } }
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(prof, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
}
