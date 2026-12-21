// 真浏览器检查（本机 Chrome，无头）：12-19 起“在等你”的事只在“待你处理”里（chatroute.ts，手机推送照发），页面上不弹横幅、
// 也不往 Awen 聊天里同步一条（聊天入口不因此亮红点）；“待你处理”标签上的件数跟着涨，点进去每件都在。截图写到 out/remind-banner*.png
// 用法（在仓库根目录）：node relay/test/ui-remind-banner.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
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

const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitEv = async (pred, what) => { for (let i = 0; i < 150; i++) { const e = supEvents().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

/** 开一个事项，返回它的执行会话 id */
const taskOf = {};
const newTask = async (title) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  const sid = c.data?.task?.sessionIds?.[0];
  await waitFor((m) => m.t === 'run' && m.sessionId === sid, `${title} 执行会话第一轮`);
  taskOf[sid] = c.data?.task?.id;
  return sid;
};
/** 执行会话停下来问你一句（needs_decision） */
const workerAsk = async (sid, q) => {
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'report', status: 'needs_decision', text: q } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'idle' } }));
  await sleep(200);
};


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
  const A = await newTask('下一个新敌人');
  const B = await newTask('看图功能');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/tasks'; location.reload(); 1`);
  await sleep(2000);
  const banner = () => ev(`(() => { const b = document.getElementById('remind-banner'); return b ? JSON.stringify({ text: b.textContent.replace(/\\s+/g, ' ').trim(), href: b.querySelector('a').getAttribute('href') }) : null; })()`);
  const dot = () => ev(`!![...document.querySelectorAll('.sup-dot')].find((d) => !d.hidden && d.getBoundingClientRect().width > 0)`);

  // 已经没有“工人”了：提醒挂的是执行会话所属事项的卡片（id 换回会话 id 方便下面比对）
  const remindIn = async () => JSON.stringify(JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#timeline [data-tcard]')].map((c) => ({ id: c.dataset.tcard, href: c.getAttribute('href') })))`))
    .map((c) => ({ id: Object.keys(taskOf).find((k) => taskOf[k] === c.id) ?? c.id, href: c.href })));

  const needsN = () => ev(`typeof needsCount === 'function' ? needsCount() : -1`);
  // 1. 停在事项列表：A 问了一句 → 不弹横幅，Awen 聊天入口不亮红点（聊天里没多一条），待你处理多一件
  check(!(await dot()), '一开始没有红点');
  await workerAsk(A, '新敌人用**近战**还是**远程**？我建议远程。');
  await sleep(600);
  check((await banner()) === null, '事项列表上不弹横幅', await banner());
  check(!(await dot()), 'Awen 聊天入口不因为它亮红点（聊天里没同步发）');
  check((await needsN()) === 1, '待你处理里多了一件', String(await needsN()));
  await shot('out/remind-banner.png');
  // 2. 在事项 A（它的执行会话页）时 B 问了：也不弹
  await ev(`location.hash = '#/s/${A}'; 1`);
  await sleep(1200);
  await workerAsk(B, '图片要不要支持放大？');
  await sleep(600);
  check((await banner()) === null, '在事项 A 页面时 B 的问题：不弹横幅');
  await shot('out/remind-banner-task.png');
  // 3. 进 Awen 聊天：聊天里没有 A、B 的提醒，顶上“待你处理”标签写着 2
  await ev(`location.hash = '#/'; 1`);
  await sleep(1500);
  const cs = JSON.parse(await remindIn());
  check(!cs.some((c) => c.id === A || c.id === B), 'Awen 聊天里没有 A、B 的提醒', JSON.stringify(cs));
  check((await ev(`document.querySelector('.ask-seg [data-asktab="needs"] .ask-n')?.textContent`)) === '2', '聊天顶上“待你处理”标签写着 2 件');
  // 4. 开着 Awen 聊天时新的问题：也不进聊天，待你处理里有
  const C = await newTask('第三件');
  await workerAsk(C, '要不要加音效？');
  await sleep(600);
  check((await banner()) === null, '开着 Awen 聊天时不弹横幅');
  check(!JSON.parse(await remindIn()).some((c) => c.id === C), 'C 的提醒不进 Awen 聊天');
  await ev(`location.hash = '#/needs'; 1`);
  await sleep(1200);
  check(await ev(`[${JSON.stringify(A)}, ${JSON.stringify(B)}, ${JSON.stringify(C)}].every((id) => !!document.querySelector('[data-dcard="' + id + '"]'))`), '待你处理里 A、B、C 三件都在');
  await shot('out/remind-banner-needs.png');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
