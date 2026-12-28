// 真浏览器：反馈的状态跟着转成的事项走（反馈池、设置里“我发过的”），待回告的点得开已关闭的事项；手机 390 + 电脑 1280
// 用法（仓库根目录）：node relay/test/ui-feedback-state.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-qf-'));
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
  PUSH_WS_QUERY_TOKEN: '1',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) { ok++; console.log('✔', name); }
  else { bad++; console.log('✘', name, extra ?? ''); }
};
for (let i = 0; i < 150; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}
const base = `http://127.0.0.1:${port}`;
const api = async (tok, p, body) => {
  const r = await fetch(`${base}${p}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

// 1. 假电脑端（给管理员连上，带 errand 项目，用于验证「一键转事项」）
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  if (m.reqId) agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: '家里Mac' },
  projects: [{ id: 'p1', name: 'errand', path: '/tmp/errand', isGit: true, errand: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'],
}));
await sleep(300);

// 2. 管理员登录 + 邀请一个普通成员账号（验证匿名上报、管理员反馈池权限、非管理员 403、按编号回告普通成员）
const adminLogin = await (await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const adminTok = adminLogin.token;

const inv = await api(adminTok, '/api/admin/invites', {});
const signupRes = await (await fetch(`${base}/api/signup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ invite: inv.data.token, username: 'alice_tester', password: 'pw123456' }),
})).json();
const userTok = signupRes.token;
check(!!adminTok && !!userTok, '管理员与内测成员账号就绪');

// 给普通成员连一台假电脑端并写入 Awen 聊天消息 + 报错，供真浏览器现场点击测试
const uTokRes = await api(userTok, '/api/machines', { machineId: 'umac', machineName: '同事Mac' });
const uAgent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${uTokRes.data.token}`);
uAgent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') {
    uAgent.send(JSON.stringify({ t: 'sup_call', reqId: 'sc1', roundId: m.roundId, tool: 'post_message', args: { text: '请问你想查哪个项目的构建日志？在 同事Mac 上没看到记录。' } }));
    setTimeout(() => uAgent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: false, error: 'TimeoutError: tool query_build timed out at /opt/errand/relay/src/lead.ts:412' })), 120);
    return;
  }
  if (m.reqId) uAgent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (uAgent.onopen = r));
uAgent.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'umac', name: '同事Mac' },
  projects: [{ id: 'up1', name: 'SecretProj', path: '/Users/alice_tester/SecretProj', isGit: true }],
  running: [],
  features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'],
}));
await sleep(300);

// 让普通成员发一条消息触发 Awen 回复和失败，产生真实聊天现场
const uWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${userTok}`);
const uMsgs = [];
uWs.onmessage = (e) => uMsgs.push(JSON.parse(e.data));
await new Promise((r) => (uWs.onopen = r));
await sleep(200);
uWs.send(JSON.stringify({ t: 'sup_send', text: '帮我查 SecretProj 上午构建为什么失败' }));
for (let i = 0; i < 60; i++) {
  const evs = uMsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  if (evs.some((x) => x.kind === 'sup_msg' && /哪个项目/.test(x.text || ''))) break;
  await sleep(100);
}
await sleep(400);

// 3. 启动无头 Chrome（真浏览器验收手机 390 + 电脑 1280）
const C = process.env.CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-qf-'));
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
const pageErrors = [];
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });


try {
  // 管理员自己发的，转成事项后关掉（#511 那种）；再来一条已回告的
  const mk = async (summary) => { const d = await api(adminTok, '/api/feedback/draft', { where: 'web', summary }); await api(adminTok, '/api/feedback/send', { id: d.data.id }); const t = await api(adminTok, '/api/feedback/admin/triage', { id: d.data.id }); return { id: d.data.id, task: t.data.task }; };
  const a = await mk('交互稿上的意见丢了'), b = await mk('通知重复响'), c = await mk('导出按钮点不动');
  const aw = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${adminTok}`);
  await new Promise((r) => (aw.onopen = r));
  for (const x of [a, b]) aw.send(JSON.stringify({ t: 'task_status', reqId: x.id, taskId: x.task.id, status: 'closed' }));
  await sleep(500);
  await api(adminTok, '/api/feedback/admin/resolve', { id: b.id, replyNote: '重复响修好了' });
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Page.navigate', { url: base + '/' });
  await sleep(1000);
  for (const [w, height, name] of [[390, 844, 'phone'], [1280, 800, 'desk']]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height, deviceScaleFactor: 2, mobile: w < 500 });
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(adminTok)}); location.hash = '#/feedback-pool'; location.reload(); 1`);
    check(await until(`document.querySelectorAll('.qf-pcard').length === 3 && !!document.querySelector('.qf-pcard .qf-tag.waiting') && /已回告/.test(document.querySelector('.qf-pcard .qf-tag.resolved')?.innerText || '')`), name + ' 反馈池：待回告、已回告、已转事项分得开', await ev(`document.querySelector('#qf-pool')?.innerText`));
    await ev(`document.querySelector('[data-qf-pf="waiting"]').click(); 1`);
    check(await ev(`document.querySelectorAll('.qf-pcard').length`) === 1, name + ' 按“待回告”筛选只剩一条');
    await sleep(300);
    await shot(`out/feedback-state-pool-${name}.png`);
    await ev(`location.hash = '#/settings/feedback'; 1`);
    check(await until(`!!document.querySelector('#fb-body a.qf-tag.waiting')`), name + ' 我发过的：不再显示“处理中”', await ev(`document.querySelector('#fb-body')?.innerText`));
    await ev(`document.querySelector('#fb-body a.qf-tag.waiting').scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/feedback-state-mine-${name}.png`);
    await ev(`document.querySelector('#fb-body a.qf-tag.waiting').click(); 1`);
    check(await until(`location.hash.startsWith('#/t/${a.task.id}') && /${a.task.title.slice(0, 12)}/.test(document.body.innerText)`), name + ' 点得开那个已关闭的事项', await ev('location.hash'));
    await sleep(600);
    await shot(`out/feedback-state-task-${name}.png`);
  }
  check(pageErrors.length === 0, '没有页面报错', pageErrors.join('; '));
} catch (err) {
  bad++;
  console.log('✘', err.stack || err.message);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  try { uWs.close(); } catch {}
  try { uAgent.close(); } catch {}
  try { agent.close(); } catch {}
  try { cdp.close(); } catch {}
  chrome.kill();
  relay.kill();
  await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(bad ? 1 : 0);
}
