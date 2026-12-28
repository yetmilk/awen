// 真浏览器检查（本机 Chrome，无头，手机尺寸 + 触摸）：秘书的快速查询（只读，不开事项）：
// “正在查”是一行状态，接在 Awen 这一轮的话下面（她没说话就自己带上在查什么），点开看过程；查完变“查过了 · 用时”，结果是 Awen 的普通消息；
// 查到一半只读办不了：自动转成事项接着查，卡片带已查到的和事项卡片，不出按钮、不算要你处理。手机竖屏和电脑宽屏各截一张：out/quick-*.png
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

  // 1. Awen 说了一句再查：状态行接在她的话下面（不单独出“Awen 时间”），不带固定的“我先只读查一下”
  const A = await quick('把 Awen 的产品理念按时间整理一下，有些文档过时了', '只读，不改代码，用中文回答。按时间整理 Awen 产品理念的各个来源，找出过时的说法。\n1. 列出 README.md、docs/、secretary.ts 里的说法，用 git log 查日期', '好，我去仓库里把讲理念的地方都翻一遍，按改动时间排一排。');
  sev(A, { kind: 'status', state: 'running' });
  sev(A, { kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/Users/x/errand/README.md' } });
  sev(A, { kind: 'tool', id: 't2', name: 'Bash', input: { command: 'git log -1 --format=%h %ad --date=short -- README.md' } });
  sev(A, { kind: 'tool', id: 't3', name: 'Grep', input: { pattern: 'AWEN_IDENTITY' } });
  await sleep(900);
  let L = await lines();
  const run = L.find((x) => x.line);
  check(run && /在「家里Mac」上查资料 · \d:\d\d/.test(run.line) && run.spin && run.btns.length === 0 && !run.body && !run.act, '正在查：她没说话就去查了，一行状态，转圈计时，没有固定句子和按钮行', JSON.stringify(L));
  check(!L.some((x) => /只读查一下|不开事项|上查：/.test(x.body)), '聊天里没有“我先只读查一下，不开事项”“在「X」上查：”', JSON.stringify(L));
  await ev(`document.querySelector('details.qline > summary').click(); 1`);
  await sleep(1200);
  L = await lines();
  const open = L.find((x) => x.line);
  check(open.steps.length === 3 && /看 errand\/README\.md/.test(open.steps[0]) && /git log/.test(open.steps[1]) && /AWEN_IDENTITY/.test(open.steps[2]) && open.stop, '点开：一步步的过程 + 【停下，改成事项】', JSON.stringify(open));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await shot('out/quick-running.png');
  sev(A, { kind: 'text', text: '按改动时间排，最新的是 CLAUDE.md（12-17）。README 里“沉稳的老搭档”（11-02）已经过时。' });
  sev(A, { kind: 'report', status: 'done', text: '整理好了' });
  sev(A, { kind: 'status', state: 'idle' });
  await sleep(1200);
  L = await lines();
  const over = L.find((x) => x.line);
  const res = L[L.length - 1];
  check(/^查过了 · \d+ 秒/.test(over.line) && !over.spin && !over.stop, '查完：状态行变成“查过了 · 用时”，停下按钮收起', JSON.stringify(over));
  check(/CLAUDE\.md/.test(res.body) && !res.line && !/只读|没有开事项/.test(res.body) && res.who, '结果是一条普通的 Awen 消息（没有“只读查询”标签）', JSON.stringify(res));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quick-done.png');

  // 2. Awen 这一轮没说话：状态行自己一条，带上在查什么（不没头没尾）
  const B = await quick('server.ts 多少行', 'relay/src/server.ts 有多少行');
  sev(B, { kind: 'status', state: 'running' });
  await sleep(800);
  L = await lines();
  const alone = L.filter((x) => x.line).at(-1);
  check(/在「家里Mac」上查资料 · \d/.test(alone.line) && !/server\.ts/.test(alone.line) && alone.who, 'Awen 没说话：状态行带“Awen 时间”，不带查询原文', JSON.stringify(alone));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await shot('out/quick-alone.png');

  // 3. 查到一半只读办不了：自动转成事项
  sev(B, { kind: 'text', text: '【需要开事项】要修好得改 login.js 第 88 行。\nsubmit 按钮没有绑定点击事件。' });
  sev(B, { kind: 'status', state: 'idle' });
  await sleep(1500);
  L = await lines();
  const nt = L[L.length - 1];
  check(/^已转事项继续查 · #\d+/.test((nt.line ?? '').replace(/\s+/g, ' ')) && nt.btns.length === 0 && !nt.act, '只读办不了：那一行变成“已转事项继续查”，不另发消息、不出按钮', JSON.stringify(nt));

  // 电脑宽屏
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  await ev(`for (const d of document.querySelectorAll('details.qline')) d.open = true; document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(1200);
  await shot('out/quick-desktop.png');
  const hscroll = await ev(`document.documentElement.scrollWidth > innerWidth + 1`);
  check(!hscroll, '宽屏没有横向滚动');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
