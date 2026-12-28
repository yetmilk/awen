// 真 relay + 真浏览器（临时数据目录、随机端口）：收件箱彻底删除（relay/src/inboxdelete.ts）。
// 1. 手机：点开一条 → 右上角删除 → 先问一句 → 列表、归档、接口、盘上都没有；附件打不开；聊天里的卡片摘掉；为它挂的待你处理撤掉；
// 2. Awen 的 delete_inbox：按 id、按来源（含归档）；只有外部消息的那一轮用不了；来源原样重推不会又冒出来；
// 3. 电脑：悬停删、归档栏“全删除”。
// 截图：out/inboxdel-*.png。用法（仓库根目录）：node relay/test/ui-inboxdel.mjs relay


import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-inboxdel-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '60000', INBOX_EXT_QUIET_MS: '1500', INBOX_EXT_MAX_MS: '3000', INBOX_TICK_MS: '300' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'errand', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inbox', 'upload'] }));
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

const hook = async (token, body, { type = 'application/json', q = '' } = {}) => {
  const r = await fetch(`${base}/api/inbox/hook${q}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...(type ? { 'content-type': type } : {}) }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  return { status: r.status, retry: r.headers.get('retry-after'), ...(await r.json()) };
};
const items = async () => (await wcall({ t: 'inbox', op: 'list' })).items;
const item = async (id) => (await items()).find((x) => x.id === id);
const newTok = async (name) => { const r = await wcall({ t: 'inbox', op: 'token_create', name }); return { token: r.token, id: r.tokens.find((t) => t.name === name && !t.revokedAt).id }; };
const round = () => waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen 看收件箱的那一轮');
const uasks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? [];
const files = () => { const d = path.join(data, 'inbox', 'files'); return fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).filter((f) => /-\w{8}-/.test(f)) : []; };
const disk = () => fs.readdirSync(data, { recursive: true }).filter((f) => /\.(json|jsonl)$/.test(f)).filter((f) => fs.readFileSync(path.join(data, f), 'utf8').includes('机密甲'));

try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  let dialog = null, answer = true;
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Page.javascriptDialogOpening') { dialog = m.params.message; cmd('Page.handleJavaScriptDialog', { accept: answer }); } });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  const A = await newTok('订单系统'), B = await newTok('每日构建');
  const first = { key: '1', title: '机密甲：登录页打不开', text: '点登录没反应', from: '小林', files: [{ name: 'shot.png', mime: 'image/png', data: PNG }] };
  const a = (await hook(A.token, first)).id;
  const r1 = await round();
  const ask = await call(r1.roundId, 'ask_user', { title: '登录页要不要修', kind: 'decision', options: ['修', '不修'] });
  const askId = ask.data?.id ?? ask.data?.ask?.id;
  await call(r1.roundId, 'mark_inbox', { id: a, outcome: 'ask', ref: askId, text: '挂了待你处理' });
  await call(r1.roundId, 'post_message', { title: '有人说登录打不开', inbox: [a] });
  const no = await call(r1.roundId, 'delete_inbox', { ids: [a] });
  check(!no.ok && /用不了/.test(no.error), '只有外部消息的那一轮：删不了', JSON.stringify(no));
  done(r1.roundId);
  await until(`!!document.querySelector('.icc-r[data-ib-open="${a}"]')`, '聊天里有这条的卡片');
  check(uasks().some((x) => x.id === askId) && files().length === 1 && disk().length > 0, '删之前：卡挂着、附件和原文在盘上', JSON.stringify([files(), disk()]));

  // 1. 手机
  await ev(`location.hash = '#/inbox'; 1`);
  await until(`!!document.querySelector('.ir[data-ib-open="${a}"]')`, '列表里有');
  await click(`.ir[data-ib-open="${a}"]`);
  await until(`!!document.querySelector('header [data-ib-del="${a}"]')`, '点开：右上角有删除');
  await sleep(500); await shot('out/inboxdel-phone.png');
  check(await ev(`document.documentElement.scrollWidth <= 390`), '390 宽不溢出');
  answer = false; await click(`[data-ib-del="${a}"]`); await sleep(400);
  check(/彻底删除/.test(dialog) && !!(await item(a)), '先问一句；点取消不删', dialog);
  answer = true; await click(`[data-ib-del="${a}"]`);
  await until(`location.hash === '#/inbox' && !document.querySelector('[data-ib-open="${a}"]')`, '删完回到列表，那条没了');
  await sleep(400);
  check(!(await item(a)) && !files().length, '接口里没有，附件文件没了', JSON.stringify(files()));
  check(!uasks().some((x) => x.id === askId), '为它挂的待你处理撤了');
  check((await fetch(`${base}/api/inbox/file?id=${a}&n=0&token=${login.token}`)).status === 404, '附件地址打不开了');
  await ev(`location.hash = '#/'; 1`); await sleep(800);
  check(await ev(`!document.querySelector('.icc-r[data-ib-open="${a}"]') && document.body.textContent.includes('有人说登录打不开')`), '开着的聊天：卡片摘掉，Awen 的话还在');
  await ev(`location.reload(); 1`); await sleep(2200);
  check(await ev(`!document.querySelector('.icc') && document.body.textContent.includes('有人说登录打不开')`), '刷新后也没有');
  await sleep(1500); // 等会话表落盘
  check(!disk().length, '盘上哪都没有原文了', disk().join());
  const re = await hook(A.token, first);
  check(re.result === 'duplicate' && !(await items()).length, '来源原样重推：不会又冒出来', JSON.stringify(re));

  // 2. Awen 的工具
  await wcall({ t: 'inbox', op: 'token_quiet', id: A.id, quiet: true }); await wcall({ t: 'inbox', op: 'token_quiet', id: B.id, quiet: true });
  const ids = []; for (const k of ['a', 'b', 'c']) ids.push((await hook(A.token, { key: k, title: `订单 ${k}`, text: `第 ${k} 单要核对` })).id);
  const keep = []; for (const k of ['x', 'y', 'z']) keep.push((await hook(B.token, { key: k, title: `构建 ${k}`, text: '构建通过' })).id);
  await wcall({ t: 'inbox', op: 'archive_many', ids: [ids[0], ids[1]] });
  web.send(JSON.stringify({ t: 'sup_send', text: '把订单系统的都删了' }));
  const r2 = await round();
  const one = await call(r2.roundId, 'delete_inbox', { ids: [ids[2]] });
  check(one.ok && one.data.count === 1, 'Awen 按 id 删', JSON.stringify(one));
  const src = await call(r2.roundId, 'delete_inbox', { source: '订单系统' });
  const l = await call(r2.roundId, 'list_inbox', { status: 'all' }), ar = await call(r2.roundId, 'list_inbox', { status: 'arch' });
  check(src.data?.count === 2 && l.data.items.length === 3 && !ar.data.items.length && l.data.items.every((x) => keep.includes(x.id)), 'Awen 按来源删：归档的也删，别的来源不动', JSON.stringify([src, l.data.items.map((x) => x.id)]));
  done(r2.roundId);

  // 3. 电脑
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/inbox'; location.reload(); 1`); await sleep(2200);
  await until(`!!document.querySelector('.ir [data-ib-del="${keep[2]}"]')`, '电脑：列表里每条能删');
  const box = JSON.parse(await ev(`(() => { const r = document.querySelector('.ir[data-ib-open="${keep[1]}"]').getBoundingClientRect(); return JSON.stringify([r.x + 80, r.y + 20]); })()`));
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box[0], y: box[1] }); await sleep(300);
  await shot('out/inboxdel-desk.png');
  await click(`.ir [data-ib-del="${keep[2]}"]`); await sleep(500);
  check((await items()).length === 2, '电脑列表里删一条');
  await wcall({ t: 'inbox', op: 'archive_many', ids: keep.slice(0, 2) });
  await click('[data-ib-src="x:每日构建"]'); await sleep(200); await click('[data-ib-tab="arch"]');
  await until(`!!document.querySelector('[data-ib-delall]')`, '归档栏：选了来源有“全删除”');
  await sleep(300); await shot('out/inboxdel-desk-arch.png');
  await click('[data-ib-delall]'); await sleep(600);
  check(/2 条/.test(dialog) && !(await items()).length, '全删除：问清几条再删', dialog);
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); agent.close();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
