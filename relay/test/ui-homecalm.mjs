// 真浏览器检查（本机 Chrome，无头）：首页红点减法（方案 A，public/homecalm.js）。
// - 空闲时聊天上方的进度条整条隐身；有在办的事项时只剩一行“N 件在跑”，点开只列在跑的（收起来的见 ui-quietlist.mjs）
// - 全页看得见的红色角标只有「待你处理」；☰ 上没有事项未读红点
// - 左栏（手机抽屉 / 电脑左栏）只按项目列没关闭的事项，没有「需要你」「已完成」「N 件未读」
// - 电脑：点事项在主区整页打开；事项页顶栏「并排对照」才开右侧分栏；切去待你处理时分栏自动收起
// 截图写到 out/homecalm-*.png
// 用法（在仓库根目录）：node relay/test/ui-homecalm.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100',
  SECRETARY_REPORT_MS: '700', SECRETARY_REPORT_CHECK_MS: '100',
  TASK_STATE_TICK_MS: '200', STALL_TICK_MS: '3600000',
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
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'report'] }));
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
const newTask = async (title, fn) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `负责 AI ${title} 第一轮`);
  if (fn) await fn(r.roundId);
  done(r.roundId);
  await sleep(150);
  return id;
};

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
await cmd('Page.enable');
await cmd('Runtime.enable');
const jsErrors = [];
cdp.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') jsErrors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') jsErrors.push(m.params.args.map((x) => x.value ?? x.description).join(' '));
});


// 页面上所有看得见的“红色角标”（背景色 = --del 的小块）：只应该有「待你处理」的
const REDS = `(() => {
  const probe = document.createElement('i'); probe.style.background = 'var(--del)'; document.body.append(probe);
  const red = getComputedStyle(probe).backgroundColor; probe.remove();
  return [...document.querySelectorAll('body *')].filter((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.width > 40 || r.height > 30) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.backgroundColor === red;
  }).map((el) => el.className || el.tagName);
})()`;
const st = async () => JSON.parse(await ev(`JSON.stringify((() => {
  const b = document.querySelector('#board');
  return { shown: !!b && !b.hidden, open: !!b?.querySelector('.calm-body'), bar: b?.querySelector('.calm-bar')?.innerText.replace(/\\s+/g, ' ') ?? '',
    old: !!b?.querySelector('.board-bar, .bpill, .bgroup, .bnew, .board-chg'), rows: [...(b?.querySelectorAll('.calm-body .brow') ?? [])].map((r) => r.querySelector('.brow-t')?.innerText),
    h: b ? b.getBoundingClientRect().height : 0 };
})())`) || '{}');
const side = async () => JSON.parse(await ev(`JSON.stringify((() => {
  const s = document.querySelector('#side');
  return { need: !!s?.querySelector('.side-gh'), closed: !!s?.querySelector('.side-gf'), sum: !!s?.querySelector('.tr-sum'), dot: !!s?.querySelector('.tr-dot'), tags: s?.querySelectorAll('.side-tag').length ?? -1,
    pgs: [...(s?.querySelectorAll('.side-pg-name') ?? [])].map((x) => x.innerText.replace(/\\s+/g, ' ')), tasks: [...(s?.querySelectorAll('.side-tasks .side-t b') ?? [])].map((x) => x.innerText),
    links: [...(s?.querySelectorAll('.side-nav .side-link') ?? [])].map((x) => x.innerText.replace(/\\s+/g, ' ')) };
})())`) || '{}');

