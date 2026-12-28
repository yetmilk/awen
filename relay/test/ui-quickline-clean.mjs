// 真浏览器 + 端到端回归：
// 1. 快速查询状态行（「在查…」「查过了 · N 秒 >」「已转事项继续查 · #编号」「查完了…」以及独立状态行）下方不再挂「朗读 / 复制 / 回复 / 反馈」操作栏，右键/长按也不弹操作菜单；
//    真正的 Awen 回复、用户消息在手机端（390×844）和电脑端（1280×800）完整保留原有操作栏和 .qa-latest。
// 2. 只读查询带 Markdown 包裹的 **【需要开事项】** 时直接自动转事项，状态行直接变「已转事项继续查 · #编号」而不先变「查过了」。
// 3. 只读查询未写标记先回了 done、随后 Awen 在消化轮自己调 create_task（含 back_to_awen）开事项接着查时：
//    状态行自动翻回进行中的「已转事项继续查 · #编号」（刷新后保持），等事项完成交回结果后再变「查完了 · 转事项 #编号 · 共 X 秒」。
// 截图：out/quickline-clean-phone.png、out/quickline-clean-desktop.png
// 用法（在仓库根目录）：node relay/test/ui-quickline-clean.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-qlclean-'));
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

// 假 agent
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
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-ql-'));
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
const until = async (fn, ms = 6000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
const sev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';

async function startQuick(userText, q, say = '') {
  csend({ t: 'sup_send', text: userText });
  const sec = await waitFor(secUser, 'Awen 用户轮');
  await call(sec.roundId, 'quick_query', { question: q, project: 'errand' });
  if (say) await call(sec.roundId, 'post_message', { kind: 'progress', text: say });
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'run', '只读工人 run');
  return run.sessionId;
}

