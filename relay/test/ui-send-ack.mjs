// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：事项空闲时发消息也先显示“发送中…”，服务器回执到了才拿掉；
// 连接假死（发出去没回音）超过 12 秒：气泡改成“没发出去”、文字放回输入框、自动重连，点重发能送到。
// 截图写到 out/send-ack-*.png。用法（在 relay 目录）：node test/ui-send-ack.mjs .
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（支持插话）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'inject_now'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: false }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(JSON.stringify(m.params.args.map((a) => a.value ?? a.description))); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const queued = (id) => sessNow(id)?.queued ?? [];
const until = async (cond, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await cond(); if (v) return v; await sleep(50); } throw new Error('等不到 ' + what); };
/** 真的用触摸点：先滚到能看见，按元素中心 touchStart / touchEnd */
const tap = async (sel) => {
  const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!p) throw new Error('找不到 ' + sel);
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p[0], y: p[1] }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(300);
};
const type = async (sel, text) => { await tap(sel); await cmd('Input.insertText', { text }); await sleep(200); };
const has = (sel) => js(`!!document.querySelector(${JSON.stringify(sel)})`);
const txt = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);

try {
  await cmd('Runtime.enable');
  const W = (await creply({ t: 'create_session', projectId: 'mac/game', text: '看一下首页加载慢的原因' })).data.session.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, 'run');
  ev(mac, W, { kind: 'status', state: 'running' });
  ev(mac, W, { kind: 'text', text: '首页慢在图片没压缩。' });
  ev(mac, W, { kind: 'status', state: 'idle' });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/s/${W}'; location.reload(); 1`);
  await until(() => has('#msg'), '会话页', 15000);
  await until(() => js(`S.sessions.get(${JSON.stringify(W)})?.state !== 'running'`), '空闲');
  await sleep(500);

  // 1. 空闲时发送：点下去马上有“发送中”气泡，回执后气泡拿掉，消息在对话里只出现一次
  await type('#msg', '那就先把图片压缩了');
  check(await js(`(() => { document.querySelector('#send-btn').click(); const q = document.querySelector('#timeline #queue'); return !!q && /那就先把图片压缩了/.test(q.textContent) && /发送中/.test(q.textContent) && !document.querySelector('#msg').value; })()`), '空闲时点发送马上显示“发送中”气泡，输入框清空');
  await shot('../out/send-ack-1-sending.png');
  const run = await waitFor((m) => m.t === 'run' && m.sessionId === W, '电脑端收到');
  check(run.text === '那就先把图片压缩了', '电脑端收到这条', run.text);
  await until(async () => !(await has('#queue')), '回执后气泡拿掉');
  check(await js(`[...document.querySelectorAll('#timeline .msg.user')].filter((m) => m.textContent.includes('那就先把图片压缩了')).length === 1`), '消息在对话里只出现一次');
  ev(mac, W, { kind: 'status', state: 'running' });
  ev(mac, W, { kind: 'text', text: '好，压缩好了。' });
  ev(mac, W, { kind: 'status', state: 'idle' });
  await until(() => js(`S.sessions.get(${JSON.stringify(W)})?.state !== 'running'`), '再次空闲');

  // 2. 连接假死：发出去的消息被吞掉，没有回执
  await js(`(() => { const ws = S.ws; ws.send = () => {}; window.__deadWs = ws; return 1; })()`);
  await type('#msg', '再顺便加个懒加载');
  await tap('#send-btn');
  check(/发送中/.test(await txt('#queue')), '假死时也先显示“发送中”');
  await until(() => has('.queue-failed'), '超时变成没发出去', 16000);
  check(/没发出去/.test(await txt('.queue-failed .queue-state')) && (await has('.queue-failed [data-action="queue-resend"]')), '超时后气泡写“没发出去”，有重发');
  check((await js(`document.querySelector('#msg').value`)) === '再顺便加个懒加载', '文字放回输入框');
  check(/没发出去/.test(await txt('#toasts')), '弹提示');
  await shot('../out/send-ack-2-failed.png');
  await until(() => js(`!!S.ws && S.ws !== window.__deadWs && S.ws.readyState === 1`), '自动重连', 10000);
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '被吞的消息确实没到电脑端');

  // 3. 点重发：送到，气泡和放回的文字都清掉
  await tap('.queue-failed [data-action="queue-resend"]');
  const run2 = await waitFor((m) => m.t === 'run' && m.sessionId === W, '重发后电脑端收到');
  check(run2.text === '再顺便加个懒加载', '重发送到电脑端', run2.text);
  await until(async () => !(await has('#queue')), '重发回执后气泡拿掉');
  check((await js(`document.querySelector('#msg').value`)) === '', '输入框里放回的那段清掉');
  check(await js(`[...document.querySelectorAll('#timeline .msg.user')].filter((m) => m.textContent.includes('再顺便加个懒加载')).length === 1`), '重发的消息只出现一次');
  await shot('../out/send-ack-3-resent.png');

  // 4. 服务器没收下（事项不存在）：回执带原因，网页马上提示，不用等 12 秒
  const r = await creply({ t: 'send', sessionId: 'nope', text: '收尾' });
  check(r.ok === false && /没找到/.test(r.error), '服务器没收下时回执写明原因', JSON.stringify(r));
  const r2 = await creply({ t: 'send', sessionId: W, text: '收尾' });
  check(r2.ok === true, '正常收下回 ok');
  check(!errs.length, '页面没有报错', JSON.stringify(errs));
} catch (err) { bad++; console.log('✘', err.message, errs.length ? JSON.stringify(errs) : ''); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
