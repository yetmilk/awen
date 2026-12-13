// 真浏览器检查（本机 Chrome，无头，手机尺寸 + 触摸）：秘书的快速查询（只读，不开事项）：
// “正在查”卡片带转圈和【改成开事项】，结果到了以后它改成“查完了，结果在下面”、按钮收起；答案卡片带【转成事项接着办】；
// 查到一半要改东西的卡片标“要你处理”，点【开事项】开了事项、出事项卡片。手机竖屏和电脑宽屏各截一张：out/quick-*.png
// 用法（在仓库根目录）：node relay/test/ui-quickquery.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query'] }));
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

const sev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
async function quick(text, q) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const r = await call(sec.roundId, 'quick_query', { question: q, project: 'proj' });
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'run', '只读工人 run');
  return run.sessionId;
}
const cards = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-quick')].map((m) => ({ head: m.querySelector('.quick-head')?.textContent, cls: m.querySelector('.quick-head')?.className, spin: !!m.querySelector('.quick-head .spinner'), btns: [...m.querySelectorAll('.sup-opts button')].map((b) => b.textContent.trim()), act: !m.querySelector('.sup-flag.act')?.hidden, text: m.textContent })))`).then(JSON.parse);
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  const errs = [];
  await cmd('Runtime.enable');

  // 1. 查行数：先看“正在查”
  const A = await quick('看下 server.ts 有多少行', 'relay/src/server.ts 有多少行');
  sev(A, { kind: 'status', state: 'running' });
  await sleep(800);
  let c = await cards();
  check(c.length === 1 && c[0].spin && /正在只读查询/.test(c[0].head) && c[0].btns.join() === '改成开事项' && !c[0].act, '正在查：转圈 + 【改成开事项】，不算要你处理', JSON.stringify(c));
  await shot('out/quick-running.png');
  sev(A, { kind: 'text', text: 'relay/src/server.ts 现在一共 **7832 行**。' });
  sev(A, { kind: 'report', status: 'done', text: '7832 行' });
  sev(A, { kind: 'status', state: 'idle' });
  await sleep(1000);
  c = await cards();
  check(c.length === 2 && !c[0].spin && /查完了，结果在下面/.test(c[0].head) && c[0].btns.length === 0, '结果到了：之前的卡片改成查完了、按钮收起', JSON.stringify(c[0]));
  check(/查到了/.test(c[1].head) && /7832 行/.test(c[1].text) && /没有开事项/.test(c[1].text) && c[1].btns.join() === '转成事项接着办', '答案卡片：答案 + 【转成事项接着办】', JSON.stringify(c[1]));

  // 2. 查到一半要改东西
  const B = await quick('登录页为什么点了没反应', '登录页为什么点登录没反应');
  sev(B, { kind: 'status', state: 'running' });
  sev(B, { kind: 'text', text: '【需要开事项】要修好得改 login.js 第 88 行。\nsubmit 按钮没有绑定点击事件。' });
  sev(B, { kind: 'status', state: 'idle' });
  await sleep(1000);
  c = await cards();
  const nt = c[c.length - 1];
  check(/要改东西，停下了/.test(nt.head) && nt.btns.join() === '开事项,算了' && nt.act, '要改东西：问【开事项】【算了】，标要你处理', JSON.stringify(nt));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quick-phone.png');
  // 点【开事项】
  await ev(`(() => { const ms = [...document.querySelectorAll('#timeline .sup-quick')]; ms[ms.length - 1].querySelector('.sup-opts button').click(); return 1; })()`);
  await sleep(1500);
  const tcard = await ev(`(() => { const ms = [...document.querySelectorAll('#timeline .sup-msg')]; const m = ms[ms.length - 1]; return JSON.stringify({ text: m.textContent, card: !!m.querySelector('[data-tcard]') }); })()`).then(JSON.parse);
  check(/开了事项「接着办：登录页为什么点登录没反应」/.test(tcard.text) && tcard.card, '点了【开事项】：开了事项，带事项卡片', JSON.stringify(tcard));
  c = await cards();
  check(c[c.length - 1].btns.length === 2 && /✓|chosen/.test(await ev(`(() => { const ms = [...document.querySelectorAll('#timeline .sup-quick')]; return ms[ms.length - 1].querySelector('.sup-opts').innerHTML; })()`)), '按钮变成已选');

  // 电脑宽屏
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quick-desktop.png');
  const hscroll = await ev(`document.documentElement.scrollWidth > innerWidth + 1`);
  check(!hscroll, '宽屏没有横向滚动');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