try {
  // 空闲：没有在办的事项，进度条整条隐身
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  let s = await st();
  check(!s.shown, '空闲时聊天上方的进度条整条隐身', JSON.stringify(s));

  // 新流程：事项就是它的执行会话
  const wev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
    const t = c.data?.task ?? c.task;
    await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], `${title} 执行会话开始`);
    return [t.id, t.sessionIds[0]];
  };
  const [A, W1] = await mkTask('登录页改版');
  const [B, W2] = await mkTask('支付对接');
  const [C, W3] = await mkTask('日志清理');
  await sleep(200);
  wev(W1, { kind: 'status', state: 'running' });
  wev(W1, { kind: 'text', text: '正在改登录页的输入框' });
  wev(W2, { kind: 'status', state: 'running' });
  wev(W3, { kind: 'text', text: '清理脚本跑完了' });
  wev(W3, { kind: 'status', state: 'idle' });
  await sleep(1500);
  const openN = await ev(`S.tasks.filter((t) => t.status !== 'closed').length`);

  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await ev(`location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    s = await st();
    check(s.shown && !s.open && !s.old, `${name}：有在办的事项时只剩一行进度条，默认收着`, JSON.stringify(s));
    check(s.h <= 40, `${name}：进度条是薄薄一行`, s.h);
    check(/^2 件在跑$/.test(s.bar.trim()), `${name}：进度条只写“N 件在跑”`, s.bar);
    const reds = await ev(REDS);
    check(reds.every((c) => /ask/.test(String(c))), `${name}：看得见的红色角标只有「待你处理」`, JSON.stringify(reds));
    check(!(await ev(`!!document.querySelector('.dr-tu')`)), `${name}：☰ 上没有事项未读红点`);
    await ev(`document.querySelector('.calm-bar').click(); 1`);
    await sleep(300);
    s = await st();
    check(s.open && s.rows.length === 2 && !s.old, `${name}：点开是一列事项条目（不分组、不标新）`, JSON.stringify(s));
    await shot(`out/homecalm-${mobile ? 'mobile' : 'desktop'}-open.png`);
    await ev(`document.querySelector('.calm-bar').click(); 1`);
    await sleep(200);
    if (mobile) {
      await shot('out/homecalm-mobile.png');
      await ev(`document.querySelector('.dr-btn').click(); 1`);
      await sleep(500);
    }
    const sd = await side();
    check(!sd.need && !sd.closed && !sd.sum && !sd.dot && sd.tags === 0, `${name}：左栏不再有「需要你」「已完成」「N 件未读」、红点和状态标签`, JSON.stringify(sd));
    check(sd.pgs.length >= 1 && openN === 3 && sd.tasks.length === 2, `${name}：左栏按项目列着在跑的事项，停下的收着`, JSON.stringify(sd));
    check(sd.links.some((x) => /待你处理/.test(x)) && sd.links.some((x) => /待办/.test(x)) && sd.links.some((x) => /收件箱/.test(x)), `${name}：待你处理、待办、收件箱入口都在`, JSON.stringify(sd.links));
    await shot(`out/homecalm-${mobile ? 'mobile-drawer' : 'desktop'}.png`);
    if (mobile) {
      await ev(`document.querySelector('.dr-close')?.click(); 1`);
      await sleep(400);
      continue;
    }
    // 电脑：点左栏事项默认在主区整页打开（不自动开右侧分栏）
    await ev(`[...document.querySelectorAll('#side .side-t')].find((a) => a.innerText.includes('登录页改版')).click(); 1`);
    await sleep(1200);
    let hash = await ev('location.hash');
    check(!hash.includes('~') && !(await ev(`document.body.classList.contains('has-panel')`)), '电脑：点事项在主区打开，不弹右侧分栏', hash);
    check(await ev(`!!document.querySelector('#view .calm-split') && getComputedStyle(document.querySelector('#view .calm-split')).display !== 'none'`), '电脑：事项页顶栏有「并排对照」');
    await shot('out/homecalm-desktop-task.png');
    await ev(`document.querySelector('#view .calm-split').click(); 1`);
    await sleep(1500);
    hash = await ev('location.hash');
    check(/^#\/~\//.test(hash) && (await ev(`document.body.classList.contains('has-panel')`)) && (await ev(`!!document.querySelector('#view #board, #view .sup-page, #view #timeline')`)), '电脑：点「并排对照」左边 Awen 聊天、右边分栏看事项', hash);
    await shot('out/homecalm-desktop-split.png');
    // 分栏开着时点左栏另一件事项：在分栏里换
    await ev(`[...document.querySelectorAll('#side .side-t')].find((a) => a.innerText.includes('支付对接')).click(); 1`);
    await sleep(1200);
    hash = await ev('location.hash');
    check(/^#\/~\//.test(hash) && (hash.includes(B) || hash.includes(W2)), '电脑：并排中点左栏别的事项，在分栏里换', hash);
    // 切去待你处理：分栏自动收起
    await ev(`document.querySelector('#side a[href="#/needs"]').click(); 1`);
    await sleep(1200);
    hash = await ev('location.hash');
    check(hash === '#/needs' && !(await ev(`document.body.classList.contains('has-panel')`)), '电脑：切去「待你处理」分栏自动收起', hash);
  }
  check(!jsErrors.length, '全程没有 JS 报错', JSON.stringify(jsErrors.slice(0, 5)));
  void A; void C; void W1; void W3;
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
