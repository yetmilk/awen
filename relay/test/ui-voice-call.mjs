// 真浏览器验收（390 手机 + 1280 电脑）：
// 1. 设置 › AI 模型：独立「Awen 语音通话」行（三家平权原始型号 ID、默认省流（同厂低档）、选了发 set_awen_models.call）；
// 2. voice.js 两段式断句判停（decideEndpoint / isUnfinishedText）+ 流式/正文衔接防漏防重（reconcileFinalReply）；
// 3. 通话界面断句手感切换（「自然停顿」「快答」「按住说」对讲模式按钮）+ 非强制版本更新提示条（showReloadBanner）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-voice-call-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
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
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-vc-'));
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
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('../out', { recursive: true });
  fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64'));
};
await cmd('Page.enable');
await cmd('Network.enable');
await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.navigate', { url: `${base}/` });
await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const go = async (hash) => { await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2200); };
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els.at(-1); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) return null;
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(500);
  return r;
}
const wsSent = (from, re) => events.slice(from).some((e) => e.method === 'Network.webSocketFrameSent' && re.test(e.params.response.payloadData));
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };

try {
  // 1. 设置 › AI 模型：独立 Awen 语音通话行
  await go('#/settings/model');
  for (let i = 0; i < 80 && !await ev("!!document.querySelector('.awm-call')"); i++) await sleep(100);
  const callRowText = await ev(`document.querySelector('.awm-call')?.innerText?.replace(/\\s+/g, ' ') ?? ''`);
  check(/语音通话/.test(callRowText) && /默认省流（同厂低档）/.test(callRowText), '设置 › AI 模型直接显示「语音通话」且默认省流（同厂低档）', callRowText);
  const m0 = events.length;
  await tap('[data-action=awen-job-pick][data-job=call]');
  const tabs = await ev(`[...document.querySelectorAll('dialog[open] [data-tab]')].map(b => b.dataset.tab).join(',')`);
  check(tabs.includes('claude') && tabs.includes('openai') && tabs.includes('google'), '通话模型选择器三家平权（Claude/OpenAI/Gemini）', tabs);
  await tap('dialog[open] [data-tab=google]');
  await sleep(300);
  await tap('dialog[open] [data-id="gemini-3.5-flash"]');
  await sleep(500);
  check(wsSent(m0, /"t":"set_awen_models".*"call":"gemini-3.5-flash"/), '选定通话模型发送 set_awen_models.call');
  const callRowAfter = await ev(`document.querySelector('.awm-call')?.innerText?.replace(/\\s+/g, ' ') ?? ''`);
  check(/gemini-3\.5-flash/.test(callRowAfter), '通话模型行更新为原始型号 ID gemini-3.5-flash', callRowAfter);
  await shot('voice-call-model-mobile');

  // 2. voice.js 两段式断句判停 & 流式正文衔接逻辑验证
  const logic = await ev(`(() => {
    const V = window.AwenVoice;
    return {
      match: [{}, {voiceTurnId:'old'}, {voiceTurnId:'current'}].map(m => V.currentVoiceReply({state:'think',turnId:'current'},m)),
      brief: V.callBrief('已经上线。提交号 abc1234，12 项测试通过。路径 agent/src/voice.ts。语音已恢复。再说一句。'),
      expanded: V.callBrief('第一句。第二句。第三句。',true),
      nat580: V.decideEndpoint({ quietMs: 580, text: '帮我查一下', definite: false, pace: 'natural' }),
      nat1150: V.decideEndpoint({ quietMs: 1150, text: '帮我查一下今天的待办。', definite: false, pace: 'natural' }),
      nat1650: V.decideEndpoint({ quietMs: 1650, text: '帮我查一下今天的待办。', definite: false, pace: 'natural' }),
      natDef1350: V.decideEndpoint({ quietMs: 1350, text: '帮我查一下今天的待办。', definite: true, pace: 'natural' }),
      natUnfin1800: V.decideEndpoint({ quietMs: 1800, text: '帮我查一下然后', definite: true, pace: 'natural' }),
      natUnfin2750: V.decideEndpoint({ quietMs: 2750, text: '帮我查一下然后', definite: true, pace: 'natural' }),
      natUnfinPeriod: V.decideEndpoint({ quietMs: 2000, text: '那平台就后台跑的活，那总得有一个。', definite: true, pace: 'natural' }),
      fastDef820: V.decideEndpoint({ quietMs: 820, text: '好的。', definite: true, pace: 'fast' }),
      ptt5000: V.decideEndpoint({ quietMs: 5000, text: '说完啦。', definite: true, pace: 'ptt' }),
      recSame: V.reconcileFinalReply('今天有三个待办。', '今天有三个待办。'),
      recSkipFix: V.reconcileFinalReply('好的我帮你查一下。', '查好了，今天有三个待办，第一个是部署。'),
      recTail: V.reconcileFinalReply('查好了，', '查好了，今天有三个待办。'),
    };
  })()`);
  check(String(logic.match) === 'false,false,true', '屏蔽后台消息和过期轮次，仅播本轮', logic.match);
  check(logic.brief === '已经上线。语音已恢复。', '只读两句，不读提交、测试数与路径', logic.brief);
  check(logic.expanded === '第一句。第二句。第三句。', '追问可以展开', logic.expanded);
  check(logic.nat580.done === false, '自然停顿 580ms 不误判说完', logic.nat580);
  check(logic.nat1150.done === false, '自然停顿 1150ms 换气停顿不误切', logic.nat1150);
  check(logic.nat1650.done === true, '自然停顿 1650ms 正常断句', logic.nat1650);
  check(logic.natDef1350.done === true, '火山 definite=true 在 1350ms 协同判停', logic.natDef1350);
  check(logic.natUnfin1800.done === false && logic.natUnfin1800.unfinished === true, '句尾“然后”自动延长窗口（1800ms 不误切）', logic.natUnfin1800);
  check(logic.natUnfin2750.done === true, '延长窗口到期（2750ms）正常收口', logic.natUnfin2750);
  check(logic.natUnfinPeriod.done === false && logic.natUnfinPeriod.unfinished === true, 'ASR 自动补句号的“那总得有一个。”仍识别为未说完', logic.natUnfinPeriod);
  check(logic.fastDef820.done === true, '快答模式配合 definite=true 820ms 确认', logic.fastDef820);
  check(logic.ptt5000.done === false, '按住说模式绝不自动断句', logic.ptt5000);
  check(logic.recSame === '', '流式已完整念过时 sup_msg 不重复念', logic.recSame);
  check(logic.recSkipFix.includes('查好了'), '流式念过过渡语后不跳过 post_message 正文', logic.recSkipFix);
  check(logic.recTail === '今天有三个待办。', '只流式念了前半句时只补念后半段', logic.recTail);

  // 3. 通话界面手感切换（自然停顿 / 快答 / 按住说）+ 电脑端布局 + 非强制更新提示
  await go('#/sup');
  await ev(`window.AwenVoice.startCall()`);
  await sleep(600);
  const modesText = await ev(`[...document.querySelectorAll('#vc-call .vc-cm')].map(b => b.textContent).join('|')`);
  check(modesText === '自然停顿|快答|按住说', '通话界面展示三种停顿手感切换', modesText);
  await shot('voice-call-mobile-natural');
  await tap('[data-vc-cmode=ptt]');
  const pttVisible = await ev(`!document.querySelector('[data-vc-ptt]')?.hidden`);
  check(pttVisible === true, '切换到「按住说」直接显示对讲按钮（同级切换无整页推入）');
  await shot('voice-call-mobile-ptt');
  await tap('[data-vc-cmode=natural]');

  // 电脑端 1280 宽度检查
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await ev(`window.AwenVoice.endCall()`);
  await sleep(200);
  await ev(`window.AwenVoice.startCall()`);
  await sleep(500);
  const deskCall = await ev(`document.querySelector('#vc-call')?.classList.contains('desk') && document.querySelectorAll('#vc-call .vc-cm').length === 3`);
  check(deskCall === true, '电脑端右侧分栏通话界面正常显示三种手感');
  await shot('voice-call-desktop');
  await ev(`window.AwenVoice.endCall()`);

  // 非强制刷新提示验证
  const reloadUi = await ev(`(() => {
    if (typeof pageOutdated !== 'function') return 'missing';
    pageOutdated('test-build-next', 0);
    const bar = document.getElementById('reload-bar');
    return bar?.innerText?.replace(/\\s+/g, ' ') ?? '';
  })()`);
  check(/刷新/.test(reloadUi) && /稍后/.test(reloadUi), '部署更新走温和提示刷新条而非强制刷新', reloadUi);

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