const snap = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline > *')].map((el) => ({
  cls: el.className,
  seq: el.dataset?.seq ?? '',
  noQa: el.hasAttribute('data-no-qa'),
  qline: el.querySelector(':scope > .qline > summary')?.textContent?.trim() ?? '',
  qcls: el.querySelector(':scope > .qline')?.className ?? '',
  body: el.querySelector(':scope > .md-body')?.textContent?.trim() ?? '',
  acts: [...el.querySelectorAll(':scope > .qa-acts .qa-btn')].map((b) => b.textContent.trim()),
  latest: el.classList.contains('qa-latest'),
})))`).then(JSON.parse);

try {
  await cmd('Runtime.enable');
  csend({ t: 'sup_presence', present: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  // 场景 1：正常快速查询（在查 → 查过了），核对状态行没有操作栏、普通回复有四项操作栏
  const Q1 = await startQuick('看下部署脚本有没有锁', '检查 deploy/deploy.sh 锁逻辑', '好，我去翻一下部署脚本里的锁逻辑。');
  sev(Q1, { kind: 'status', state: 'running' });
  await sleep(700);
  let S1 = await snap();
  const q1Live = S1.find((x) => x.qline);
  const a1 = S1.find((x) => /部署脚本里的锁逻辑/.test(x.body));
  check(q1Live && /在「MacBook Pro」上查资料/.test(q1Live.qline) && q1Live.acts.length === 0 && q1Live.noQa && !q1Live.latest, '在查状态行：没有操作栏、不抢 .qa-latest', JSON.stringify(q1Live));
  check(JSON.stringify(a1?.acts) === JSON.stringify(['朗读', '复制', '回复', '反馈']) && a1?.latest, '紧挨着的真正 Awen 回复：保留四个带文字操作图标并保持 .qa-latest', JSON.stringify(a1));

  sev(Q1, { kind: 'text', text: 'deploy.sh 用 flock 互斥锁，等待上限 300 秒。' });
  sev(Q1, { kind: 'status', state: 'idle' });
  const w1 = await waitFor(secUser, 'Q1 查完叫醒 Awen');
  await sleep(600);
  S1 = await snap();
  const q1Over = S1.find((x) => x.qline);
  check(q1Over && /^查过了 · \d+ 秒/.test(q1Over.qline) && q1Over.acts.length === 0, '查过了状态行：依然没有任何操作图标', JSON.stringify(q1Over));
  await call(w1.roundId, 'post_message', { title: '看了下 deploy.sh，用的是 flock 互斥锁，默认最多等 300 秒。' });
  done(w1.roundId);
  await sleep(600);

  // 场景 2：只读查询带 Markdown 加粗 **【需要开事项】** → 系统直接自动转事项，状态行直接变「已转事项继续查 · #编号」
  const Q2 = await startQuick('查一下线上 relay 内存占用', '登录线上查 relay 内存占用', '我去查一下线上 relay 内存。');
  sev(Q2, { kind: 'status', state: 'running' });
  await sleep(500);
  sev(Q2, { kind: 'text', text: '**【需要开事项】** 只读权限无法 ssh 登录线上服务器\n线索：本地没有实时内存数据\n**【事项标题】查线上 relay 内存**' });
  sev(Q2, { kind: 'status', state: 'idle' });
  const W2 = (await waitFor((m) => m.t === 'run' && m.sessionId !== Q2, 'Q2 自动转事项会话')).sessionId;
  const T2 = await until(() => lastTasks().find((t) => t.sessionIds?.includes(W2)));
  check(!!T2?.no && T2.title === '查线上 relay 内存', 'Markdown 加粗标记也能识别并自动转事项（标题去星号）', JSON.stringify(T2));
  const q2Tasked = await until(async () => (await snap()).filter((x) => x.qline).at(-1)?.qline.includes(`#${T2.no}`) ? (await snap()).filter((x) => x.qline).at(-1) : null);
  check(q2Tasked && q2Tasked.qline === `已转事项继续查 · #${T2.no}` && /q-tasked/.test(q2Tasked.qcls) && q2Tasked.acts.length === 0, '自动转事项状态行：直接显示“已转事项继续查 · #编号”，无操作栏', JSON.stringify(q2Tasked));
  await sleep(500);

  // 场景 3：模拟 zifufu 离线场景 — 只读查询没写【需要开事项】先回了 done，Awen 醒来自己调 create_task（带 back_to_awen）开后台事项接着查
  const Q3 = await startQuick('你查一下示例电脑为啥又离线了？', '查示例电脑离线原因', '正在查示例电脑的离线原因，我去翻一下线上 relay 日志和设备记录。');
  sev(Q3, { kind: 'status', state: 'running' });
  await sleep(500);
  sev(Q3, { kind: 'text', text: '本地只读环境无法 ssh 登录线上查 relay 日志，建议开后台事项继续排查。' });
  sev(Q3, { kind: 'status', state: 'idle' });
  const w3 = await waitFor(secUser, 'Q3 结束叫醒 Awen');
  await sleep(400);
  const ct3 = await call(w3.roundId, 'create_task', { title: '查示例电脑离线原因', text: '登录线上查示例电脑离线原因', project: 'errand', back_to_awen: true });
  const W3 = (await waitFor((m) => m.t === 'run' && m.sessionId !== Q3, 'Q3 手动 create_task 后台事项会话')).sessionId;
  const T3 = await until(() => lastTasks().find((t) => t.id === ct3.data.taskId));
  done(w3.roundId);
  const q3Tasked = await until(async () => {
    const x = (await snap()).filter((e) => e.qline).at(-1);
    return x && x.qline === `已转事项继续查 · #${T3.no}` ? x : null;
  });
  check(!!q3Tasked && /q-tasked/.test(q3Tasked.qcls) && q3Tasked.acts.length === 0, 'Awen 消化轮调 create_task：状态行从“查过了”自动翻回进行中的“已转事项继续查 · #编号”，且无操作栏', JSON.stringify(q3Tasked));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(400);
  await shot('out/quickline-clean-phone.png');

  // 刷新页面（手机）：状态行依然保持“已转事项继续查 · #编号”，所有状态行依然 0 操作栏
  await ev(`location.reload(); 1`);
  await sleep(2200);
  const afterReload = await until(async () => {
    const list = await snap();
    return list.some((x) => x.qline === `已转事项继续查 · #${T3.no}`) ? list : null;
  });
  check(!!afterReload, '刷新后：状态行依然是“已转事项继续查 · #编号”');
  const anyQlineWithActs = (afterReload ?? []).filter((x) => x.qline && x.acts.length > 0);
  check(anyQlineWithActs.length === 0, '刷新后：所有查询状态行均无任何操作图标', JSON.stringify(anyQlineWithActs));

  // 切到电脑宽屏（1280×800）：核对右键不弹菜单、无操作栏、普通回复有 .qa-latest 和四个操作按钮
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setEmulatedMedia', { features: [] });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await ev(`document.querySelector('#timeline .qline > summary').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 120 })); 1`);
  await sleep(200);
  check(await ev(`!document.querySelector('dialog.sheet[open]')`), '电脑端：右键查询状态行不弹出消息操作菜单');
  const deskSnap = await snap();
  const deskLatest = deskSnap.find((x) => x.latest);
  check(deskLatest && !deskLatest.qline && JSON.stringify(deskLatest.acts) === JSON.stringify(['朗读', '复制', '回复', '反馈']), '电脑端：.qa-latest 落在真正最新 Awen 回复上且四项按钮完整', JSON.stringify(deskLatest));
  check(deskSnap.filter((x) => x.qline && x.acts.length > 0).length === 0, '电脑端：所有查询状态行均无操作栏');
  await shot('out/quickline-clean-desktop.png');

  // 后台事项 W3 查完一轮交回结果（含 back_to_awen）→ 状态行变为“查完了 · 转事项 #编号 · 共 X 秒”
  sev(W3, { kind: 'status', state: 'running' });
  sev(W3, { kind: 'text', text: '查清了：电脑进入休眠导致心跳超时。' });
  sev(W3, { kind: 'report', status: 'done', text: '查清了：电脑休眠导致心跳超时' });
  sev(W3, { kind: 'status', state: 'idle' });
  const w3Done = await waitFor(secUser, 'W3 查完交回 Awen');
  const q3Done = await until(async () => {
    const x = (await snap()).filter((e) => e.qline).at(-1);
    return x && new RegExp(`^查完了 · 转事项 #${T3.no} · 共 `).test(x.qline) ? x : null;
  });
  check(!!q3Done && /q-over/.test(q3Done.qcls) && q3Done.acts.length === 0, '后台事项查完交回后（含 back_to_awen）：状态行才变成“查完了 · 转事项 #编号 · 共 X 秒”，且无操作栏', JSON.stringify(q3Done));
  await call(w3Done.roundId, 'post_message', { title: '查清了，是电脑休眠后心跳超时离线。' });
  done(w3Done.roundId);
  await sleep(600);
  const finalSnap = await snap();
  const finalMsg = finalSnap.filter((x) => x.body).at(-1);
  check(finalMsg && /休眠后心跳超时/.test(finalMsg.body) && JSON.stringify(finalMsg.acts) === JSON.stringify(['朗读', '复制', '回复', '反馈']), '最终 Awen 聊天回复照常保留四个带文字操作图标', JSON.stringify(finalMsg));
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
  await sleep(600);
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/quickline-clean-done-phone.png');
  check(!errs.length, '页面全程无脚本报错', errs.join('\n---\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
process.exit(bad ? 1 : 0);
