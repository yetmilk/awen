// 真浏览器检查（本机 Chrome，无头）：事项的执行会话在等你决定时，12-19 起只在“待你处理”里（不往 Awen 聊天里同步发）：卡片上挂着所属事项（不再是工人卡片）、点了进事项页并定位到在等你的问题；铃铛入口都去掉了；手机和电脑两种宽度。截图写到 out/remind-*.png
// 用法（在仓库根目录）：node relay/test/ui-cards.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
try {
  // 数据：一个事项，执行会话说了很多话之后停下来问你一句
  const c = await creply({ t: 'task_create', title: '下一个新敌人', text: '做新敌人', projectId: 'mac/p1', machineId: 'mac' });
  const W = (await waitFor((m) => m.t === 'run', '执行会话第一轮')).sessionId;
  const aev = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: W, event }));
  aev({ kind: 'status', state: 'running' });
  for (let i = 1; i <= 2; i++) aev({ kind: 'text', text: Array.from({ length: 14 }, (_, j) => `- 进展 ${i}.${j}：在做这一步，这里是一段比较长的说明文字，用来把聊天撑长。`).join('\n') });
  aev({ kind: 'report', status: 'needs_decision', text: '新敌人用近战还是远程？我建议远程。', options: ['近战', '远程'] });
  aev({ kind: 'status', state: 'idle' });
  csend({ t: 'sup_presence', present: true });
  for (let i = 0; i < 100 && !cmsgs.some((m) => m.t === 'session' && m.session.id === W && m.session.pending?.kind === 'decision'); i++) await sleep(50);
  await sleep(500);
  check(!cmsgs.some((m) => m.t === 'events' && m.events.some((e) => e.kind === 'sup_msg' && e.cards?.includes(W))), '在等你的提醒不往 Awen 聊天里同步发');
  await sleep(300);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(2000);
    // 已经没有“工人”了：待你处理里按所属事项分组，标题链接到事项
    const T = c.data?.task?.id ?? c.task?.id;
    await ev(`location.hash = '#/needs'; 1`);
    await sleep(1200);
    const has = await ev(`!!document.querySelector('[data-dcard="${W}"]') && !document.querySelector('.needs-page [data-wcard]')`);
    check(has, `${name}：待你处理里有这件，没有工人卡片`);
    await shot(`out/remind-${name}-chat.png`);
    // 12-19 方案 B：左栏 Awen 下面加回了“待你处理”入口（.ask-side），顶上的铃铛条仍然没有
    check(await ev(`!document.querySelector('#sup-wait') && !document.querySelector('.side-link[href="#/needs"]:not(.ask-side)')`), `${name}：顶上的铃铛条、旧的侧栏“需要你”都去掉了`);
    const link = `document.querySelector('.needs-page h2 a[href^="#/t/${T}"]')`;
    const href = await ev(`${link}?.getAttribute('href')`);
    check(String(href).startsWith(`#/t/${T}`), `${name}：链接到事项`, href);
    await ev(`${link}.click(); 1`);
    await sleep(1500);
    // 等事项页（电脑上并排时在分栏 iframe 里）加载好
    for (let i = 0; i < 40 && !(await ev(`!!__doc().querySelector('#pending-box [data-dcard]')`)); i++) await sleep(200);
    await sleep(500);
    // 2026-12-22 方案 A：电脑上点事项也在主区整页打开（并排对照才开分栏）
    if (!mobile) check(await ev(`location.hash === '#/t/${T}' && !document.body.classList.contains('has-panel')`), `${name}：事项在主区整页打开，不自动开右侧分栏`, await ev('location.hash'));
    const res = await ev(`(() => { const c = __doc().querySelector('#pending-box [data-dcard]'); if (!c) return '{}'; const b = c.getBoundingClientRect(); return JSON.stringify({ hash: __win().location.hash, inView: b.top < __win().innerHeight && b.bottom > 0, text: c.innerText }); })()`);
    const o = JSON.parse(res);
    // 在等你的问题固定在会话最底部
    check(o.inView && /近战还是远程/.test(o.text ?? ''), `${name}：点了卡片进事项页、问题在屏幕里`, res);
    check(o.hash === `#/t/${T}`, `${name}：地址是 #/t/<事项 id>`, o.hash);
    await shot(`out/remind-${name}-task.png`);
    await ev(`location.hash = '#/tasks'; 1`);
    await sleep(600);
    check(await ev(`!!document.querySelector('.task-home') && !document.querySelector('.needs-banner')`), `${name}：事项列表上没有“N 件事需要你”横条`);
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
