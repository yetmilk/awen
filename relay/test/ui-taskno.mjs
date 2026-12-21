// 真浏览器检查（本机 Chrome，无头，手机尺寸）：事项编号。
// 开事项发递增编号；秘书的工具能按编号找事项（list_tasks query、read_task / relay_to_task 的 taskId、post_message 的 tasks 卡片写编号），秘书输入里带“（编号 N）”；
// 网页事项列表、事项页标题、秘书聊天里的事项卡片标题前都有“#N”。截图写到 out/taskno-*.png
// 用法（在仓库根目录）：node relay/test/ui-taskno.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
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

try {
  // 秘书开两个事项
  csend({ t: 'sup_send', text: '开两个事项' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const a = await call(sec.roundId, 'create_task', { title: '短信登录', text: '做短信登录' });
  const b = await call(sec.roundId, 'create_task', { title: '排行榜改版', text: '改排行榜' });
  const A = a.data.taskId, B = b.data.taskId;
  // 按编号找
  const lt = await call(sec.roundId, 'list_tasks', { query: '#2' });
  check(lt.ok && lt.data.total === 1 && /\[task:[^\]]+\]（编号 2） 排行榜改版/.test(lt.data.tasks[0]), 'list_tasks 按编号找到 2 号，行里带编号', JSON.stringify(lt));
  const rt = await call(sec.roundId, 'read_task', { taskId: '1号' });
  check(rt.ok && rt.data.id === A && rt.data.no === 1, 'read_task 的 taskId 写“1号”读到 1 号事项', JSON.stringify(rt).slice(0, 300));
  const bad1 = await call(sec.roundId, 'read_task', { taskId: '#9' });
  check(!bad1.ok, '没有的编号报错');
  const pm = await call(sec.roundId, 'post_message', { title: '开了两个事项', tasks: ['#1', '2'] });
  check(pm.ok, 'post_message 的 tasks 写编号也认', JSON.stringify(pm));
  done(sec.roundId);
  await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '1 号负责 AI 第一轮').then((r) => done(r.roundId));
  await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B, '2 号负责 AI 第一轮').then((r) => done(r.roundId));
  // 负责 AI 的输入里写着自己的编号
  csend({ t: 'lead_send', taskId: B, text: '进展如何' });
  const lr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B, '2 号负责 AI 用户轮');
  check(/编号：2（用户说“2 号”/.test(lr.prompt ?? ''), '负责 AI 输入里有自己的编号', (lr.prompt ?? '').slice(0, 300));
  done(lr.roundId);
  // 秘书下一轮的输入里事项带编号
  csend({ t: 'sup_send', text: '2号怎么样了' });
  const sec2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第二轮');
  check(/（编号 2） /.test(sec2.prompt ?? '') && /“编号 N”是事项编号/.test(sec2.prompt ?? ''), 'Awen 输入里事项带编号、写了编号的用法');
  const rl = await call(sec2.roundId, 'relay_to_task', { taskId: '#2', text: '用户问进展' });
  check(rl.ok, 'relay_to_task 的 taskId 写编号也能转', JSON.stringify(rl).slice(0, 300));
  await call(sec2.roundId, 'post_message', { title: '排行榜改版在办', tasks: [B] });
  done(sec2.roundId);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  const cards = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#timeline [data-tcard]')].map((c) => ({ id: c.dataset.tcard, no: c.querySelector('.tno')?.textContent, text: c.textContent })))`));
  check(cards.some((c) => c.id === A && c.no === '#1') && cards.some((c) => c.id === B && c.no === '#2'), 'Awen 聊天里的事项卡片标题前有编号', JSON.stringify(cards));
  await shot('out/taskno-secretary.png');
  await ev(`location.hash = '#/tasks'; 1`);
  await sleep(1200);
  const rows = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.tno')].filter((x) => x.getBoundingClientRect().width > 0).map((x) => x.parentElement.textContent.trim()))`));
  check(rows.some((r) => /^#1\s*短信登录/.test(r)) && rows.some((r) => /^#2\s*排行榜改版/.test(r)), '事项列表标题前有编号', JSON.stringify(rows));
  await shot('out/taskno-list.png');
  await ev(`location.hash = '#/t/${B}'; 1`);
  await sleep(1500);
  const h = await ev(`document.querySelector('.task-title')?.textContent ?? document.querySelector('.bar .title')?.textContent`);
  check(/^#2\s*排行榜改版/.test(h ?? ''), '事项页标题前有编号', h);
  await shot('out/taskno-task.png');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
