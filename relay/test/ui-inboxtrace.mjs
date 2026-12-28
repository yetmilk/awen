// 真浏览器 + 端到端：收件箱每条的处理过程（relay/src/inboxtrace.ts + inbox.js traceHtml）。Awen 真的调一遍工具，页面照记录写；没查写没查、拦下的写拦下、几条一起看的写明。
// 截图 out/ibtrace-*.png。用法（仓库根目录）：node relay/test/ui-inboxtrace.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ibtrace-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000', INBOX_EXT_QUIET_MS: '60000', INBOX_TICK_MS: '300', INBOX_NOD_UNDO_MS: '1500' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 假电脑端（只负责收 Awen 的轮、回工具结果；收件箱、攒批、拦工具都是真的 relay）
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.binaryType = 'arraybuffer';
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') {
    const buf = Buffer.from(e.data);
    const h = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString());
    if (h.final) agent.send(JSON.stringify({ t: 'reply', reqId: h.reqId, ok: true, data: { path: `/tmp/up/${h.name}`, kind: /\.png$/.test(h.name) ? 'image' : 'other' } }));
    return;
  }
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { path: `/tmp/up/${m.name ?? 'f'}` } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'inbox_suggest', 'inbox_done', 'sec_handled', 'upload'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let wq = 0;
const wcall = (m) => new Promise((res, rej) => { const reqId = `w${++wq}`; const t0 = wmsgs.length; web.send(JSON.stringify({ ...m, reqId })); const iv = setInterval(() => { const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId); if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); } }, 50); });

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('#view')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQklEQVR4nO3PMQ0AIBDAQMC/58cCHUjTU9B0z8xa6+jcSy/eDcwaaoNNQ22wGrSp6RrO7bH7j4ZTGFoMkxeqf+QD2uQBPTm6bXEAAAAASUVORK5CYII=';

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);

  const has = (t, sel = '.tr') => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '').includes(${JSON.stringify(t)})`;
  const tk = await wcall({ t: 'inbox', op: 'token_create', name: '工单系统' });
  const push = async (from, title, text) => (await (await fetch(`${base}/api/inbox/hook/${tk.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, text, from }) })).json()).id;
  const now = () => web.send(JSON.stringify({ t: 'inbox', reqId: 'n' + Math.random(), op: 'now' }));
  const next = () => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen 那一轮');
  const show = async (id, w = 390) => { await ev(`location.hash = '#/inbox/${id}'; 1`); await until(`!!document.querySelector('.tr')`, '有处理过程'); check(await ev(`document.documentElement.scrollWidth <= ${w}`), `${w} 宽不溢出`); };
  const quit = async (r) => { done(r.roundId); await sleep(400); };

  // 1. 单独一条：没查就问你
  const a = await push('小林', '导出接口怎么只停一次任务？', '只要接口说明，不用改配置。');
  now(); let r = await next();
  await call(r.roundId, 'mark_inbox', { id: a, outcome: 'question', text: '要不要我去查清楚、写一份回复？' }); await quit(r);
  await show(a);
  check(await ev(`${has('没查，也没办')} && ${has('还差：等你在聊天里回答')}`), '没查就写没查，还差等你在聊天里回答', await ev(`document.querySelector('.tr').textContent`));
  await shot('out/ibtrace-phone-none.png');

  // 2. 单独一条：真查过；想开事项被拦下也写出来；建议带全文
  const b = await push('客户乙', '想按季度付款', '合同能不能按这个改？');
  now(); r = await next();
  await call(r.roundId, 'read_chat', { query: '按季度' });
  await call(r.roundId, 'list_tasks', { query: '续签' });
  const blocked = await call(r.roundId, 'create_task', { title: 'x', goal: 'x' });
  check(!blocked.ok, '外部那一轮开事项照旧拦');
  await call(r.roundId, 'mark_inbox', { id: b, outcome: 'suggest', text: '同意，每季度第一周付清', detail: '您好，可以按季度付款。' }); await quit(r);
  await show(b);
  check(await ev(`['翻了聊天记录，找“按季度”', '没找到', '找事项，搜“续签”', '想开事项，系统拦下了', '写好了全文，没发出去', '还差：等你在聊天里确认'].every((t) => document.querySelector('.tr').textContent.includes(t))`), '查了什么、拦下什么、写好什么都在', await ev(`document.querySelector('.tr').textContent`));
  await shot('out/ibtrace-phone-look.png');

  // 3. 点头 → 记了待办 → 办好
  const at = (await wcall({ t: 'inbox', op: 'list' })).items.find((x) => x.id === b).decide.at;
  await wcall({ t: 'inbox', op: 'nod', id: b, at });
  r = await next();
  const td = await call(r.roundId, 'add_todo', { title: '季度付款附件发客户乙' });
  check(td.ok, '点了头的那一轮能办');
  await call(r.roundId, 'mark_inbox', { id: b, outcome: 'done', text: '附件列好了，等你发' }); await quit(r);
  await until(`${has('你点头了：同意，每季度第一周付清')} && ${has('记了待办「季度付款附件发客户乙」')} && ${has('还差：没回复客户乙')}`, '接着往下写：你点头了、记了待办、还没回复对方');

  // 4. 几条一起看：对不上的写明一起看的
  const c = await push('小吴', '登录页偶尔白屏', '安卓低端机'), d = await push('小周', '退款页打不开', '一直转圈');
  now(); r = await next();
  await call(r.roundId, 'list_todos', {});
  await call(r.roundId, 'mark_inbox', { id: c, outcome: 'note', text: '先记下' }); await call(r.roundId, 'mark_inbox', { id: d, outcome: 'done', text: '待办里已经有了' }); await quit(r);
  await show(c);
  check(await ev(`${has('看了待办')} && ${has('2 条一起看的')} && ${has('还差：没办，也没回复小吴')}`), '一起看的写明', await ev(`document.querySelector('.tr').textContent`));

  // 5. 在聊天里带着这条聊：记你说的话
  await wcall({ t: 'inbox', op: 'read', id: c });
  web.send(JSON.stringify({ t: 'sup_send', text: '先不处理', inbox: c }));
  r = await next();
  await call(r.roundId, 'mark_inbox', { id: c, outcome: 'hold', text: '你说先不处理，没回复小吴' }); await quit(r);
  await until(`${has('你说')} && ${has('“先不处理”')} && ${has('记了一句')}`, '你说的话、之前写过的也按时间排着');
  await shot('out/ibtrace-phone-chat.png');

  // 6. 电脑端、暗色
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.reload'); await sleep(2200); await show(b, 1280); await sleep(300); await shot('out/ibtrace-desk.png');
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await sleep(300); await shot('out/ibtrace-desk-dark.png');
  check(!errs.length, '没有 JS 报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agent.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
