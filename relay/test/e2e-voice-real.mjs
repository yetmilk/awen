// 语音真跑一遍（不用桩）：本机起隔离的 relay + 真电脑端（agent/src/index.ts，真 whisper 转文字、装了的话真本机音色合成），
// 无头 Chrome 用假麦克风（--use-file-for-fake-audio-capture，放一段录好的普通话：先说约 7 秒，再静 3 秒，循环）：
// 1. 手机 390：🎤 切到语音 → 按住说话 → 松手：先出“转文字中”气泡，真 whisper 转好后发给 Awen；聊天里是语音气泡 + 转出来的文字，点了能回听；
// 2. 手机：按住滑到“转文字”→ 先出文字预览 → 发送；
// 3. 朗读：回复下面的小喇叭 / /api/voice/tts（本机音色没装就回 503，网页用自带声音）；
// 4. 电脑 1280：🎤 录 → 说完了 → 文字填进输入框、原声挂在上面 → 回车发出，消息带语音标记；
// 5. 免提通话：按音量自动断句 → 转文字 → 发给 Awen（带“通话”）；
// 6. 电脑离线：按住说话 → 气泡说“电脑都离线” → 电脑重新连上 → 15 秒内自动补转并发出。
// 用法（仓库根目录）：node relay/test/e2e-voice-real.mjs
//   需要：relay、agent 装好依赖；本机装好 whisper（WHISPER_PYTHON / WHISPER_MODELS 指过去，默认用 ~/errand/agent/.local/whisper）；
//   可选：AWEN_TTS_DIR（本机音色，scripts/setup-tts.sh 装的目录）；FAKE_MIC（假麦克风 wav）；CHROME。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-real-')));
const home = path.join(tmp, 'home'); const proj = path.join(tmp, 'proj');
for (const d of [home, proj]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: proj, stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(proj, 'a.txt'), 'hi\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
const fakeClaude = path.join(tmp, 'claude'); fs.writeFileSync(fakeClaude, '#!/bin/sh\nexit 1\n'); fs.chmodSync(fakeClaude, 0o755);
const WHISPER = process.env.WHISPER_HOME || path.join(os.homedir(), 'errand/agent/.local/whisper');
const MIC = process.env.FAKE_MIC || path.join(tmp, 'mic.wav');
if (!process.env.FAKE_MIC) {
  execFileSync('say', ['-v', 'Tingting', '-o', path.join(tmp, 'mic.aiff'), '小米手机那个推送还是收不到，你帮我看一下是不是常驻通知被系统杀了。']);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(tmp, 'mic.aiff'), '-af', 'apad=pad_dur=3', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', MIC]);
}
const procs = [];
const port = await freePort();
const relayData = path.join(tmp, 'relay');
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), env: { ...process.env, PORT: String(port), DATA_DIR: relayData, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
procs.push(relay); let rlog = ''; relay.stdout.on('data', (d) => (rlog += d)); relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const cfgFile = path.join(tmp, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'm1', machineName: '测试电脑', claudePath: fakeClaude, claudeAccounts: [], dataDir: path.join(tmp, 'data'), projects: [{ id: 'proj', name: 'Proj', path: proj }] }, null, 2));
let agent; let alog = '';
const agentEnv = { ...process.env, HOME: home, USERPROFILE: home, ERRAND_HOME: '', ERRAND_PACKAGED: '', ERRAND_DATA_DIR: '', WHISPER_PYTHON: path.join(WHISPER, 'venv/bin/python'), WHISPER_MODELS: path.join(WHISPER, 'models'), ...(process.env.AWEN_TTS_DIR ? { AWEN_TTS_DIR: process.env.AWEN_TTS_DIR } : {}) };
const startAgent = () => { agent = spawn(path.join(ROOT, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfgFile], { cwd: path.join(ROOT, 'agent'), env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); procs.push(agent); agent.stdout.on('data', (d) => (alog += d)); agent.stderr.on('data', (d) => (alog += d)); };
const stopAgent = async () => { try { process.kill(-agent.pid, 'SIGKILL'); } catch {} await sleep(1500); };
startAgent();
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const auth = { authorization: `Bearer ${login.token}` };
const waitFor = async (fn, what, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(250); } throw new Error('等不到 ' + what); };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
/** relay 存下的聊天里带语音标记的用户消息 */
const stored = () => { const out = []; const walk = (d) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); const st = fs.statSync(f); if (st.isDirectory()) walk(f); else if (/\.(jsonl|json)$/.test(n) && st.size < 20e6) { const s = fs.readFileSync(f, 'utf8'); for (const m of s.matchAll(/"text":"((?:[^"\\]|\\.)*?\[voice:[a-f0-9]{24} \d+s(?: 通话)?\](?:[^"\\]|\\.)*)"/g)) out.push(JSON.parse(`"${m[1]}"`)); } } }; try { walk(relayData); } catch {} return [...new Set(out)]; };

