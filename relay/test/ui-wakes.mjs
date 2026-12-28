// 真浏览器 + relay：设置 › 自动唤醒（12-21 用户选方案 A，稿子 docs/proposals/awen-wakes/；relay/src/wakeboard.ts、relay/public/wakes.js）。
// 电脑端用假的（工具调用由测试代 Awen 发），真模型 + 事项回头看的端到端见 e2e-wakes-real.mjs。
// 1. set_wake 的分类（待办 / 提醒）、list_wakes 带分类；
// 2. 电脑：设置左栏「自动唤醒」、分类筛选、删除（确认 + 撤销）、删待办上的叫醒；
// 3. 待办页弹窗只列待办的，底下“全部唤醒”跳去设置；
// 4. 手机：设置首页「个性化」里一行带个数，进去两层、不横向溢出。
// 截图：out/wakes-*.png。用法（仓库根目录）：node relay/test/ui-wakes.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-wakes-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300', TODO_EVENT_DELAY_MS: '600', TOGETHER_TICK_MS: '600000' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }, { id: 'p2', name: 'demoapp-workflow', path: '/tmp/wf', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const lastTodos = () => [...wmsgs].reverse().find((m) => m.t === 'todos')?.todos;

// 浏览器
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
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);


// 事项上的回头看：网页打开之前放一个没关的事项进去（1 小时后才到点）
const findAdmin = (o) => (o && typeof o === 'object' ? (o.username === 'admin' && o.id ? o.id : Object.values(o).map(findAdmin).find(Boolean)) : undefined);
const ymd = (dayAdd) => { const n = new Date(Date.now() + 8 * 3600_000 + dayAdd * 864e5); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`; };

const lastMeta = () => [...wmsgs].reverse().find((m) => m.t === 'todos')?.meta ?? {};
let wq = 0;
const wreq = (m) => new Promise((resolve) => { const reqId = 'w' + ++wq; const t0 = wmsgs.length; wsend({ ...m, reqId }); const iv = setInterval(() => { const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId); if (r) { clearInterval(iv); resolve(r); } }, 20); });
const sheetPick = async (i) => { await until(`!!document.querySelector('dialog.sheet[open] .sheet-item[data-i="${i}"]')`, '弹出确认'); await sleep(500); return click(`dialog.sheet[open] .sheet-item[data-i="${i}"]`); };
try {
  // 准备：Awen 挂三个定时（健身提醒、9 点看待办、21 点收尾），一条待办上设叫醒，一个事项上的回头看
  wsend({ t: 'sup_send', text: '帮我挂上几个定时' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const s1 = await call(r1.roundId, 'set_wake', { daily: '20:00', note: '每晚 20:00 居家健身提醒（哑铃+哑铃凳+高位下拉）。按三套轮换，一周练3-4次、没练顺延：A 推、B 拉、C 腿+核心。醒来先翻聊天确认上次练了哪套，给用户发轻松提醒并附完整版与5分钟保底版，太累直接让歇着不硬催。' });
  const s2 = await call(r1.roundId, 'set_wake', { daily: '09:00', kind: 'todo', note: '早 9 点例行看待办：排好今天先后，能交给 AI 先跑的直接开事项，在聊天里发今天的安排卡片。' });
  const s3 = await call(r1.roundId, 'set_wake', { daily: '21:00', kind: 'todo', note: '晚 9 点待办收尾：没做完的挪到合适的日子，不用往聊天发消息。' });
  const s4 = await call(r1.roundId, 'set_wake', { daily: '10:00', kind: 'life', note: 'x' });
  check(s1.ok && s1.data.wake.kind === 'other' && s2.data.wake.kind === 'todo', 'set_wake：不写 kind 是提醒，写了 todo 是待办', JSON.stringify([s1, s2]));
  check(!s4.ok && /kind 只能是/.test(s4.error), 'set_wake：kind 写错了报错');
  const lw = await call(r1.roundId, 'list_wakes', {});
  check(lw.data.wakes.every((w) => w.kind), 'list_wakes 带分类');
  const td = await call(r1.roundId, 'add_todo', { title: '[P0-3] 拉何小海开会定狼王 Boss 动作与机制方案', wake: `${ymd(1)} 08:30`, wake_note: '把上次会议纪要和 Boss 方案草稿备好' });
  done(r1.roundId);
  await sleep(500);
  const TD = td.data?.todo?.id;
  check(!!TD && lastMeta().wakes?.length === 3 && lastMeta().wakes.every((w) => w.kind), '待办页拿到 3 个定时，带分类', JSON.stringify(lastMeta()));
  const acc = findAdmin(JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')));
  // 回头看：直接放进事项（下一次读事项时生效：这里用重启前写文件不行，改成通过 wakes 列表核对之后的取消路径——见 e2e-wakes-real.mjs）
  const l0 = await wreq({ t: 'wakes', op: 'list' });
  check(l0.ok && l0.data.wakes.length === 4 && l0.data.wakes[0].daily === '09:00', '网页列表：3 个定时 + 1 个待办叫醒，每天的按钟点排前面', JSON.stringify(l0));

  // 电脑：设置 › 自动唤醒
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('a[href="#/settings/wakes"]')`, '电脑：设置首页有「自动唤醒」');
  await shot('out/wakes-desk-home.png');
  await ev(`location.hash = '#/settings/wakes'; 1`);
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 4`, '电脑：自动唤醒页列出 4 个');
  check(await ev(`document.querySelector('.sg-nav a[aria-current="page"]')?.textContent.includes('自动唤醒')`), '电脑：左边分类里「自动唤醒」高亮');
  check(await ev(`(() => { const t = document.querySelector('#wk-body').textContent; return t.includes('全部4') && t.includes('待办3') && t.includes('提醒1') && t.includes('事项回头看0') && t.includes('有变化时'); })()`), '电脑：分类计数、系统自动的那行', await ev(`document.querySelector('#wk-body')?.textContent`));
  await sleep(300);
  await shot('out/wakes-desk.png');
  await click('[data-wk-filter="other"]');
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 1 && document.querySelector('.wk-row[data-wk]').textContent.includes('居家健身')`, '电脑：筛“提醒”只剩健身提醒');
  check(await ev(`!document.querySelector('.wk-fade')?.textContent.includes('有变化时')`), '电脑：筛“提醒”时不显示待办的系统行');
  // 删健身提醒 → 确认 → 没了 → 撤销 → 回来
  const fitId = 'w:' + s1.data.wake.id;
  await click(`[data-wk-del="${fitId}"]`);
  await sheetPick(0);
  await until(`!document.querySelector('.wk-row[data-wk="${fitId}"]')`, '电脑：确认后健身提醒没了');
  check(!JSON.parse(fs.readFileSync(path.join(data, 'todowakes', acc + '.json'), 'utf8')).wakes.some((w) => w.id === s1.data.wake.id), '存盘里也删了');
  await until(`!!document.querySelector('.toast .toast-act')`, '电脑：出“撤销”');
  await shot('out/wakes-desk-deleted.png');
  await click('.toast .toast-act');
  await until(`!!document.querySelector('.wk-row[data-wk="${fitId}"]')`, '电脑：撤销后健身提醒回来了');
  await click('[data-wk-filter="all"]');
  // 删待办上的叫醒
  await click(`[data-wk-del="t:${TD}"]`);
  await sheetPick(0);
  await until(`!document.querySelector('.wk-row[data-wk="t:${TD}"]')`, '电脑：待办上的叫醒删掉了');
  await sleep(300);
  check(!(lastTodos() ?? []).find((x) => x.id === TD)?.wake, '那条待办上的叫醒清掉了');

  // 待办页弹窗：只列待办的，底下跳去设置
  await ev(`location.hash = '#/todo'; 1`);
  await sleep(800);
  await click('[data-td-wakes]');
  await until(`document.getElementById('td-layer')?.classList.contains('on') && !!document.querySelector('#td-layer .td-wk-more')`, '待办弹窗：底下有“全部唤醒”');
  check(await ev(`(() => { const t = document.querySelector('#td-layer').textContent; return t.includes('早 9 点') && t.includes('晚 9 点') && !t.includes('居家健身') && t.includes('其他定时（1 个'); })()`), '待办弹窗：只列待办的，健身提醒不在里面', await ev(`document.querySelector('#td-layer')?.textContent`));
  await sleep(300);
  await shot('out/wakes-desk-todolayer.png');
  await click('#td-layer .td-wk-more');
  await until(`location.hash === '#/settings/wakes' && !document.getElementById('td-layer')?.classList.contains('on')`, '点“全部唤醒”：跳到设置 › 自动唤醒，弹窗收起');

  // 手机
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/settings'; location.reload(); 1`);
  await sleep(2200);
  await until(`(() => { const a = document.querySelector('a.sg-row[href="#/settings/wakes"]'); return !!a && a.textContent.includes('3 个'); })()`, '手机：设置首页「个性化」里有「自动唤醒 3 个」');
  await sleep(300);
  await shot('out/wakes-phone-home.png');
  await click('a.sg-row[href="#/settings/wakes"]');
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 3`, '手机：自动唤醒页');
  check(await ev(`(() => { const r = document.querySelector('.wk-row[data-wk]').getBoundingClientRect(); return r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`), '手机：不横向溢出');
  await sleep(400);
  await shot('out/wakes-phone.png');
  await ev(`history.back(); 1`);
  await until(`location.hash === '#/settings' || location.hash === '#/settings/'`, '手机：返回到设置首页（两层）');
  check(!/工人|派活/.test(await ev(`document.body.innerText`)), '界面没有“工人”“派活”');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
