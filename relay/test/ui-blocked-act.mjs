// 真浏览器检查（本机 Chrome，无头）：执行会话要你本人动手（手机锁屏要解锁）的卡片。
// 12-18 16:43 用户反馈：卡片标“工人 · 卡住了”、写“补上它缺的东西，回复它”，只有“不用管了”。
// 现在：标“执行 AI · 要你动手”，写“弄好了点“我已解锁”，它就接着做”，带“我已解锁”按钮，点了发给这个会话、有“已发送”提示。
// 截图：out/blocked-act.png（手机 390 宽）。用法（在仓库根目录）：node relay/test/ui-blocked-act.mjs relay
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'done_mark'] }));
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
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


try {
  await cmd('Runtime.enable');
  const errs = [];
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  // 会话在等你动手（带“我已解锁”）：直接塞进网页，画会话页那张卡（只看网页怎么画、点了发什么）
  await ev(`(() => {
    window.__sent = []; const orig = wsSend; wsSend = (m) => { window.__sent.push(m); return orig(m); };
    S.sessions.set('s272', { id: 's272', projectId: S.projects[0]?.id ?? 'mac/p1', title: '归尘 builda 端', status: 'idle', pending: { kind: 'blocked', text: '#272 要往手机上装测试包，手机锁屏了：解锁一下，解锁后点“我已解锁”', options: ['我已解锁'], since: Date.now() } });
    const box = document.createElement('div'); box.id = 'card-box'; box.style.padding = '12px';
    box.innerHTML = decisionCard(S.sessions.get('s272'), { chat: false, where: false });
    const t = document.getElementById('timeline'); t.append(box); t.scrollTop = t.scrollHeight; return 1; })()`);
  await sleep(400);
  const txt = await ev(`document.getElementById('card-box').innerText`);
  check(!/工人|卡住了|补上它缺的东西/.test(txt), '卡片上没有“工人”“卡住了”“补上它缺的东西”', txt);
  check(/执行 AI/.test(txt) && /要你动手/.test(txt) && /弄好了点“我已解锁”/.test(txt), '标“执行 AI · 要你动手”，写弄好了点“我已解锁”', txt);
  const btns = await ev(`[...document.querySelectorAll('#card-box button')].map((b) => b.textContent.trim())`);
  check(btns?.[0] === '我已解锁' && btns.includes('不用管了'), '按钮：我已解锁、不用管了', JSON.stringify(btns));
  await shot('out/blocked-act.png');
  await ev(`document.querySelector('#card-box [data-action="pending-opt"]').click(); 1`);
  await sleep(300);
  const sent = await ev(`window.__sent.filter((m) => m.t === 'send')`);
  check(sent?.length === 1 && sent[0].sessionId === 's272' && sent[0].text === '我已解锁', '点“我已解锁”：发给这个会话', JSON.stringify(sent));
  check(await ev(`[...document.querySelectorAll('.toast, #toast')].some((t) => /已发送：我已解锁/.test(t.textContent))`), '点了有“已发送”提示');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
