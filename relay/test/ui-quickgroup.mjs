// 真浏览器 + 端到端回归：
// 1. 失败（failed）快速查询显示「没查成 · N 秒」（.q-fail），不再误显示成「查过了 · N 秒」；
// 2. 工具被 auto-denied 时自动转事项，状态行直接显示「已转事项继续查 · #编号」；
// 3. 连续多次触发快速查询（无中间正文消息）自动合并为 1 条紧凑状态行（.sup-qgroup），
//    不再刷出多条带独立 Awen 头像的状态行；点开可逐条看明细，保持 0 操作栏，刷新后一致；
// 4. 手机（390×844）与电脑（1280×800）双端核对并截图 out/quickgroup-phone.png、out/quickgroup-desktop.png。
// 用法（在仓库根目录）：node relay/test/ui-quickgroup.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-qgrp-'));
const env = {
  AWEN_DIRECT_TASKS: 'on',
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
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 120; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: 'MacBook Pro' },
  projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }],
  running: [],
  features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query', 'quick_back'],
}));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, text = '') => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
const waitFor = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = agentMsgs.find(pred);
    if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-2000));
};

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-qg-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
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
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const sev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';

const snap = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline > .sup-quick')].map((el) => ({
  cls: el.className,
  whoVisible: getComputedStyle(el.querySelector(':scope > .sup-who')).display !== 'none',
  noQa: el.hasAttribute('data-no-qa'),
  acts: [...el.querySelectorAll(':scope > .qa-acts .qa-btn')].length,
  groupSum: el.querySelector(':scope > details.qgroup > summary')?.textContent?.trim() ?? '',
  groupCls: el.querySelector(':scope > details.qgroup')?.className ?? '',
  singleSum: el.querySelector(':scope > details.qline:not(.qgroup) > summary')?.textContent?.trim() ?? '',
  singleCls: el.querySelector(':scope > details.qline:not(.qgroup)')?.className ?? '',
  subItems: [...el.querySelectorAll(':scope > details.qgroup > .qgroup-list > details.qline')].map((x) => ({
    cls: x.className,
    t: x.querySelector(':scope > summary')?.textContent?.trim() ?? '',
  })),
})))`).then(JSON.parse);

try {
  await cmd('Runtime.enable');
  csend({ t: 'sup_presence', present: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(1800);

  // 1. 单条失败查询：显示「没查成 · N 秒」而不是「查过了」
  csend({ t: 'sup_send', text: '查一下今日 Gemini 消耗' });
  const r1 = await waitFor(secUser, '第1轮');
  await call(r1.roundId, 'quick_query', { question: '查今日 Gemini 消耗（测试失败）', project: 'errand' });
  done(r1.roundId, '');
  const Q1 = (await waitFor((m) => m.t === 'run', 'Q1 run')).sessionId;
  sev(Q1, { kind: 'status', state: 'running' });
  sev(Q1, { kind: 'error', message: '查询出错' });
  sev(Q1, { kind: 'status', state: 'error' });
  const w1 = await waitFor(secUser, 'Q1 失败叫醒 Awen');
  await sleep(600);
  let S = await snap();
  check(S.length === 1 && /^没查成 · \d+ 秒/.test(S[0].singleSum) && /q-fail/.test(S[0].singleCls) && S[0].acts === 0, '单条失败查询显示「没查成 · N 秒」且无操作栏', JSON.stringify(S));

  // 2. Awen 不发正文，接着再派两个查询 → 和上一条合并
  await call(w1.roundId, 'quick_query', { question: '查 ~/.errand 日志', project: 'errand' });
  await call(w1.roundId, 'quick_query', { question: '查仓库里额度说明文档', project: 'errand' });
  done(w1.roundId, '');
  const Q2 = (await waitFor((m) => m.t === 'run', 'Q2 run')).sessionId;
  const Q3 = (await waitFor((m) => m.t === 'run', 'Q3 run')).sessionId;
  sev(Q2, { kind: 'status', state: 'running' });
  await sleep(500);
  S = await snap();
  check(S.length === 1 && S[0].subItems.length === 3 && /第 3 次/.test(S[0].groupSum) && /q-live/.test(S[0].groupCls), '连续查询合并为 1 条紧凑状态行（不刷几个 Awen 头像）', JSON.stringify(S));

  // 3. 一个查到了，一个 auto-denied 自动转事项（不叫醒 Awen）
  sev(Q3, { kind: 'status', state: 'running' });
  sev(Q3, { kind: 'text', text: 'docs/quota.md 里记录了额度查看方法。' });
  sev(Q3, { kind: 'status', state: 'idle' });
  const w3 = await waitFor(secUser, 'Q3 成功叫醒 Awen');
  await call(w3.roundId, 'post_message', { title: '已查到文档' });
  done(w3.roundId);
  sev(Q2, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'cat ~/.errand/log' } });
  sev(Q2, { kind: 'tool_result', id: 't1', ok: false, output: 'Tool call auto-denied in non-interactive mode' });
  sev(Q2, { kind: 'text', text: '命令被 auto-denied，无法执行。' });
  sev(Q2, { kind: 'status', state: 'idle' });
  await waitFor((m) => m.t === 'run', 'Q2 auto-denied 自动转事项 run');
  await sleep(700);
  S = await snap();
  check(/已转事项继续查/.test(S[0].groupSum) && /q-tasked/.test(S[0].groupCls) && !agentMsgs.some(secUser), 'auto-denied 自动转事项后，合并行显示「已转事项继续查 · #编号」，不叫醒 Awen', JSON.stringify(S));

  S = await snap();
  check(S.length === 1 && S[0].subItems.length === 3 && /共 3 次查询/.test(S[0].groupSum) && S[0].acts === 0, '连续 3 次查询始终合并为 1 条状态行，仅 1 个 Awen 头像（若独立），0 操作栏', JSON.stringify(S));
  check(S[0].subItems.some((x) => /没查成/.test(x.t)) && S[0].subItems.some((x) => /已转事项继续查/.test(x.t)) && S[0].subItems.some((x) => /查过了/.test(x.t)), '展开明细保留每次真实状态（没查成 / 已转事项继续查 / 查过了）', JSON.stringify(S[0].subItems));

  // 展开并截图（手机端 390×844）
  await ev(`document.querySelector('.sup-qgroup > details.qgroup > summary').click(); 1`);
  await sleep(300);
  await shot('out/quickgroup-phone.png');

  // 刷新页面（从历史重建）：依然合并成 1 条
  await ev(`location.reload(); 1`);
  await sleep(1800);
  const afterReload = await snap();
  check(afterReload.length === 1 && afterReload[0].subItems.length === 3 && /共 3 次查询/.test(afterReload[0].groupSum), '刷新页面后依然保持合并为 1 条紧凑状态行', JSON.stringify(afterReload));

  // 切换到电脑端（1280×800）验证并截图
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await sleep(500);
  await ev(`document.querySelector('.sup-qgroup > details.qgroup > summary').click(); 1`);
  await sleep(300);
  const desk = await snap();
  check(desk.length === 1 && desk[0].subItems.length === 3 && desk[0].acts === 0, '电脑端 1280×800 与手机端一致：合并为 1 条紧凑状态行且无操作栏', JSON.stringify(desk));
  await shot('out/quickgroup-desktop.png');

  check(errs.length === 0, '全程无浏览器运行时报错', errs.join('; '));
  console.log(`\n${ok} 通过，${bad} 失败`);
  if (bad > 0) process.exitCode = 1;
} finally {
  try { client.close(); agent.close(); cdp.close(); } catch {}
  try { relay.kill(); chrome.kill(); } catch {}
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.rmSync(prof, { recursive: true, force: true });
}
