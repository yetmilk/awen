// 真浏览器 + 真 relay：聊天里收件箱卡片不再挂「就这么办」，统一由聊天选项按钮收口，点击卡片主体进详情（桌面/手机双宽度）。
// 截图 out/ibcard-nod-*.png。用法（仓库根目录）：node relay/test/ui-inboxcard-nod.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ibcard-nod-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50',
  LEAD_BATCH_MS: '50',
  LEAD_BATCH_MAX_MS: '100',
  SUPERVISOR_AWAY_MS: '0',
  AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000',
  INBOX_EXT_QUIET_MS: '60000',
  INBOX_TICK_MS: '300',
  INBOX_NOD_UNDO_MS: '60000',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  if (typeof e.data !== 'string') return;
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '测试电脑' },
  projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'inbox_suggest', 'inbox_done', 'sec_handled'],
}));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = agentMsgs.find(pred);
    if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-2000));
};

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let wq = 0;
const wcall = (m) => new Promise((res, rej) => {
  const reqId = `w${++wq}`;
  const t0 = wmsgs.length;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 50);
});

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-ibnod-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json();
    wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl;
  } catch {}
  await sleep(200);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
  if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r?.result?.value;
};
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); }
  check(false, what, await ev(`document.querySelector('#view')?.textContent?.slice(0, 300)`));
  return false;
};

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  // 创建外部接入令牌并推两条外部消息
  const tok = await wcall({ t: 'inbox', op: 'token_create', name: '客服邮箱' });
  const pushExt = async (title, text, from) => (await (await fetch(`${base}/api/inbox/hook`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title, text, from }),
  })).json()).id;
  const item = async (id) => (await wcall({ t: 'inbox', op: 'list' })).items.find((x) => x.id === id);
  const now = () => web.send(JSON.stringify({ t: 'inbox', reqId: 'n' + Math.random(), op: 'now' }));
  const next = (re) => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && (!re || re.test(m.prompt)), 'Awen 轮 ' + (re ?? ''));

  const a = await pushExt('客户申请按季度付款', '请问我们能不能改成按季度付款？', '张经理');
  const b = await pushExt('下周会议改期确认', '周三的评审会改到周四下午可以吗？', '李总');

  now();
  const r = await next(/收件箱新来的/);
  const sec = r.prompt.slice(r.prompt.indexOf('## 收件箱新来的'));
  check(!sec.includes('留在收件箱') && sec.includes('按用户的规矩办') && sec.includes('系统拦掉'), '外部轮提示为中性描述，不写死留在收件箱');

  await call(r.roundId, 'mark_inbox', { id: a, outcome: 'suggest', text: '同意按季度付款，每季度第一周付清', detail: '您好，可以按季度付款。' });
  await call(r.roundId, 'mark_inbox', { id: b, outcome: 'question', text: '周四下午你有空吗？' });
  await call(r.roundId, 'post_message', { title: '收到两条外部来信，请看一下建议', inbox: [a, b] });
  done(r.roundId);

  // 1. 手机端（390 宽）：校验 DOM 结构、卡片不再显示「就这么办」、点卡片主体进详情
  await until(`!!document.querySelector('.icc-r[data-ib-open="${a}"]') && !!document.querySelector('.icc-r[data-ib-open="${b}"]')`, '手机端：聊天里显示两条收件箱卡片');
  check(await ev(`document.querySelector('.icc-r[data-ib-open="${a}"]')?.tagName === 'DIV' && !document.querySelector('button button')`), '合法 HTML 结构，无嵌套 button');
  check(await ev(`!document.querySelector('[data-ib-nod]') && document.querySelector('.icc-r[data-ib-open="${a}"] em')?.textContent === '待确认' && document.querySelector('.icc-r[data-ib-open="${b}"] em')?.textContent === '待确认'`), '收件箱卡片不再显示「就这么办」，统一展示状态文字「待确认」');
  check(await ev(`document.documentElement.scrollWidth <= 390`), '手机端 390 宽不溢出');
  await shot('out/ibcard-nod-phone-before.png');

  // 点卡片主体：正常打开收件箱详情页，且详情页也没有「就这么办」
  await ev(`document.querySelector('.icc-r[data-ib-open="${a}"] .icc-m').click(); 1`);
  await until(`location.hash === '#/inbox/${a}' && !document.querySelector('[data-ib-nod]')`, '手机端点卡片主体打开详情页且无「就这么办」');
  await shot('out/ibcard-nod-phone-after.png');

  // 2. 电脑端（1280 宽）：校验排版、无「就这么办」、点卡片主体进详情
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await ev(`location.hash = '#/'; 1`);
  await cmd('Page.reload');
  await until(`!!document.querySelector('.icc-r[data-ib-open="${a}"]') && !document.querySelector('[data-ib-nod]')`, '电脑端：聊天收件箱卡片正常渲染且无「就这么办」', 8000);
  check(await ev(`document.documentElement.scrollWidth <= 1280`), '电脑端 1280 宽不溢出');
  await shot('out/ibcard-nod-desk-before.png');

  await ev(`document.querySelector('.icc-r[data-ib-open="${a}"]').click(); 1`);
  await until(`location.hash === '#/inbox/${a}' && !!document.querySelector('#ib-detail .id-t') && !document.querySelector('[data-ib-nod]')`, '电脑端点卡片主体打开详情页且无「就这么办」');
  await shot('out/ibcard-nod-desk-after.png');

  check(!errs.length, '没有 JS 报错', errs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
agent.close();
web.close();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