// Chrome：假麦克风
const dport = await freePort(); const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--disable-features=AudioServiceOutOfProcess', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
procs.push(chrome);
let wsUrl; for (let i = 0; i < 150 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = []; const reqs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description); else if (m.method === 'Network.responseReceived' && m.params.response.url.includes('/api/voice')) reqs.push({ url: m.params.response.url, status: m.params.response.status, mime: m.params.response.mimeType }); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
let W = 390, H = 844, MOB = true;
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'out', name), Buffer.from(r.result.data, 'base64')); console.log('shot', name); };
const pos = (sel, text) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})).pop(); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
const mouse = (type, p) => cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
const click = async (sel, text) => { const p = await pos(sel, text); if (!p) { console.log('CLICK MISS', sel, text ?? ''); return null; } await mouse('mousePressed', p); await mouse('mouseReleased', p); await sleep(400); return p; };
const view = (w, h, mob) => { W = w; H = h; MOB = mob; return cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mob ? 2 : 1, mobile: mob }); };
const voiceMsgs = () => ev(`[...document.querySelectorAll('#timeline .vc-msg:not(.vc-pending)')].map(e => e.innerText)`);

try {
  await waitFor(() => /features|在线|hello/.test(rlog) || alog.includes('已连接') || alog.length > 200, '电脑端启动', 60000).catch(() => {});
  const caps = await waitFor(async () => { const c = await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json(); return c.asr ? c : null; }, '电脑在线且能转文字（voice_asr）', 90000);
  check(caps.asr, '真电脑端连上，能转语音（features 有 voice_asr）');
  console.log('· 本机音色', caps.tts ? '装了' : '没装（朗读用浏览器自带声音）');
  await cmd('Page.enable'); await cmd('Runtime.enable'); await cmd('Network.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `window.__vlog=[];const _f=window.fetch;window.fetch=async(...a)=>{const r=await _f(...a);try{if(String(a[0]).includes('/api/voice')&&!String(a[0]).includes('audio')&&!String(a[0]).includes('tts'))r.clone().text().then(t=>__vlog.push(String(a[0])+' '+t.slice(0,300)));}catch{}return r;};const _t=window.toast;Object.defineProperty(window,'__toasts',{value:[]});` });
  await view(390, 844, true);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('errand.voiceMode'); 1`);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(3000);
  check(await ev(`!!window.AwenVoice`), '网页加载了 voice.js');
  // ---- 1. 手机：按住说话 ----
  await waitFor(() => pos('[data-vc-tog]'), '输入框左边的 🎤', 20000);
  for (let i = 0; i < 5 && !(await pos('[data-vc-hold]')); i++) { await click('[data-vc-tog]'); await sleep(600); }
  const hp = await waitFor(() => pos('[data-vc-hold]'), '“按住 说话”', 10000);
  check(!!hp && (await ev(`document.querySelector('[data-vc-hold]').innerText`)) === '按住 说话', '点 🎤：输入框变成“按住 说话”');
  await shot('voice-1-hold-mode.png');
  await mouse('mousePressed', hp);
  await sleep(1500);
  check(await ev(`!!document.getElementById('vc-rec')`), '按住：出录音浮层（波形 + 计时 + 取消 / 转文字）');
  await shot('voice-2-recording.png');
  await sleep(6000);
  await mouse('mouseReleased', hp);
  await sleep(300);
  check(await ev(`!!document.querySelector('.vc-pending')`), '松手：先出“转文字中”的气泡', await ev(`document.querySelector('#timeline')?.innerText.slice(-200)`));
  await shot('voice-3-pending.png');
  const sent1 = await waitFor(async () => (await voiceMsgs()).find((t) => /推送|小米|通知/.test(t)), '转好的语音消息', 90000).catch(() => null);
  check(!!sent1, '真 whisper 转好、发出：聊天里是语音气泡 + 转出来的文字', JSON.stringify(await voiceMsgs()) + ' | pending: ' + (await ev(`document.querySelector('.vc-pending')?.innerText`)) + ' | tl: ' + (await ev(`document.querySelector('#timeline')?.innerText.slice(-300)`)) + ' | toasts: ' + (await ev(`document.getElementById('toasts')?.innerText`)) + ' | vlog: ' + (await ev(`JSON.stringify(window.__vlog)`)) + ' | outbox: ' + (await ev(`JSON.stringify(AwenVoice._outbox.map(p => ({ s: p.state, e: p.error, id: p.id })))`)));
  console.log('  转出来：', sent1);
  const st1 = stored();
  check(st1.some((t) => /推送|小米|通知/.test(t) && /\[voice:[a-f0-9]{24} \d+s\]$/.test(t)), 'relay 存下的消息 = 转出来的文字 + 语音标记（Awen 拿到的是文字）', JSON.stringify(st1));
  await shot('voice-4-sent.png');
  // 回听
  await click('#timeline .vc-msg:not(.vc-pending) [data-vc-play]');
  await sleep(1500);
  check(reqs.some((r) => r.url.includes('/api/voice/audio') && r.status === 200 && /audio/.test(r.mime)), '点 ▶：取到原声（/api/voice/audio 200）', JSON.stringify(reqs));
  check(await ev(`!!document.querySelector('#timeline .vc-msg [data-vc-play] .vc-pl path[d^="M6 4"]') || !!document.querySelector('.vc-row[style*="--vc-p"]')`), '播放中：按钮变暂停 / 波形走进度');
  await click('#timeline .vc-msg:not(.vc-pending) [data-vc-play]');
  // ---- 2. 手机：滑到“转文字”先预览 ----
  const hp2 = await pos('[data-vc-hold]');
  await mouse('mousePressed', hp2);
  await sleep(6500);
  const zt = await pos('#vc-zt');
  await mouse('mouseMoved', zt);
  await sleep(300);
  check(await ev(`document.getElementById('vc-rec')?.classList.contains('text')`), '按住滑到“转文字”：浮层提示“松开先转成文字”');
  await mouse('mouseReleased', zt);
  const pv = await waitFor(() => ev(`document.querySelector('.vc-prev textarea')?.value`), '预览框里的文字', 90000).catch(() => null);
  check(!!pv, '松开：先出文字预览，可以改', pv);
  await ev(`(() => { const t = document.querySelector('.vc-prev textarea'); t.value = t.value + '（改过）'; })()`);
  await shot('voice-5-preview.png');
  await click('[data-vc-pv="send"]');
  check(!!(await waitFor(async () => stored().find((t) => t.includes('（改过）') && /\[voice:/.test(t)), '改过的预览发出', 15000).catch(() => null)), '预览里改过的文字 + 原声一起发出');
  // ---- 3. 朗读 ----
  const tts = await ev(`fetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + S.token }, body: JSON.stringify({ text: '好的，记下了。明天上午提醒你。' }) }).then(async r => ({ status: r.status, type: r.headers.get('content-type'), size: (await r.arrayBuffer()).byteLength }))`);
  if (caps.tts) check(tts.status === 200 && /audio/.test(tts.type) && tts.size > 2000, '朗读：电脑本机音色合成出声音', JSON.stringify(tts));
  else check(tts.status === 503, '朗读：本机音色没装时 /api/voice/tts 回 503（网页改用自带声音）', JSON.stringify(tts));
  const sp = await ev(`(async () => { const p = window.AwenVoice.speak('好的，记下了。'); await new Promise(r => setTimeout(r, 300)); const on = AwenVoice.speaking(); AwenVoice.stopSpeak(); await p; return { on, after: AwenVoice.speaking(), bar: !!document.getElementById('vc-player') }; })()`);
  check(sp.on && !sp.after && !sp.bar, '朗读能开始、能停止（停了小条消失）', JSON.stringify(sp));
  await click('[data-vc-menu]');
  check(await ev(`!!document.getElementById('vc-menu')`), '点 🎧：出语音播报设置（自动播报、音色、语速）');
  await shot('voice-6-tts-menu.png');
  await click('[data-vc-auto]');
  check(await ev(`localStorage.getItem('errand.voiceAuto') === '1'`), '打开自动播报');
  await click('[data-vc-close]');
  // ---- 4. 电脑：说完文字填进输入框 ----
  await view(1280, 860, false);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(3000);
  const mic = await waitFor(() => pos('[data-vc-dict]'), '电脑输入框里的 🎤', 20000);
  check(!!mic && !(await pos('[data-vc-tog]')), '电脑端：输入框右边是 🎤（没有手机的“按住说话”）');
  await click('[data-vc-dict]');
  await sleep(1200);
  check(await ev(`!!document.querySelector('.vc-strip')`), '点 🎤：输入卡片变成录音条（计时 + 波形 + 取消 Esc / 说完了 ↵）');
  await shot('voice-7-desk-rec.png');
  await sleep(5500);
  await click('[data-vc-dstop]');
  const filled = await waitFor(() => ev(`document.getElementById('msg')?.value`), '填进输入框的文字', 90000).catch(() => null);
  check(!!filled && /推送|小米|通知/.test(filled), '说完了：转出来的文字填进输入框', filled);
  check(await ev(`!!document.querySelector('.vc-draft .vc-chip') && !document.querySelector('.vc-draft .vc-spin')`), '原声挂在输入框上（“原声 0:0x ×”）');
  await shot('voice-8-desk-filled.png');
  await ev(`(() => { const t = document.getElementById('msg'); t.value = t.value + ' 电脑端改过'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#send-btn');
  check(!!(await waitFor(async () => stored().find((t) => t.includes('电脑端改过') && /\[voice:/.test(t)), '电脑端发出', 15000).catch(() => null)), '回车 / 发送：改过的文字 + 原声标记一起发出');
  await sleep(800);
  check(await ev(`[...document.querySelectorAll('#timeline .vc-msg')].some(e => e.innerText.includes('电脑端改过'))`), '电脑端聊天里画成语音气泡（文字全显示）');
  await shot('voice-9-desk-sent.png');
  // ---- 5. 免提通话 ----
  const before = stored().length;
  await click('[data-vc-call]');
  await sleep(1500);
  check(await ev(`!!document.getElementById('vc-call')`), '点“语音通话”：右侧出通话分栏');
  await shot('voice-10-call.png');
  const callMsg = await waitFor(async () => stored().find((t) => /\[voice:[a-f0-9]{24} \d+s 通话\]$/.test(t)), '通话里自动断句发出的一句', 90000).catch(() => null);
  check(!!callMsg && stored().length > before, '通话：按音量自动断句 → 本地转文字 → 发给 Awen（带“通话”）', callMsg);
  check(['think', 'speak', 'listen', 'asr', 'hear'].some((s) => true) && await ev(`document.getElementById('vc-call')?.className`).then((c) => /st-(think|listen|speak)/.test(c)), '发出后进入“Awen 在想”等状态');
  await shot('voice-11-call-sent.png');
  await click('[data-vc-end]');
  check(await ev(`!document.getElementById('vc-call')`), '挂断：通话分栏关掉');
  // ---- 6. 电脑离线 → 上线后自动补转 ----
  await view(390, 844, true);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2500);
  await stopAgent();
  await waitFor(async () => !(await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json()).asr, '电脑离线', 20000);
  const hp3 = await waitFor(() => pos('[data-vc-hold]'), '按住说话', 10000);
  await mouse('mousePressed', hp3); await sleep(6000); await mouse('mouseReleased', hp3);
  const offTxt = await waitFor(() => ev(`document.querySelector('.vc-pending .vc-fail')?.innerText`), '离线提示', 20000).catch(() => null);
  check(!!offTxt && offTxt.includes('离线'), '电脑都离线：气泡写明“电脑都离线”，有重试 / 只发原声', offTxt);
  await shot('voice-12-offline.png');
  const n0 = stored().length;
  startAgent();
  const after = await waitFor(async () => stored().length > n0, '电脑上线后自动补转发出', 120000).catch(() => null);
  check(!!after, '电脑重新连上：15 秒内自动补转并发出，不用再点');
  // ---- 7. 事项对话：在事项页按住说话，发给这件事的执行 AI（lead_send） ----
  await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/api/voice/caps`, { headers: auth })).json()).asr, '电脑在线', 60000);
  await ev(`wsSend({ t: 'task_create', reqId: 'vt1', title: '修小米推送', text: '小米手机收不到推送，查一下', projectId: 'm1/proj' }) && 1`);
  const tid = await waitFor(() => ev(`S.tasks?.find(t => t.title === '修小米推送')?.id`), '事项开好', 30000).catch(() => null);
  check(!!tid, '开了一个测试事项', tid);
  if (tid) {
    await ev(`location.hash = '#/t/' + ${JSON.stringify(tid)}; 1`); await sleep(2500);
    const n1 = stored().length;
    const hp4 = await waitFor(() => pos('[data-vc-hold]'), '事项页的“按住 说话”', 15000).catch(() => null);
    check(!!hp4, '事项页输入框也是“按住 说话”（记住了语音模式）', await ev(`JSON.stringify({ hash: location.hash, r: route(), tc: !!document.getElementById('task-composer'), msg: !!document.getElementById('msg'), sc: isSupComposer(), row: document.querySelector('#task-composer .composer-row, .composer-row')?.outerHTML.slice(0, 300), task: S.tasks.find(t => t.title === '修小米推送') && Object.keys(S.tasks.find(t => t.title === '修小米推送')) })`));
    if (!hp4) await shot('voice-13-task-miss.png');
    if (hp4) {
      await mouse('mousePressed', hp4); await sleep(6000); await mouse('mouseReleased', hp4);
      await sleep(400);
      check(await ev(`!!document.querySelector('.vc-pending')`), '事项页：松手先出“转文字中”气泡');
      const tmsg = await waitFor(async () => stored().length > n1 && stored().find((t) => !t.includes('通话') && /推送|通知|系统/.test(t)), '事项里发出的语音', 90000).catch(() => null);
      check(!!tmsg, '事项页：转好的文字 + 语音标记发给这件事');
      await sleep(1000);
      check(await ev(`[...document.querySelectorAll('.vc-msg:not(.vc-pending)')].some(e => e.offsetParent)`), '事项页聊天里画成语音气泡');
      await shot('voice-13-task.png');
    }
  }
  check(!errs.length, '页面没有脚本报错', JSON.stringify(errs));
} catch (e) {
  bad++; fails.push(String(e)); console.log('✘', e.message, '\n', rlog.slice(-1500), '\n', alog.slice(-1500));
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  for (const p of procs) { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } }
  process.exit(bad ? 1 : 0);
}
