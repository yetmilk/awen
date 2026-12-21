// 真浏览器 + 端到端：事项执行 AI 停下没说清楚（unreported）归 Awen 判断，不进“待你处理”、首页“等你”和角标；
// 不属于事项的普通会话照常显示（relay/public/needsfilter.js，规则和 relay/src/unclear.ts 一致）。
// 截图：out/needs-unreported-*.png。用法（在仓库根目录）：node relay/test/ui-needs-unreported.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-needs-unreported-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r)); console.log('· agent 连上');
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'manager', 'ruledoc', 'work_progress'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const lastAsks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks;

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r)); console.log('· 浏览器连上');
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };

let wq = 0;
const wreq = async (m) => { const reqId = `w${++wq}`; wsend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = wmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const evtOf = (sid) => (event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

try {
  // 事项：执行 AI 一轮停下没说清楚（不回 Awen 的判断，让它一直停在“没说清楚”）
  const ct = await wreq({ t: 'task_create', title: '跑 subagent 查日志', text: '用 subagent 查一下日志', projectId: 'mac/p1', machineId: 'mac' });
  const T = ct.data.task.id;
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const SID = run.sessionId;
  const e1 = evtOf(SID);
  e1({ kind: 'status', state: 'running' }); e1({ kind: 'text', text: 'subagent 还在跑，我先停一下' }); e1({ kind: 'status', state: 'idle' });
  // 不属于事项的普通会话：同样停下没说清楚
  const cs = await wreq({ t: 'create_session', projectId: 'mac/p1', text: '整理一下日志' });
  const W = cs.data.session.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '普通会话开始');
  const e2 = evtOf(W);
  e2({ kind: 'status', state: 'running' }); e2({ kind: 'text', text: '整理好了' }); e2({ kind: 'status', state: 'idle' });
  await sleep(600);
  const ses = (id) => [...wmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
  check(ses(SID)?.pending?.kind === 'unreported' && ses(W)?.pending?.kind === 'unreported', '两个会话都停在“没说清楚”', JSON.stringify([ses(SID)?.pending, ses(W)?.pending]));

  // 手机
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  await until(`!!window.AwenNeedsFilter && S.tasks.some((t) => t.id === ${JSON.stringify(T)})`, '网页加载了 needsfilter.js 和事项');
  const st = await ev(`JSON.stringify({ keys: needsItems().map((i) => i.key), n: needsCount(), pend: pendingSessions().map((s) => s.id), title: document.title })`);
  console.log('· 网页', st);
  const v = JSON.parse(st);
  check(!v.keys.includes('s:' + SID) && !v.pend.includes(SID), '事项的“没说清楚”不进待你处理 / 等你', st);
  check(v.keys.includes('s:' + W) && v.pend.includes(W), '普通会话的“没说清楚”照常显示', st);
  check(v.n === 1, '件数（角标同一个数）只算普通会话那 1 件', st);
  check(/^\(1\) Awen$/.test(v.title), '网页标题 / 角标是 1', v.title);
  await until(`document.querySelector('.ask-seg [data-asktab="needs"] .ask-n')?.textContent === '1'`, '手机顶上“待你处理 1”');
  await ev(`document.querySelector('.ask-seg [data-asktab="needs"]').click(); 1`);
  await sleep(1200);
  const txt = await ev(`document.querySelector('main, .page, #app')?.textContent ?? ''`);
  check(/整理一下日志/.test(txt) && !/跑 subagent 查日志/.test(txt.replace(/事项[^]*$/, '')), '待你处理页只有普通会话那张', txt.slice(0, 300));
  await shot('out/needs-unreported-phone.png');

  // 事项看板：等 Awen（不是等你）
  const board = [...wmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === T)?.board;
  check(board?.on === 'awen' || board?.kind === 'working', '事项看板写“等 Awen”/ Awen 在看，不算等你', JSON.stringify(board));

  // 电脑
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`document.querySelector('.side-link.ask-side .ask-count')?.textContent === '1'`, '电脑左栏“待你处理”是 1');
  await shot('out/needs-unreported-desk.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
