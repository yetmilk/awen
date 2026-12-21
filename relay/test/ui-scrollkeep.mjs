// 真浏览器检查（本机 Chrome，无头）：列表自动刷新不打断你看——电脑端事项看板滚到中间，事项换组 / “已停”组消失时看的那行位置不动。
// 截图写到 out/scrollkeep-*.png
// 用法（在仓库根目录）：node relay/test/ui-scrollkeep.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const CLOCK_MS = 8 * 60_000;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100',
  SECRETARY_REPORT_MS: '0',
  // 看板状态：把时钟往后拨 8 分钟（“已等 / 多久没动作”按真实场景显示）；网页里的时钟也拨一样多
  TASK_STATE_TEST_CLOCK_MS: String(CLOCK_MS), TASK_STATE_TICK_MS: '200', STALL_TICK_MS: '3600000',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent（新版：有 report）
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.t === 'git' && m.op === 'info') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const ev0 = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
/** 开事项（新流程：一个执行会话）；fn(会话 id) 让执行会话报个状态 */
const newTask = async (title, fn) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  const id = c.data?.task?.id ?? c.task?.id;
  const run = await waitFor((m) => m.t === 'run', `${title} 执行会话开始`);
  ev0(run.sessionId, { kind: 'status', state: 'running' });
  if (fn) await fn(run.sessionId);
  await sleep(150);
  sids.set(id, run.sessionId);
  return id;
};
const sids = new Map();
/** 执行会话问你一句、停下等你 */
const ask = (sid, text, options = ['A', 'B']) => { ev0(sid, { kind: 'report', status: 'needs_decision', text, options }); ev0(sid, { kind: 'status', state: 'idle' }); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });
// 网页里的“现在”也往后拨 8 分钟（和 relay 一致：看板上的“已等 / 多久没动作”按真实场景显示）
await cmd('Page.enable');
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const D = Date, off = ${CLOCK_MS}; class FD extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + off); } static now() { return D.now() + off; } } globalThis.Date = FD; })();` });

try {
  // 2 件已停（执行会话被停止）+ 14 件等你：看板展开后要滚动
  const stopped = (sid) => ev0(sid, { kind: 'status', state: 'stopped' });
  const stopA = await newTask('已停甲', stopped);
  await newTask('已停乙', stopped);
  for (let i = 1; i <= 14; i++) await newTask(`问题${String(i).padStart(2, '0')}`, async (sid) => { ask(sid, `第 ${i} 个问题选哪个？`, ['甲', '乙']); });
  await sleep(1200);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  await ev(`document.querySelector('.board-bar .board-title').click(); 1`);
  await sleep(300);
  // 滚到中间，记下视野里第一行
  const probe = () => ev(`JSON.stringify((() => { const b = document.querySelector('.board-body'); const r = b.getBoundingClientRect();
    const row = [...b.querySelectorAll('.brow')].find((x) => x.getBoundingClientRect().top - r.top >= 0);
    return { top: b.scrollTop, max: b.scrollHeight - b.clientHeight, t: row?.querySelector('.brow-t')?.innerText, y: row ? Math.round(row.getBoundingClientRect().top - r.top) : null,
      groups: [...b.querySelectorAll('.bgroup')].map((g) => [...g.classList].find((c) => c.startsWith('t-'))) }; })())`).then(JSON.parse);
  await ev(`(() => { const b = document.querySelector('.board-body'); b.scrollTop = Math.round((b.scrollHeight - b.clientHeight) / 2); return 1; })()`);
  await sleep(200);
  const before = await probe();
  check(before.max > 100 && before.top > 50 && before.groups[0] === 't-stopped', '电脑端看板展开、滚到中间，上面有“已停”组', JSON.stringify(before));
  // 状态变了：“已停甲”接着做、做完了，已停组少一件
  const sA = sids.get(stopA);
  ev0(sA, { kind: 'status', state: 'running' });
  ev0(sA, { kind: 'report', status: 'done', goalDone: true, text: '好了' });
  ev0(sA, { kind: 'status', state: 'idle' });
  await sleep(1500);
  const mid = await probe();
  check(mid.t === before.t && Math.abs(mid.y - before.y) <= 2 && mid.top > 0, '上面的组少了一件：看的那行位置不动（不跳回顶）', JSON.stringify({ before, mid }));
  // 整个“已停”组消失（另一件也改成等你）
  const stopB = (await ev(`S.tasks.find((t) => t.title === '已停乙')?.id`));
  const sB = sids.get(stopB);
  ev0(sB, { kind: 'status', state: 'running' });
  ask(sB, '要不要继续？', ['要', '不要']);
  await sleep(1500);
  const after = await probe();
  check(!after.groups.includes('t-stopped'), '“已停”组消失了', JSON.stringify(after.groups));
  check(after.t === before.t && Math.abs(after.y - before.y) <= 2 && after.top > 0, '分组消失：看的那行位置不动（不跳回顶）', JSON.stringify({ before, after }));
  await shot('out/scrollkeep-board-desktop.png');
  // 在最顶上时照常停在最顶
  await ev(`document.querySelector('.board-body').scrollTop = 0; 1`);
  ev0(sB, { kind: 'status', state: 'running' });
  ask(sB, '换个说法：要不要继续？', ['要', '不要']);
  await sleep(1200);
  check((await probe()).top === 0, '在最顶上时刷新后还在最顶');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
