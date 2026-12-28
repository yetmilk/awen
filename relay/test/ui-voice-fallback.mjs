// 真浏览器验收（390 手机）：通话边说边转没成时，手机端尽快改走整段上传，不干等 15 秒、不重复投递。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-voice-fb-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', VOLC_ASR_API_KEY: 'mock', VOLC_ASR_STREAM_ENDPOINT: 'ws://127.0.0.1:9/x', VOLC_ASR_ENDPOINT: 'ws://127.0.0.1:9/x' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = '';
relay.stdout.on('data', (d) => (relayLog += d));
relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 接入一台三家模型齐全的电脑端
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'demo', path: '/tmp/demo', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'secretary_codex', 'secretary_gemini', 'voice_asr', 'voice_tts', 'voice_call_fast'] }));
a.send(JSON.stringify({
  t: 'providers',
  providers: [
    { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_oauth', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-haiku-5-5', kind: 'text' }] }] },
    { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-5.4-mini', kind: 'text' }] }] },
    { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-neon-medium', kind: 'text' }, { id: 'gemini-3.5-flash', kind: 'text' }] }] },
  ],
}));
await sleep(300);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-vf-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const events = [];
const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method) {
    events.push(m);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  }
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) errors.push(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await cmd('Page.enable');
await cmd('Network.enable');
await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.navigate', { url: `${base}/` });
await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const go = async (hash) => { await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2200); };
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };

// 假的流式连接：mode=dead 连上但谁也不应；mode=drop 说完后断开；mode=server 服务端自己在改走整段（慢，但会给结果）
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const Real = window.WebSocket;
  const T = window.__t = { mode: 'dead', posts: [], cancels: 0 };
  window.WebSocket = class extends Real {
    constructor(url, p) {
      if (!String(url).includes('/api/voice/asr-stream')) { super(url, p); return; }
      const f = { readyState: 0, close() { this.readyState = 3; }, send(d) {
        if (typeof d !== 'string') return;
        const m = JSON.parse(d);
        if (m.t === 'cancel') T.cancels++;
        if (m.t !== 'end') return;
        T.endAt = Date.now();
        const say = (o) => this.onmessage({ data: JSON.stringify(o) });
        if (T.mode === 'drop') setTimeout(() => { this.readyState = 3; this.onclose({ code: 1006 }); }, 200);
        if (T.mode === 'server') { say({ t: 'ack' }); setTimeout(() => say({ t: 'fallback' }), 3000); setTimeout(() => { T.finalAt = Date.now(); say({ t: 'final', id: 'x', dur: 1, text: '服务端转的', delivered: true, turnId: 'x' }); }, 7000); }
      } };
      setTimeout(() => { f.readyState = 1; f.onopen(); }, 50);
      return f;
    }
  };
  const rf = window.fetch;
  window.fetch = async (u, o) => {
    if (String(u).startsWith('/api/voice?')) {
      T.posts.push({ q: Object.fromEntries(new URLSearchParams(String(u).split('?')[1])), wait: Date.now() - T.endAt });
      return new Response(JSON.stringify({ id: 'y', dur: 1, text: '整段转的', asrMs: 5, delivered: true, turnId: 'y' }), { status: 200 });
    }
    return rf(u, o);
  };
})()` });
const turn = async (mode, waitMs) => {
  await ev(`window.__t.mode = '${mode}'; window.__t.posts = []; window.__t.cancels = 0; window.AwenVoice.startCall()`);
  await sleep(500);
  await ev(`document.querySelector('[data-vc-cmode=ptt]').click()`);
  await sleep(300);
  await ev(`document.querySelector('[data-vc-ptt]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))`);
  await sleep(1500);
  await ev(`document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))`);
  await sleep(waitMs);
  const r = await ev(`({ posts: window.__t.posts, cancels: window.__t.cancels, call: document.querySelector('#vc-call')?.innerText.replace(/\\s+/g, ' ') })`);
  await ev(`window.AwenVoice.endCall()`);
  await sleep(300);
  return r;
};
try {
  await go('#/sup');
  const dead = await turn('dead', 3200);
  check(dead?.posts.length === 1 && dead.posts[0].q.fallback === 'no_ack' && dead.posts[0].wait >= 1900 && dead.posts[0].wait < 2600, '连接没反应：约 2 秒就改走整段，并带上原因', JSON.stringify(dead));
  check(Number(dead?.posts[0]?.q.streamWaitMs) >= 1900 && dead.cancels === 1, '带上白等的时间，并让服务端作废流式那份', JSON.stringify(dead));
  const drop = await turn('drop', 1200);
  check(drop?.posts.length === 1 && drop.posts[0].q.fallback === 'closed:1006' && drop.posts[0].wait < 600, '连接断开：马上改走整段', JSON.stringify(drop));
  const server = await turn('server', 7600);
  check(server?.posts.length === 0 && /服务端转的/.test(server.call), '服务端自己在改走整段：手机接着等，不重复上传', JSON.stringify(server));
  check(!errors.length, '页面零脚本报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.stack);
} finally {
  a.close();
  await Promise.all([chrome, relay].map(async child => {
    if (child.exitCode !== null || child.signalCode) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill();
    await closed;
  }));
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 });
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(relayLog.slice(-2000));
  process.exit(bad ? 1 : 0);
}
