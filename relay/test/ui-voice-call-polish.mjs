// 真浏览器验收（390 手机 + 1280 电脑）：
// 1. 语音设置抽屉与设置 › 个性化中的「我的固定声纹」入口与录制面板；
// 2. LiveKit 通话界面 500 字长回复字幕完整显示（不再在 220 字硬截断）、可滚动、自动跟随底部，且手动上滑后不抢回滚动条。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-voice-polish-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'demo', path: '/tmp/demo', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'voice_asr', 'voice_tts', 'voice_call_fast'] }));
await sleep(300);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-vp-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) errors.push(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('../out', { recursive: true });
  fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64'));
};
await cmd('Page.enable');
await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.navigate', { url: `${base}/` });
await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const go = async (hash) => { await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(1800); };

let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };

try {
  // 1. 手机端设置首页「通话声纹」入口 -> 一键打开固定声纹录制面板
  await go('#/settings');
  const hasSettingsEntry = await ev(`!!document.querySelector('[data-action="voiceprint-open"]')`);
  check(hasSettingsEntry, '手机设置页显示「通话声纹」入口');
  await ev(`document.querySelector('[data-action="voiceprint-open"]')?.click(); 1`);
  await sleep(600);
  const vpPanelState = await ev(`(() => {
    const p = document.getElementById('vc-vp-panel');
    const phrase = document.querySelector('.vc-vp-phrase')?.textContent || '';
    const recBtn = document.querySelector('[data-vc-vp-rec]')?.textContent || '';
    return { open: !!p && !p.hidden, phrase, recBtn };
  })()`);
  check(vpPanelState?.open && vpPanelState.phrase.includes('Awen') && vpPanelState.recBtn.includes('开始录音'), '点击设置 › 通话声纹直接展开固定声纹录制面板', JSON.stringify(vpPanelState));
  await shot('voice-voiceprint-mobile');
  await ev(`document.querySelector('[data-vc-close]')?.click(); 1`);
  await sleep(250);

  // 2. 通话界面长回复字幕：完整显示（>220 字不截断）+ 可滚动 + 自动跟随底部 + 手动上滑不被拉回
  await go('#/');
  await ev(`window.AwenVoice.startCall()`);
  await sleep(700);
  const longText = [
    '不是认我的声音，现在已经认准你的声音了。',
    '要真是误锁成我的声音或者刚才的背景声，你后面这三句话就会被声纹全拦在外面，我根本收不到。',
    '不过刚才拨通头两秒确实有个隐患：咱们之前默认拿通话接通后的第一段人声来建你的声纹底板。',
    '如果刚点接通那一刻你还没开口，旁边正好有人大声说话或者开着外放视频，第一句确实有可能先录进背景里的声音，污染最开始的底板。',
    '现在已经补齐了设置里的固定声纹录制能力，你可以在安静环境花几秒录一句长期保存，以后接通第一秒就认准你。',
    '同时也把未注册零声纹的首句门限收紧了，过滤掉刚接通时的短促碎词和远处底噪。',
    '最后这一句是完整尾巴校验标记：字幕滚动到底部完整可见。',
  ].join('\n');

  const scrollTest = await ev(`(async () => {
    const c = window.AwenVoice._getCall();
    if (!c) return { err: 'no call' };
    c.last = '他现在是不是认的是你的声音？';
    c.state = 'speak';
    c.streamReply = ${JSON.stringify(longText.slice(0, 260))};
    window.AwenVoice.setCallMode('natural');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const cap = document.querySelector('#vc-call .vc-cap');
    const firstLen = (cap?.querySelector('.a')?.textContent || '').length;

    // 继续追加完整 330+ 字回复，检查自动跟随到底部且包含最末尾标记
    c.streamReply = ${JSON.stringify(longText)};
    window.AwenVoice.setCallMode('natural');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const fullText = cap?.querySelector('.a')?.textContent || '';
    const autoBottom = {
      scrollHeight: cap?.scrollHeight || 0,
      clientHeight: cap?.clientHeight || 0,
      scrollTop: cap?.scrollTop || 0,
      overflowY: cap ? getComputedStyle(cap).overflowY : '',
      nearBottom: cap ? (cap.scrollHeight - cap.scrollTop - cap.clientHeight) <= 12 : false,
    };

    // 模拟用户手动上滑回看顶部，再推进新字时不应强行拉回底部
    cap.scrollTop = 0;
    cap.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 40));
    c.streamReply = ${JSON.stringify(longText + ' 追加一句不影响用户回看。')};
    window.AwenVoice.setCallMode('natural');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const stayedTop = cap.scrollTop < 30;
    return { firstLen, fullLen: fullText.length, hasTail: fullText.includes('字幕滚动到底部完整可见'), autoBottom, stayedTop };
  })()`);

  check(scrollTest.firstLen > 220 && scrollTest.hasTail, '长回复字幕不再在 220 字硬截断，完整显示尾部文字', JSON.stringify({ firstLen: scrollTest.firstLen, fullLen: scrollTest.fullLen, hasTail: scrollTest.hasTail }));
  check(scrollTest.autoBottom?.overflowY === 'auto' && scrollTest.autoBottom.scrollHeight > scrollTest.autoBottom.clientHeight && scrollTest.autoBottom.nearBottom, '长字幕区域可滚动且自动跟随最新底部内容', JSON.stringify(scrollTest.autoBottom));
  check(scrollTest.stayedTop === true, '用户手动上滑回看时不会强行抢回底部', JSON.stringify(scrollTest));

  // 滚回底部截一张干净的手机通话长字幕图
  await ev(`(() => { const cap = document.querySelector('#vc-call .vc-cap'); if (cap) cap.scrollTop = cap.scrollHeight; })()`);
  await sleep(150);
  await shot('voice-call-subtitle-scroll-mobile');
  await ev(`window.AwenVoice.endCall(); 1`);

  // 3. 电脑端 1280×800：设置 › AI 怎么干活 中的「我的固定声纹」入口
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await go('#/settings/work');
  const deskVpBtn = await ev(`!!document.querySelector('[data-action="voiceprint-open"]')`);
  check(deskVpBtn, '电脑端设置 › AI 怎么干活显示「我的固定声纹」入口');
  await ev(`document.querySelector('[data-action="voiceprint-open"]')?.click(); 1`);
  await sleep(500);
  const deskPanelOpen = await ev(`!document.getElementById('vc-vp-panel')?.hidden`);
  check(deskPanelOpen, '电脑端点击「我的固定声纹」正常打开录制面板');
  await shot('voice-voiceprint-desktop');

  check(errors.length === 0, '全程无页面 JS 异常', errors.join(' | '));
  console.log(`\n结果：${ok} 通过，${bad} 失败`);
  if (bad > 0) process.exitCode = 1;
} finally {
  try { a.close(); } catch {}
  try { cdp.close(); } catch {}
  try { chrome.kill(); } catch {}
  try { relay.kill(); } catch {}
  await sleep(150);
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
