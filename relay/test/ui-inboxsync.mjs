// 真浏览器 + 真 relay（Awen 的话由脚本代说）：收件箱条目跟着事项的实际进度走（relay/src/inboxlink.ts）。
// 照 12-23 对不上的三条真实路径重放：读不了后来又读完、你说话那一轮转给别的事项、记成待办又转成事项；加上点卡开事项、重新打开、她自己再读附件。
// 截图 out/ibsync-*.png。用法（仓库根目录）：node relay/test/ui-inboxsync.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ibsync-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000', INBOX_EXT_QUIET_MS: '60000', INBOX_TICK_MS: '300', INBOX_NOD_UNDO_MS: '1500', QUICK_TIMEOUT_MS: '60000' };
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
  // Awen 的判断轮代答：执行 AI 说整件事做完就验收通过
  if (m.t === 'sup_run' && m.trigger === 'manager') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { path: `/tmp/up/${m.name ?? 'f'}` } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'inbox_suggest', 'inbox_done', 'sec_handled', 'upload', 'readonly_query', 'quick_back', 'manager'] }));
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


  const share = async (text, source = '微信') => (await (await fetch(`${base}/api/inbox`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text, via: 'share', source }) })).json()).id;
  const item = async (id) => (await wcall({ t: 'inbox', op: 'list' })).items.find((x) => x.id === id);
  const now = () => web.send(JSON.stringify({ t: 'inbox', reqId: 'n' + Math.random(), op: 'now' }));
  const next = (re) => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && (!re || re.test(m.prompt)), 'Awen 那一轮 ' + (re ?? ''));
  const quit = async (r) => { done(r.roundId); await sleep(500); };
  const sev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
  const finish = (sid, text, report) => { sev(sid, { kind: 'status', state: 'running' }); sev(sid, { kind: 'text', text }); if (report) sev(sid, { kind: 'report', ...report }); sev(sid, { kind: 'result', ok: true, summary: text }); sev(sid, { kind: 'status', state: 'idle' }); };
  const say = (text, inbox) => web.send(JSON.stringify({ t: 'sup_send', text, ...(inbox ? { inbox } : {}) }));
  const supMsgs = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
  const tasksNow = () => [...wmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
  const run = () => waitFor((m) => m.t === 'run', '执行会话');


  // 带附件的：走网页上传那条路
  const shareFile = async (name) => {
    const r = await fetch(`${base}/api/inbox`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ via: 'share', source: '微信', text: '', files: [{ name, mime: 'application/zip', data: Buffer.from('zip' + name).toString('base64') }] }) });
    const j = await r.json(); if (!j.id) throw new Error('没投进去 ' + JSON.stringify(j)); return j.id;
  };
  const pushed = (id, n0) => [...wmsgs.slice(n0)].reverse().find((m) => m.t === 'inbox')?.items.find((x) => x.id === id);
  const waitStatus = async (id, st, what, ms = 8000) => { const t0 = Date.now(); let x; do { x = await item(id); if (x.status === st) break; await sleep(150); } while (Date.now() - t0 < ms); check(x.status === st, what, JSON.stringify([x.status, x.task, x.outcomes])); return x; };

  // 1. 压缩包先写“读不了”，你说“再读一遍”那一轮只在问题里写了路径 → 跟着变成在查、转事项、做完
  const a = await shareFile('聊天记录_A.zip');
  for (let i = 0; i < 40 && !agentMsgs.some((m) => /聊天记录_A/.test(m.name ?? '')); i++) await sleep(50);
  now(); let r = await next(/收件箱新来的/);
  const path_ = r.prompt.match(/`(\/tmp\/up\/[^`]*聊天记录_A\.zip)`/)?.[1];
  check(!!path_, '附件送到了电脑', r.prompt.slice(-600));
  await call(r.roundId, 'mark_inbox', { id: a, outcome: 'question', text: '现在读不了压缩包，要看哪段？' }); await quit(r);
  check((await item(a)).status === 'decide', '先写着读不了');
  say('再读一遍刚才那个压缩包'); r = await next(/再读一遍/);
  let q = await call(r.roundId, 'quick_query', { question: `只读查看 ${path_} 里说了什么` });
  check(q.ok && q.data.note.includes(a), '没写来源，靠路径认出是哪条', JSON.stringify(q));
  const qrun = await run(); await call(r.roundId, 'post_message', { title: '在读' }); await quit(r);
  check((await item(a)).status === 'doing', '“读不了”没了，写着在查');
  finish(qrun.sessionId, '【需要开事项】要解压\n【事项标题】读聊天记录 A');
  r = await next(/快速查询的结果/); const arun = await run(); await call(r.roundId, 'post_message', { title: '转成事项读' }); await quit(r);
  let x = await item(a);
  check(x.status === 'doing' && x.task?.own && x.task.state === '在办', '转成的事项挂在那条上', JSON.stringify(x.task));
  await ev(`location.hash = '#/inbox'; 1`); await until(`!!document.querySelector('.ir-m')`, '列表');
  await ev(`(() => { const t = [...document.querySelectorAll('[data-ib-tab]')].find((b) => b.dataset.ibTab === 'rest'); t?.click(); return 1; })()`);
  await until(`document.querySelector('.ir-c.k')?.textContent.includes('#${x.task.no} · 在办')`, '列表上写着事项现在怎样');
  await sleep(300); await shot('out/ibsync-phone-list.png');
  await click('.ir-c.k'); await until(`location.hash === '#/t/${x.task.id}'`, '点一下到了那个事项');
  finish(arun.sessionId, '读完了：定了两件事。', { status: 'done', text: '定了两件事', goalDone: true });
  r = await next(/事项交回给你的结果/); await call(r.roundId, 'post_message', { title: '读完了' }); await quit(r);
  x = await waitStatus(a, 'done', '读完了，那条自己变成办好');
  check(x.task?.closed && x.task.state === '做完了', '事项也写着做完了', JSON.stringify(x.task));

  // 2. 你说话那一轮转给早就有的事项，没写来源、也认不出：把候选告诉她；她写上以后跟着事项实时变
  say('做一版蜡烛怪'); r = await next(/做一版蜡烛怪/);
  const old = await call(r.roundId, 'create_task', { title: '蜡烛怪设计', text: '做一版蜡烛怪', project: 'errand' });
  const orun = await run(); await call(r.roundId, 'post_message', { title: '开了' }); await quit(r);
  sev(orun.sessionId, { kind: 'status', state: 'running' });
  const b = await share('蜡烛怪去掉双手，只留两条腿');
  now(); r = await next(/去掉双手/); await call(r.roundId, 'mark_inbox', { id: b, outcome: 'hold', text: '等你说怎么改' }); await quit(r);
  say('按他说的改'); r = await next(/按他说的改/);
  await call(r.roundId, 'read_inbox', { id: b });
  const rel = await call(r.roundId, 'relay_to_task', { taskId: old.data.taskId, text: '去掉双手，只留两条腿', relation: 'supplement' });
  check(rel.data?.delivered && rel.data.note.includes(b) && /没算成来源/.test(rel.data.note), '认不出就把这一轮看过的告诉她', JSON.stringify(rel));
  check((await item(b)).status === 'hold', '不猜：没自己挂上');
  const w = await share('这条还没看');
  await call(r.roundId, 'relay_to_task', { taskId: old.data.taskId, text: `和 ${w} 像，那条先别动`, relation: 'supplement' });
  check((await item(w)).status === 'wait', '转话里顺嘴提到的条目不动'); await wcall({ t: 'inbox', op: 'withdraw', id: w });
  await call(r.roundId, 'mark_inbox', { id: b, outcome: 'done', ref: old.data.taskId, text: '意见转过去了' });
  await call(r.roundId, 'post_message', { title: '转了' }); await quit(r);
  x = await item(b);
  check(x.status === 'done' && x.task?.id === old.data.taskId && !x.task.own && x.task.state === '在办', '写成办好、指着事项：照样能跳、写着在办', JSON.stringify(x));
  await ev(`location.hash = '#/inbox/${b}'; 1`);
  await until(`document.querySelector('.id-k[href="#/t/${old.data.taskId}"]')?.textContent.includes('在办')`, '点开那条能看到事项在办'); await sleep(300); await shot('out/ibsync-phone-handed.png');
  const n0 = wmsgs.length;
  sev(orun.sessionId, { kind: 'status', state: 'idle' }); await run(); // 转过去的话排着队，接着跑
  finish(orun.sessionId, '新稿出好了，双手去掉了，已上线。', { status: 'done', text: '新稿出好了，双手去掉了，已上线', goalDone: true });
  await until(`document.querySelector('.id-k')?.textContent.includes('做完了：')`, '事项做完，开着的页面自己跟着变，带上结果', 9000);
  check(pushed(b, n0)?.task?.closed, '是系统推过来的，没靠她补'); await sleep(300); await shot('out/ibsync-phone-result.png');

  // 3. 记成待办，又转成事项 → 指到事项；做完办好；重新打开又回到在办
  const c = await share('官网首页的截图要换');
  now(); r = await next(/截图要换/);
  const td = await call(r.roundId, 'add_todo', { title: '换官网首页截图' });
  await call(r.roundId, 'mark_inbox', { id: c, outcome: 'todo', ref: td.data.todo.id, text: '记成待办' }); await quit(r);
  check((await item(c)).status === 'doing' && !(await item(c)).task, '记成待办，还没办');
  await wcall({ t: 'todo', op: 'convert', id: td.data.todo.id, text: '开个事项办' });
  r = await next(/换官网首页截图/);
  const ct = await call(r.roundId, 'create_task', { title: '换官网首页截图', text: '换掉首页截图', project: 'errand' });
  const crun = await run(); check(ct.data.note.includes(c), '待办转成的事项认得来源', JSON.stringify(ct));
  await call(r.roundId, 'post_message', { title: '开了' }); await quit(r);
  x = await item(c); check(x.status === 'doing' && x.task?.id === ct.data.taskId && x.task.own && x.outcomes.filter((o) => o.kind === 'task').length === 1, '那条指到事项，去向只记一次', JSON.stringify(x));
  finish(crun.sessionId, '换好了，已上线。', { status: 'done', text: '首页截图换好了，已上线', goalDone: true });
  await waitStatus(c, 'done', '做完，那条办好');
  await wcall({ t: 'task_status', taskId: ct.data.taskId, status: 'in_progress' }).catch((e) => check(false, '重新打开', e.message));
  x = await waitStatus(c, 'doing', '事项重新打开：那条回到在办'); check(/重新打开/.test(x.outcomes.at(-1).text), '写明重新打开了');

  // 4. 给你挂了卡，你点了按钮那一轮开的事项：算那条的
  const d = await share('报表导出要不要做成异步');
  now(); r = await next(/做成异步/);
  const ask = await call(r.roundId, 'ask_user', { title: '报表导出做成异步？', text: '数据大时会超时', kind: 'decision', options: ['做成异步', '先不做'], recommend: '做成异步', tradeoffs: ['快', '慢'], context: '数据大', why: '稳' });
  check(ask.ok, '挂上卡', JSON.stringify(ask));
  await call(r.roundId, 'mark_inbox', { id: d, outcome: 'ask', ref: ask.data.id, text: '请你定' }); await quit(r);
  check((await item(d)).status === 'ask', '等你点');
  await wcall({ t: 'uask', id: ask.data.id, act: 'choice', choice: '做成异步' }).catch((e) => check(false, '点卡', e.message));
  r = await next(/做成异步/);
  const dt = await call(r.roundId, 'create_task', { title: '导出改异步', text: '导出改异步', project: 'errand' }); await run();
  check(dt.data?.note?.includes(d), '点卡那一轮开的事项认得来源', JSON.stringify(dt));
  await call(r.roundId, 'post_message', { title: '开了' }); await quit(r);
  check((await item(d)).task?.id === dt.data?.taskId && (await item(d)).status === 'doing', '那条跟着在办');

  // 5. 她自己又打开了附件、没更新去向：再交一次，写得了 done
  const f = await shareFile('聊天记录_F.zip');
  await sleep(600); now(); r = await next(/聊天记录_F/);
  const pf = r.prompt.match(/`(\/tmp\/up\/[^`]*聊天记录_F\.zip)`/)?.[1];
  await call(r.roundId, 'mark_inbox', { id: f, outcome: 'question', text: '读不了' }); await quit(r);
  say('你自己看看那个包'); r = await next(/自己看看/);
  await call(r.roundId, 'run_readonly', { command: `unzip -p "${pf}"` }); await call(r.roundId, 'post_message', { title: '看完了' }); await quit(r);
  r = await next(/你后来又打开过它的附件/);
  const m = await call(r.roundId, 'mark_inbox', { id: f, outcome: 'done', text: '看完了，都是闲聊' }); await quit(r);
  check(m.ok && (await item(f)).status === 'done', '更新成办好', JSON.stringify(m));
  await sleep(800); check(!agentMsgs.some((z) => z.t === 'sup_run' && z.role === 'secretary' && /收件箱新来的/.test(z.prompt)), '不再反复交');

  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await ev(`location.hash = '#/inbox/${b}'; 1`); await cmd('Page.reload'); await sleep(2500); await shot('out/ibsync-desk.png');
  check(!errs.length, '没有 JS 报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agent.close();
await sleep(500); fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
