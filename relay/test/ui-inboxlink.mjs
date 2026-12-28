// 真浏览器 + 真 relay（Awen 的话由脚本代说）：收件箱条目和它转出去的查询 / 事项连起来（relay/src/inboxlink.ts）。
// 查询转事项、做完自动结、结果消息带卡片；转给已有事项转过去就结。截图 out/iblink-*.png。用法（仓库根目录）：node relay/test/ui-inboxlink.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-iblink-'));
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

  // 1. 分享进来 → 只读查询 → 查不完自动转成事项 → 做完 → 结果回聊天带着收件箱卡片、那条自己结了
  const a = await share('产品群聊天记录.zip，帮我看看都说了什么');
  now(); let r = await next(/收件箱新来的/);
  let q = await call(r.roundId, 'quick_query', { question: '读一下聊天记录.zip 里说了什么' });
  check(q.ok && q.data.note.includes(a), '查询没写来源，这一轮只看着一条：自动算它', JSON.stringify(q));
  const qrun = await run();
  await quit(r);
  check((await item(a)).status === 'doing' && !agentMsgs.some((m) => m.t === 'sup_run'), '在查：不用再写去向，也不再催', JSON.stringify(await item(a)));
  await ev(`location.hash = '#/inbox/${a}'; 1`);
  await until(`document.querySelector('.id-a')?.textContent.includes('在查，还没结果')`, '收件箱里写着在查');
  finish(qrun.sessionId, '【需要开事项】要解压，只读查不了\n里面有 3 个文件\n【事项标题】读产品群聊天记录');
  r = await next(/快速查询的结果/);
  const trun = await run();
  check(r.prompt.includes(`来自收件箱：${a}`), '交给 Awen 的结果写明来自哪条');
  await call(r.roundId, 'post_message', { title: '压缩包得解压，转成事项接着读' }); await quit(r);
  let x = await item(a);
  check(x.status === 'doing' && x.outcomes.at(-1).kind === 'task' && !x.outcomes.at(-1).handed, '转成事项：还在办', JSON.stringify(x.outcomes));
  finish(trun.sessionId, '读完了：群里定了三件事，周五前改完首页。', { status: 'done', text: '群里定了三件事，周五前改完首页', goalDone: true });
  r = await next(/事项交回给你的结果/);
  check(r.prompt.includes(`来自收件箱：${a}`), '事项结果也写明来自哪条');
  await call(r.roundId, 'post_message', { title: '聊天记录读完了：群里定了三件事', detail: '周五前改完首页，其余两件下周排。' }); await quit(r);
  const last = supMsgs().at(-1);
  check(last.inboxCards?.[0]?.id === a && !last.replyTo, '她没写 inbox，结果消息自动带着那条的卡片', JSON.stringify(last));
  await sleep(1200);
  x = await item(a);
  check(x.status === 'done' && /三件事/.test(x.outcomes.at(-1).text), '事项做完，那条自己结了，去向写好', JSON.stringify([x.status, x.outcomes]));
  await ev(`location.hash = '#/'; 1`);
  await until(`[...document.querySelectorAll('.icc-r')].at(-1)?.textContent.includes('办好了')`, '聊天里的卡片：标题 + 办好了');
  await ev(`[...document.querySelectorAll('.icc-r')].at(-1).scrollIntoView({ block: 'center' }); 1`); await sleep(300);
  check(await ev(`document.documentElement.scrollWidth <= 390`), '390 宽不溢出');
  await shot('out/iblink-phone-chat.png');
  await ev(`[...document.querySelectorAll('.icc-r')].at(-1).click(); 1`);
  await until(`location.hash === '#/inbox/${a}' && !!document.querySelector('.tr')`, '点卡片到了那一条');
  await sleep(400); await shot('out/iblink-phone-item.png');

  // 2. 早就有一件事项；分享进来的转给它 → 转过去就结，那件事还开着
  say('把吉祥物动画做出来');
  r = await next(/吉祥物动画/);
  const old = await call(r.roundId, 'create_task', { title: '吉祥物动画', text: '把吉祥物动画做出来', project: 'errand' });
  const orun = await run();
  await call(r.roundId, 'post_message', { title: '开了' }); await quit(r);
  sev(orun.sessionId, { kind: 'status', state: 'running' });
  const T0 = tasksNow().find((t) => t.id === old.data.taskId);
  const b = await share('参考视频：耳朵要抖一下');
  await ev(`location.hash = '#/inbox/${b}'; 1`);
  say('转给吉祥物动画那件', b);
  r = await next(/耳朵要抖一下/);
  const rel = await call(r.roundId, 'relay_to_task', { taskId: old.data.taskId, text: '参考视频：耳朵要抖一下', relation: 'supplement' });
  check(rel.ok && rel.data.delivered === true, '转到了', JSON.stringify(rel));
  await call(r.roundId, 'post_message', { title: '转过去了', inbox: [b], tasks: [old.data.taskId] }); await quit(r);
  x = await item(b);
  check(x.status === 'done' && x.outcomes.at(-1).handed && x.outcomes.at(-1).refNo === T0.no, '转给已有事项：转过去就算办完', JSON.stringify(x));
  check(tasksNow().find((t) => t.id === old.data.taskId).status !== 'closed', '那件事还开着');
  await until(`document.querySelector('.id-a a[href="#/t/${old.data.taskId}"]')?.textContent.includes('已转给 #${T0.no}')`, '收件箱里写“已转给 #N”，能点过去');
  await sleep(300); await shot('out/iblink-phone-handed.png');

  // 3. 她只写了去向（mark_inbox task）：早就有的一样算结
  const c = await share('配色再亮一点');
  now(); r = await next(/配色再亮一点/);
  await call(r.roundId, 'mark_inbox', { id: c, outcome: 'task', ref: String(T0.no), text: '归到动画那件' }); await quit(r);
  check((await item(c)).status === 'done', '只写去向指到已有事项，也算办完', JSON.stringify(await item(c)));

  // 4. 专门开的新事项 → 你自己关掉，也跟着结；写了不存在的 id 退回
  const d = await share('把导出按钮挪到右上角');
  say('开个事项办', d);
  r = await next(/导出按钮挪到右上角/);
  const nt = await call(r.roundId, 'create_task', { title: '导出按钮挪位置', text: '导出按钮挪到右上角', project: 'errand' });
  const nrun = await run();
  const wrong = await call(r.roundId, 'post_message', { title: '开好了', inbox: ['ibxxx'] });
  check(!wrong.ok && /不存在/.test(wrong.error), '写错 id 退回，消息没发');
  await call(r.roundId, 'mark_inbox', { id: d, outcome: 'task', ref: nt.data.taskId, text: '开了事项' });
  await call(r.roundId, 'post_message', { title: '开好了', handled: [] }); await quit(r);
  check((await item(d)).status === 'doing', '专门开的：那件事没做完就还在办', JSON.stringify(await item(d)));
  finish(nrun.sessionId, '挪好了，已上线。', { status: 'done', text: '导出按钮挪到右上角，已上线', goalDone: true });
  const t0 = Date.now(); while ((await item(d)).status !== 'done' && Date.now() - t0 < 8000) await sleep(200);
  x = await item(d);
  check(x.status === 'done' && /已上线/.test(x.outcomes.at(-1).text), '做完了自动结，没叫 Awen 回来标', JSON.stringify([x.status, x.outcomes]));
  check(supMsgs().some((m) => m.result === nt.data.taskId && m.inboxCards?.[0]?.id === d), '系统发的结果卡片也带着那条');

  // 5. 电脑端、暗色
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await ev(`location.hash = '#/'; 1`); await cmd('Page.reload'); await sleep(2500); await shot('out/iblink-desk-chat.png');
  await ev(`[...document.querySelectorAll('.icc-r')].at(-1).click(); 1`);
  await until(`location.hash.startsWith('#/inbox/ib') && !!document.querySelector('#ib-detail .id-t')`, '电脑端点卡片到那一条'); await sleep(400); await shot('out/iblink-desk-item.png');
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await ev(`location.hash = '#/'; 1`); await sleep(1200); await shot('out/iblink-desk-dark.png');
  check(!errs.length, '没有 JS 报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agent.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
