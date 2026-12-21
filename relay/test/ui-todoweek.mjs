// 真浏览器 + relay：电脑端待办周视图的排版（12-21 用户实测：人名多时“等别人 · 人名”胶囊、负责人行顶出卡片右边；顶上星期 / 日期列头被裁只露半截）。
// 1. 列和卡片不横向溢出：卡片里每个元素都在卡片里面，周视图本身没有横向滚动条（1280 / 1024 两个宽度、开着详情栏也一样）；
// 2. 人名超过 2 个：胶囊缩成“等别人 · xyz 等 3 人”，悬停（title）是完整名单；负责人行单行省略、title 带全名；
// 3. 列头（今天 / 周二…）完整露出：页面滚到顶、滚下去再滚回来都完整，不被顶栏盖住；
// 4. 手机：日期条 + 当天列表，胶囊同样不出框。
// 截图：out/todoweek-*.png。用法（仓库根目录）：node relay/test/ui-todoweek.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-todoweek-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300', TODO_EVENT_DELAY_MS: '600' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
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
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const ymd = (dayAdd) => { const n = new Date(Date.now() + 8 * 3600_000 + dayAdd * 864e5); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`; };

// 卡片里有元素超出卡片右边（或周视图有横向滚动条）：列出来
const overflowJs = `(() => {
  const out = [];
  for (const c of document.querySelectorAll('.td-week .td-card, .td-list .td-row')) {
    const r = c.getBoundingClientRect();
    for (const k of c.querySelectorAll('*')) { const b = k.getBoundingClientRect(); if (b.width && b.right > r.right + 0.5) out.push((k.className || k.tagName) + ':' + Math.round(b.right - r.right)); }
  }
  for (const d of document.querySelectorAll('.td-week .td-dayc')) { const r = d.getBoundingClientRect(); for (const c of d.querySelectorAll('.td-card')) { const b = c.getBoundingClientRect(); if (b.right > r.right + 0.5) out.push('card-out-of-col:' + Math.round(b.right - r.right)); } }
  const w = document.querySelector('.td-week'); if (w && w.scrollWidth > w.clientWidth + 1) out.push('week-hscroll:' + (w.scrollWidth - w.clientWidth));
  return out;
})()`;
// 列头完整露出：在页面滚动区里、不被顶栏盖住、文字没被裁
const headJs = `(() => {
  const pg = document.getElementById('td-page').getBoundingClientRect();
  const bar = document.querySelector('.td-root .bar')?.getBoundingClientRect();
  const out = [];
  for (const h of document.querySelectorAll('.td-week .td-dh')) {
    const b = h.getBoundingClientRect();
    if (b.top >= pg.bottom) continue; // 主区窄（如 1100 宽窗口）时是按天的纵向列表，屏幕下面的那几天不在视野里
    if (b.height < 14) out.push('矮:' + h.textContent + ':' + b.height);
    if (b.top < pg.top - 0.5) out.push('出了滚动区:' + h.textContent);
    if (bar && b.top < bar.bottom - 0.5) out.push('被顶栏盖:' + h.textContent);
    const x = b.left + 8, y = b.top + b.height / 2, el = document.elementFromPoint(x, y);
    if (!el || !h.contains(el)) out.push('被盖住:' + h.textContent + '<-' + (el?.className || el?.tagName));
  }
  return out;
})()`;

try {
  // 用 Awen 的工具记一批人名很多的待办，排进这 5 天
  wsend({ t: 'sup_send', text: '例会记一下' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const mk = async (a) => (await call(r1.roundId, 'add_todo', a)).data.todo.id;
  const A = await mk({ title: '对齐 3.2 发版的工单范围', lane: 'other', who: 'wake、舟舟舟zz' });
  const B = await mk({ title: '音效外包报价和合同', lane: 'other', who: 'xyz、舟舟舟zz、沈一梵' });
  const Cc = await mk({ title: '周会前把排期表过一遍', who: 'wake、Yetmilk、刘文韬、陈国梁', project: 'mygame' });
  const D = await mk({ title: 'SuperLongTitleWithoutAnySpacesSuperLongTitleWithoutAnySpaces', lane: 'me' });
  const E = await mk({ title: '催一下官网首页的图', lane: 'other', who: '一个名字特别特别特别长的外包同学' });
  const F = await mk({ title: '没排上的那条', lane: 'other', who: 'a、b、c、d、e' });
  const pl = await call(r1.roundId, 'plan_todos', { items: [{ id: A, day: ymd(0), order: 0 }, { id: B, day: ymd(1), order: 0 }, { id: Cc, day: ymd(2), order: 0 }, { id: D, day: ymd(3), order: 0 }, { id: E, day: ymd(3), order: 1 }], capacity: 5 });
  check(pl.ok, 'plan_todos 排好', JSON.stringify(pl));
  const more = [];
  for (let i = 0; i < 6; i++) more.push(await mk({ title: `周四要过的第 ${i + 1} 件：把评审意见整理成清单发群里`, lane: i % 2 ? 'ai' : 'ok' }));
  check((await call(r1.roundId, 'plan_todos', { items: more.map((id, i) => ({ id, day: ymd(3), order: 2 + i })) })).ok, '周四再排 6 件（让页面能往下滚）');
  done(r1.roundId);
  await sleep(400);

  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/todo'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.td-week [data-td-row="${B}"]')`, '周视图出来');

  // 胶囊缩略 + title
  const pill = (id) => ev(`(() => { const p = document.querySelector('[data-td-row="${id}"] .td-lane, [data-td-row="${id}"] .td-who'); return p && { t: p.textContent, title: p.getAttribute('title') || '' }; })()`);
  const pa = await pill(A), pb = await pill(B), pc = await pill(Cc), pf = await pill(F);
  check(pa?.t === '等别人 · wake、舟舟舟zz', '两个人名：照常全显示', JSON.stringify(pa));
  check(pb?.t === '等别人 · xyz 等 3 人' && pb.title.includes('xyz、舟舟舟zz、沈一梵'), '三个人名：缩成“等别人 · xyz 等 3 人”，悬停看全名单', JSON.stringify(pb));
  check(pf?.t === '等别人 · a 等 5 人', '五个人名：等 5 人', JSON.stringify(pf));
  check(/wake 等 4 人 负责$/.test(pc?.t ?? '') && pc.title.includes('wake、Yetmilk、刘文韬、陈国梁'), '负责人行：缩略 + 悬停全名', JSON.stringify(pc));

  for (const [w, h, tag] of [[1280, 860, '1280'], [1100, 760, '1100']]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    await ev(`document.getElementById('td-page').scrollTop = 0`);
    await sleep(200);
    const of = await ev(overflowJs);
    check(of && of.length === 0, `${tag}：卡片里没有东西出框、周视图不横向滚`, JSON.stringify(of));
    const hd = await ev(headJs);
    check(hd && hd.length === 0, `${tag}：列头完整露出`, JSON.stringify(hd));
    await shot(`out/todoweek-desk-${tag}.png`);
    // 滚下去再滚回来
    await ev(`document.getElementById('td-page').scrollTop = 400`);
    await sleep(200);
    await ev(`document.getElementById('td-page').scrollTop = 0`);
    await sleep(200);
    check((await ev(headJs))?.length === 0, `${tag}：滚动后回到顶，列头仍完整`);
  }
  // 矮窗口往下滚：列头吸在页面顶上、完整露出；不压住第一张卡片（回到顶时）
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 560, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await ev(`document.getElementById('td-page').scrollTop = 0`);
  await sleep(150);
  check(await ev(`[...document.querySelectorAll('.td-week .td-dayc')].every((c) => { const h = c.querySelector('.td-dh').getBoundingClientRect(), k = c.querySelector('.td-card, .td-empty')?.getBoundingClientRect(); return !k || h.bottom <= k.top + 0.5; })`), '回到顶时列头不压第一张卡片');
  const wk = await ev(`(() => { const p = document.getElementById('td-page'), w = document.querySelector('.td-week'); p.scrollTop = w.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop + 60; return p.scrollTop; })()`);
  await sleep(200);
  const st = await ev(`(() => { const p = document.getElementById('td-page').getBoundingClientRect(); const h = document.querySelector('[data-td-drop="3"] .td-dh').getBoundingClientRect(); return { pt: p.top, ht: h.top, hh: h.height }; })()`);
  check(st && Math.abs(st.ht - st.pt) < 1.5 && st.hh >= 14, '往下滚：列头吸在顶上、整行露出', JSON.stringify({ wk, st }));
  check((await ev(headJs))?.length === 0, '往下滚：列头没被盖', JSON.stringify(await ev(headJs)));
  await shot('out/todoweek-desk-scrolled.png');
  await ev(`document.getElementById('td-page').scrollTop = 0`);
  // 开着详情栏（列更窄）
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await click(`[data-td-row="${B}"] .td-bd`);
  await until(`document.getElementById('td-detail')?.classList.contains('on')`, '详情栏打开');
  await sleep(300);
  const of2 = await ev(overflowJs);
  check(of2 && of2.length === 0, '开着详情栏：卡片不出框', JSON.stringify(of2));
  await shot('out/todoweek-desk-detail.png');
  await click('[data-td-unsel]');

  // 手机
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.td-strip')`, '手机：日期条');
  await click('[data-td-day="1"]');
  await until(`!!document.querySelector('.td-list [data-td-row="${B}"]')`, '手机：明天那条');
  const ofm = await ev(overflowJs);
  check(ofm && ofm.length === 0, '手机：行里没有东西出框', JSON.stringify(ofm));
  check((await ev(`document.documentElement.scrollWidth <= innerWidth`)), '手机：整页不横向滚');
  await shot('out/todoweek-phone.png');
  check(errs.length === 0, '页面没有报错', errs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
}
chrome.kill(); relay.kill();
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
