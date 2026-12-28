// 真浏览器检查（本机 Chrome，无头）：快速查询的结果交给 Awen（relay/src/quickback.ts，用户 12-20）。
// 电脑端带 quick_back：在查时一行状态不带查询原文；查完状态行变“查过了”，原始结果不出现在聊天里，交给 Awen；她说的话是一条普通消息。
// 手机竖屏和电脑宽屏各截一张：out/quickback-*.png
// 用法（在仓库根目录）：node relay/test/ui-quickback.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query', 'quick_back'] }));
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
async function quick(text, q, say = '') {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const r = await call(sec.roundId, 'quick_query', { question: q, project: 'proj' });
  agent.send(JSON.stringify({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' }));
  const run = await waitFor((m) => m.t === 'run', '只读工人 run');
  return run.sessionId;
}
const lines = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-msg')].map((m) => ({ line: m.querySelector('.qline > summary')?.textContent?.trim(), cls: m.querySelector('.qline')?.className ?? '', who: getComputedStyle(m.querySelector('.sup-who')).display !== 'none', spin: !!m.querySelector('.qline .spinner'), btns: [...m.querySelectorAll('.sup-opts button')].map((b) => b.textContent.trim()), stop: !!m.querySelector('.qline-stop'), body: m.querySelector('.sup-body')?.textContent ?? '', steps: [...m.querySelectorAll('.qline-steps li')].map((x) => x.textContent), act: !m.querySelector('.sup-flag.act')?.hidden })))`).then(JSON.parse);
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  const A = await quick('server.ts 现在多大，比上周涨了多少', '统计 relay/src/server.ts 现在的行数，并用 git log 找一周前的行数做对比', '我去数一下。');
  sev(A, { kind: 'status', state: 'running' });
  sev(A, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'wc -l relay/src/server.ts' } });
  await sleep(900);
  let L = await lines();
  check(L.some((x) => /在「家里Mac」上查资料 · \d:\d\d/.test(x.line ?? '')) && !L.some((x) => /git log 找一周前/.test(x.line ?? '')), '在查：一行状态，不带查询原文', JSON.stringify(L));
  // 查完：原始结果很长，只交给 Awen
  const RAW = 'RAW-MARKER 7032 relay/src/server.ts\n' + '原始输出 '.repeat(400);
  sev(A, { kind: 'text', text: RAW });
  sev(A, { kind: 'status', state: 'idle' });
  const wake = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '查完叫醒 Awen');
  check(wake.prompt.includes('RAW-MARKER') && /快速查询的结果/.test(wake.prompt), '完整结果交给了 Awen');
  await sleep(600);
  L = await lines();
  const over = L.find((x) => x.line);
  check(/^查过了 · \d+ 秒/.test(over?.line ?? '') && !over.spin && !over.stop, '状态行变成“查过了 · 用时”（她还没说话也变）', JSON.stringify(over));
  const text0 = await ev(`document.querySelector('#timeline').textContent`);
  check(!/RAW-MARKER|原始输出/.test(text0), '聊天里看不到原始结果', text0.slice(-300));
  await call(wake.roundId, 'post_message', { title: 'server.ts 现在 7032 行', detail: '比一周前多了 **412** 行，主要是待你处理和查询结果交给我这两块的接线。要不要我开个事项拆一拆？' });
  done(wake.roundId);
  await sleep(1000);
  L = await lines();
  const last = L[L.length - 1];
  check(/412/.test(last.body) && last.who && !last.line, '用户看到的是 Awen 消化后的一条普通消息', JSON.stringify(last));
  const text1 = await ev(`document.querySelector('#timeline').textContent`);
  check(!/RAW-MARKER|原始输出/.test(text1), '她说完以后也没有原始结果');
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quickback-phone.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(600);
  await shot('out/quickback-desktop.png');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
