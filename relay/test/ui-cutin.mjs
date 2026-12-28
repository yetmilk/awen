// 真浏览器检查（本机 Chrome，无头，390 宽 + 1280 宽）：「立即发送」打断长命令时，排队气泡如实显示“正在打断当前命令”，送达后变“已送达”。
// 截图写到 out/cutin-*.png。用法（在 relay 目录）：node test/ui-cutin.mjs .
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
  const W = (await creply({ t: 'create_session', projectId: 'mac/game', text: '修一下订单系统的部署' })).data.session.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, 'run');
  ev(mac, W, { kind: 'status', state: 'running' });
  ev(mac, W, { kind: 'text', text: '改好了，跑一遍全部单元测试确认。' });
  ev(mac, W, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'python -m unittest' } });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/s/${W}'; location.reload(); 1`);
  await until(() => has('#msg'), '会话页', 15000);
  await sleep(800);

  csend({ t: 'send', sessionId: W, text: '快点修复部署，不要跑太多测试了' });
  await until(() => has('.queue-item [data-action="queue-now"]'), '排队条');
  await tap('.queue-item [data-action="queue-now"]');
  const inj = await waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject');
  check(inj.cut === true, '点「立即发送」：发给电脑端的带打断标记');
  check(/等待执行 AI 确认/.test(await txt('.queue-state')), '还没开始打断：等待执行 AI 确认');
  ev(mac, W, { kind: 'inject_cutting', id: inj.id, what: 'command' });
  await until(async () => /正在打断当前命令/.test(await txt('.queue-state')), '正在打断');
  check(!(await has('.queue-sending [data-action]')) && !/工人/.test(await js(`document.body.innerText`)), '显示“正在打断当前命令”，页面没有“工人”字样');
  check(!cmsgs.some((m) => m.t === 'events' && m.events.some((e) => e.kind === 'inject_cutting')), '打断状态不进时间线');
  await shot('../out/cutin-1-cutting.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  check(/正在打断当前命令/.test(await txt('.queue-state')), '电脑宽度也显示');
  await shot('../out/cutin-1-cutting-desk.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  ev(mac, W, { kind: 'tool_result', id: 't1', ok: false, output: '被「立即发送」打断，没有跑完' });
  ev(mac, W, { kind: 'inject', id: inj.id, ok: true });
  ev(mac, W, { kind: 'text', text: '收到，测试停了，直接修部署。' });
  await until(async () => !(await has('.queue-item')), '送达');
  check(/已送达/.test(await txt('#timeline .now-tag')), '送达后显示已送达');
  await sleep(400);
  await shot('../out/cutin-2-delivered.png');
  check(!errs.length, '页面没有报错', errs);
} catch (err) { bad++; console.log('✘', err.message, errs.length ? JSON.stringify(errs) : ''); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
