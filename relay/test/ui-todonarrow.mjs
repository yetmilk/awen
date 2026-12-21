// 真浏览器 + relay：电脑端开着右侧事项分栏时的待办页（12-21 用户实测：开分栏后主区只剩 360–600 宽，周视图还硬塞 6 列，卡片文字被压成单字竖排；顶栏按钮把输入框挤没，「添加」竖排还和按钮叠在一起）。
// 1. 电脑宽度打开「待办 / 备忘录」+ 右侧事项分栏；拖分栏条把主区拖窄（~400）→ 自动换成按天分组的纵向列表（一列），拖宽（≥900）→ 6 列周看板，再拖回窄 → 又是列表，全程不刷新；
// 2. 每个宽度：顶栏输入框、「添加」、两个按钮互不重叠，「添加」一行不断字，主区没有横向溢出，卡片里的东西不出卡片；
// 3. 拖来拖去输入框里打了一半的字还在、页面没报错。
// 截图：out/todonarrow-*.png。用法（仓库根目录）：node relay/test/ui-todonarrow.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-todonarrow-'));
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
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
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
const cmsgs = [];
web.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; wsend({ ...m, reqId }); for (let i = 0; i < 150; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what); return false; };
const ymd = (dayAdd) => { const n = new Date(Date.now() + 8 * 3600_000 + dayAdd * 864e5); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`; };

// 用真鼠标拖分栏条，把主区（#view）拖到大约 target 宽
async function dragViewTo(target) {
  const s = await ev(`(() => { const h = document.querySelector('.splitter[data-split="tp"]'); if (!h || getComputedStyle(h).display === "none") return null; const r = h.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, vw: document.getElementById('view').getBoundingClientRect().width }; })()`);
  if (!s) throw new Error('找不到右侧分栏的分隔条');
  const x1 = s.x + (target - s.vw);
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.x, y: s.y });
  await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: s.x, y: s.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) {
    await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.x + ((x1 - s.x) * i) / 12, y: s.y, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: s.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(250);
  return ev(`Math.round(document.getElementById('view').getBoundingClientRect().width)`);
}

// 当前排版的体检：几列、顶栏重叠、「添加」断行、横向溢出、卡片出框
const layoutJs = `(() => {
  const R = (el) => el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const out = [];
  const view = document.getElementById('view'), page = document.getElementById('td-page'), week = document.querySelector('.td-week');
  const cols = week ? getComputedStyle(week).gridTemplateColumns.split(' ').filter(Boolean).length : 0;
  const qa = document.querySelector('.td-top .td-qadd'), go = document.querySelector('.td-top .td-qgo'), inp = document.getElementById('td-qa');
  const btns = [...document.querySelectorAll('.td-top .td-hbtns .td-b')];
  const lh = parseFloat(getComputedStyle(go).lineHeight) || 20;
  if (R(go).height > lh * 1.6 + 14) out.push('添加按钮断行:' + Math.round(R(go).height));
  if (R(go).width < R(go).height) out.push('添加按钮比高还窄');
  if (R(inp).width < 120) out.push('输入框太窄:' + Math.round(R(inp).width));
  for (const b of btns) {
    if (hit(R(b), R(qa))) out.push('按钮压住输入框:' + b.textContent);
    if (R(b).height > 40) out.push('按钮断行:' + b.textContent);
  }
  if (btns.length === 2 && hit(R(btns[0]), R(btns[1]))) out.push('两个按钮叠在一起');
  const vr = R(view);
  for (const el of [qa, go, ...btns]) if (R(el).right > vr.right + 0.5 || R(el).left < vr.left - 0.5) out.push('顶栏出了主区:' + (el.className));
  if (page.scrollWidth > page.clientWidth + 1) out.push('主区横向溢出:' + (page.scrollWidth - page.clientWidth));
  if (view.scrollWidth > view.clientWidth + 1) out.push('#view 横向溢出:' + (view.scrollWidth - view.clientWidth));
  if (week && week.scrollWidth > week.clientWidth + 1) out.push('周视图横向滚:' + (week.scrollWidth - week.clientWidth));
  for (const c of document.querySelectorAll('.td-week .td-card')) {
    const r = R(c);
    if (r.right > vr.right + 0.5) out.push('卡片出了主区');
    for (const k of c.querySelectorAll('*')) { const b = R(k); if (b.width && b.right > r.right + 0.5) out.push('出卡片:' + (k.className || k.tagName)); }
    const tt = c.querySelector('.td-tt'); if (tt && R(tt).width < 60) out.push('卡片标题被挤窄:' + Math.round(R(tt).width));
  }
  return { cols, view: Math.round(vr.width), out, topRows: new Set([R(qa).top, ...btns.map((b) => R(b).top)].map((t) => Math.round(t / 10))).size };
})()`;

try {
  wsend({ t: 'sup_send', text: '记一下这周的事' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const mk = async (a) => (await call(r1.roundId, 'add_todo', a)).data.todo.id;
  const ids = [];
  ids.push(await mk({ title: '对齐 3.2 发版的工单范围', lane: 'other', who: 'wake、舟舟舟zz' }));
  ids.push(await mk({ title: '音效外包报价和合同', lane: 'other', who: 'xyz、舟舟舟zz、沈一梵' }));
  ids.push(await mk({ title: '周会前把排期表过一遍', who: 'wake、Yetmilk、刘文韬、陈国梁', project: 'mygame' }));
  ids.push(await mk({ title: 'SuperLongTitleWithoutAnySpacesSuperLongTitleWithoutAnySpaces', lane: 'me' }));
  ids.push(await mk({ title: '催一下官网首页的图', lane: 'ai' }));
  ids.push(await mk({ title: '把评审意见整理成清单发群里', lane: 'ok' }));
  const pl = await call(r1.roundId, 'plan_todos', { items: ids.map((id, i) => ({ id, day: ymd(i % 4), order: i })), capacity: 5 });
  check(pl.ok, 'plan_todos 排好', JSON.stringify(pl));
  done(r1.roundId);
  const c = await creply({ t: 'task_create', title: '修支付回调', text: '修支付回调', projectId: 'mac/p1', machineId: 'mac' });
  const tid = (c.data?.task ?? c.task)?.id;
  check(!!tid, '建好一个事项（给右侧分栏开）', JSON.stringify(c).slice(0, 200));
  await sleep(300);

  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1680, height: 900, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('rc_w_tp'); localStorage.removeItem('rc_tp_wide'); location.hash = '#/todo~/t/${tid}'; location.reload(); 1`);
  await sleep(2200);
  await until(`document.body.classList.contains('has-panel') && !!document.querySelector('#tpanel iframe') && route().name === 'todo' && !!document.querySelector('.td-week [data-td-row]')`, '待办页 + 右侧事项分栏都开着');
  check(await ev(`!!document.querySelector('.td-root.desk')`), '还是电脑端待办（不是手机版放大）');
  // 打一半的字：拖来拖去都不能丢
  await ev(`(() => { const i = document.getElementById('td-qa'); i.focus(); i.value = '周五前把发版说明写好'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  const rootEl = await ev(`(window.__tdRoot = document.getElementById('td-root'), 1)`);

  const steps = [
    ['窄（~400）', 400, 'list'],
    ['最窄（360）', 300, 'list'],
    ['中等（~640）', 640, 'list'],
    ['宽（≥900）', 1000, 'week'],
    ['拖回窄（~480）', 480, 'list'],
  ];
  for (const [name, target, want] of steps) {
    const vw = await dragViewTo(target);
    const L = await ev(layoutJs);
    if (want === 'week') check(L.view >= 900 && L.cols === 6, `${name}：主区 ${L.view}px → 6 列周看板`, JSON.stringify(L));
    else check(L.view < 900 && L.cols === 1, `${name}：主区 ${L.view}px → 按天分组的纵向列表（1 列）`, JSON.stringify(L));
    if (target === 300) check(L.view >= 359 && L.view <= 362, '拖到底主区停在 360', String(vw));
    check(L.out.length === 0, `${name}：顶栏不重叠、「添加」不断行、没有横向溢出、卡片不出框`, JSON.stringify(L.out));
    if (L.view < 600) check(L.topRows >= 2, `${name}：顶栏折成两行（输入框一行、按钮一行）`, JSON.stringify(L));
    check(await ev(`document.getElementById('td-qa')?.value === '周五前把发版说明写好'`), `${name}：输入框里打了一半的字还在`);
    await shot(`out/todonarrow-${target}.png`);
  }
  check(await ev(`window.__tdRoot === document.getElementById('td-root')`), '整个过程没重画整页（实时切，不是刷新）');
  // 窄的时候每天的标题都在、按天顺序往下排
  const heads = await ev(`[...document.querySelectorAll('.td-week .td-dh')].map((h) => [h.textContent.trim(), Math.round(h.getBoundingClientRect().top)])`);
  check(heads.length === 6 && heads.every((h, i) => !i || h[1] > heads[i - 1][1]), '纵向列表：6 组（5 天 + 以后）从上往下排', JSON.stringify(heads));
  // 窄的时候点卡片开详情，详情栏不超出主区
  await ev(`document.querySelector('.td-week [data-td-open]').click(); 1`);
  await until(`document.querySelector('.td-detail.on')`, '点卡片开出详情');
  await sleep(400);
  check(await ev(`(() => { const d = document.querySelector('.td-detail.on').getBoundingClientRect(), v = document.getElementById('view').getBoundingClientRect(); return d.left >= v.left - 0.5 && d.right <= v.right + 0.5; })()`), '窄主区里详情栏不超出主区');
  await shot('out/todonarrow-detail.png');
  check(errs.length === 0, '页面没有报错', errs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
}
chrome.kill(); relay.kill();
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
