// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：工人在跑时发的消息默认排队，排队消息“立即发送”（插话）/ 编辑 / 撤回，
// 插话中不能撤回编辑、送达后时间线标“插话”、送不进去写明原因；输入框空时是停止键。
// 截图写到 out/queue-now-*.png。用法（在 relay 目录）：node test/ui-queue-now.mjs .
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
const dport = 9300 + Math.floor(Math.random() * 500);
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
  const W = (await creply({ t: 'create_session', projectId: 'mac/game', text: '排查排队消息为什么没处理' })).data.session.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, 'run');
  ev(mac, W, { kind: 'status', state: 'running' });
  ev(mac, W, { kind: 'text', text: '我先看 relay 日志，再跑一下排队相关的测试。' });
  ev(mac, W, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'npm test -- relay/test/e2e-queue.mjs' } });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/s/${W}'; location.reload(); 1`);
  await until(() => has('#msg'), '会话页', 15000);
  await sleep(800);

  // 1. 运行中、输入框空：圆按钮是停止；有字：发送 = 排队
  const stopBtn = await until(async () => (await js(`document.querySelector('#send-btn')?.dataset.action`)) === 'stop', '停止键', 8000).catch(() => false);
  check(stopBtn, '运行中输入框空时是停止键', await js(`JSON.stringify({ a: document.querySelector('#send-btn')?.dataset.action, v: document.querySelector('#msg')?.value, ob: !!document.querySelector('.ob-mask') })`));
  await type('#msg', '别排查了，直接做方案 B');
  check(await js(`document.querySelector('#send-btn').dataset.action`) === 'send', '有字时是发送键');
  await tap('#send-btn');
  await until(() => queued(W).length === 1, '排队');
  check(!agentMsgs.some((m) => m.t === 'run' && m.sessionId === W), '运行中发送默认排队（没发给电脑）');
  await until(() => has('.queue-item [data-action="queue-now"]'), '排队条出现');
  check((await has('.queue-item [data-action="queue-edit"]')) && (await has('.queue-item [data-action="queue-cancel"]')), '排队消息有 立即发送 / 编辑 / 撤回');
  await shot('../out/queue-now-1-queued.png');

  // 2. 编辑：原地改字，保存后仍在排队
  await tap('.queue-item [data-action="queue-edit"]');
  check(await has('.queue-edit-ta'), '点编辑出现编辑框');
  check(await js(`document.activeElement?.classList.contains('queue-edit-ta')`), '编辑框自动聚焦');
  await cmd('Input.insertText', { text: '，改 runNextQueued' });
  await shot('../out/queue-now-2-edit.png');
  await tap('[data-action="queue-edit-save"]');
  await until(() => queued(W)[0]?.text === '别排查了，直接做方案 B，改 runNextQueued', '编辑保存到服务器');
  check(!(await has('.queue-edit-ta')) && /改 runNextQueued/.test(await txt('.queue-item .queue-text')), '保存后回到排队条，显示新文字');

  // 3. 立即发送：发 inject，排队条变“插话中”，不能撤回 / 编辑
  await tap('.queue-item [data-action="queue-now"]');
  const inj = await waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject');
  check(inj.text === '别排查了，直接做方案 B，改 runNextQueued', '点立即发送：电脑端收到插话', JSON.stringify(inj));
  await until(() => has('.queue-sending'), '插话中');
  check(/插话中/.test(await txt('.queue-sending')) && !(await has('.queue-sending [data-action]')), '插话中：显示状态，没有撤回 / 编辑按钮');
  await shot('../out/queue-now-3-sending.png');
  ev(mac, W, { kind: 'tool_result', id: 't1', ok: true, output: '12 passed' });
  ev(mac, W, { kind: 'inject', id: inj.id, ok: true });
  ev(mac, W, { kind: 'text', text: '收到，停下排查，直接改 runNextQueued。' });
  await until(async () => !(await has('.queue-item')), '送达后排队条消失');
  check(await js(`[...document.querySelectorAll('.msg.user')].some((m) => /直接做方案 B/.test(m.textContent) && m.querySelector('.now-tag'))`), '时间线里这条标“插话”');
  await shot('../out/queue-now-4-delivered.png');

  // 4. 立即发送失败：放回排队，写明原因
  await type('#msg', '顺便更新文档');
  await tap('#send-btn');
  await until(() => has('.queue-item [data-action="queue-now"]'), '第二条排队');
  await tap('.queue-item [data-action="queue-now"]');
  const inj2 = await waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject 2');
  ev(mac, W, { kind: 'inject', id: inj2.id, ok: false, reason: '换了模型，要等这一轮做完再发' });
  await until(() => has('.queue-fail'), '失败原因');
  check(/没能立即发送：换了模型/.test(await txt('.queue-fail')) && (await has('.queue-item [data-action="queue-now"]')), '失败：写明原因，可以再点立即发送');
  check(await js(`[...document.querySelectorAll('#timeline .note')].some((m) => /立即发送没送进去/.test(m.textContent))`), '时间线有一行提示');
  await shot('../out/queue-now-5-failed.png');

  // 5. 撤回
  await tap('.queue-item [data-action="queue-cancel"]');
  await until(() => !queued(W).length, '撤回');
  check(!(await has('.queue-item')), '撤回后排队条消失');

  // 6. 停止键 = 强行打断
  await js(`document.querySelector('#msg').value = ''; document.querySelector('#msg').dispatchEvent(new Event('input')); 1`);
  await sleep(200);
  await tap('#send-btn');
  await waitFor((m) => m.t === 'stop' && m.sessionId === W, 'stop');
  check(true, '输入框空时点停止：电脑端收到停止');

  // 7. 改一次窗口大小，没有报错
  await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 700, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check(!errs.length, '页面没有报错', JSON.stringify(errs));
} catch (err) { bad++; console.log('✘', err.message, errs.length ? JSON.stringify(errs) : ''); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
