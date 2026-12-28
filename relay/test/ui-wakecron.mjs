// 真浏览器 + relay：自动唤醒的 cron 周期（relay/src/cron.ts、todowake.ts、wakeboard.ts、relay/public/wakes.js）。
// 电脑端用假的（工具调用由测试代 Awen 发），真模型端到端见 e2e-wakecron-real.mjs。
// 1. set_wake 的 cron：每周一 18:00、工作日 09:30、每月 1 号 10:00、每 2 小时；太密的、和 daily 一起写的报错；就是每天的存成 daily；
// 2. list_wakes 带 cron、人话周期、下一次；同一个 id 从 daily 改成 cron；
// 3. 电脑 / 手机：设置 › 自动唤醒「定期」一组显示人话周期和下次时间，不横向溢出；待办页弹窗也显示；
// 截图：out/wakecron-*.png。用法（仓库根目录）：node relay/test/ui-wakecron.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-wakecron-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300', TODO_EVENT_DELAY_MS: '600' };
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
  wsend({ t: 'sup_send', text: '帮我挂上几个定时' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const R = r1.roundId;
  const mon = await call(R, 'set_wake', { cron: '0 18 * * 1', note: '每周一 18:00 提醒写周报' });
  const wd = await call(R, 'set_wake', { cron: '30 9 * * 1-5', kind: 'todo', note: '工作日 9:30 过一遍待办' });
  const m1 = await call(R, 'set_wake', { cron: '0 10 1 * *', note: '每月 1 号 10:00 对一下账单' });
  const h2 = await call(R, 'set_wake', { cron: '0 */2 * * *', note: '每 2 小时看一眼构建' });
  check(mon.ok && mon.data.wake.cron === '0 18 * * 1' && mon.data.wake.repeat === '每周一 18:00' && /^\d{4}-\d{2}-\d{2} 周一 18:00$/.test(mon.data.wake.next), 'set_wake cron：回周期人话和下一次', JSON.stringify(mon));
  check(wd.data.wake.repeat === '工作日 09:30' && m1.data.wake.repeat === '每月 1 号 10:00' && h2.data.wake.repeat === '每 2 小时', '工作日 / 每月 1 号 / 每 2 小时 翻成人话', JSON.stringify([wd, m1, h2].map((x) => x.data?.wake?.repeat)));
  const tooFast = await call(R, 'set_wake', { cron: '*/5 * * * *', note: 'x' });
  check(!tooFast.ok && /至少隔 30 分钟/.test(tooFast.error), '太密的 cron 报错', JSON.stringify(tooFast));
  const both = await call(R, 'set_wake', { cron: '0 18 * * 1', daily: '09:00', note: 'x' });
  check(!both.ok && /只能写一个/.test(both.error), 'cron 和 daily 一起写报错');
  const bad5 = await call(R, 'set_wake', { cron: '0 18 * *', note: 'x' });
  check(!bad5.ok && /5 段/.test(bad5.error), '不是 5 段报错');
  const asDaily = await call(R, 'set_wake', { cron: '0 8 * * *', note: '每天 8 点' });
  check(asDaily.data.wake.daily === '08:00' && !asDaily.data.wake.cron, '就是每天的 cron 存成 daily');
  await call(R, 'cancel_wake', { id: asDaily.data.wake.id });
  // 同一个 id 从每天改成每周
  const old = await call(R, 'set_wake', { daily: '20:00', note: '每晚 20:00 提醒' });
  const sw = await call(R, 'set_wake', { id: old.data.wake.id, cron: '0 18 * * 1', note: '改成每周一 18:00 提醒' });
  check(sw.ok && sw.data.wake.id === old.data.wake.id && sw.data.wake.repeat === '每周一 18:00' && !sw.data.wake.daily, '同一个 id 从 daily 改成 cron', JSON.stringify(sw));
  const lw = await call(R, 'list_wakes', {});
  check(lw.data.wakes.length === 5 && lw.data.wakes.filter((w) => w.cron).every((w) => w.repeat && w.next), 'list_wakes：cron 的带人话和下一次', JSON.stringify(lw));
  done(R);
  await sleep(500);
  const mw = lastMeta().wakes ?? [];
  check(mw.length === 5 && mw.find((w) => w.cron === '30 9 * * 1-5')?.repeat === '工作日 09:30' && mw.every((w) => !w.cron || w.next > Date.now()), '待办页 meta.wakes 带人话和下一次', JSON.stringify(mw));
  const l0 = await wreq({ t: 'wakes', op: 'list' });
  check(l0.ok && l0.data.wakes.length === 5 && l0.data.wakes.filter((w) => w.cron).length === 5 && l0.data.wakes.every((w) => w.next), '网页列表：5 个都是 cron，带下一次', JSON.stringify(l0));

  // 电脑
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/wakes'; location.reload(); 1`);
  await sleep(2200);
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 5`, '电脑：列出 5 个');
  const txt = await ev(`document.querySelector('#wk-body').innerText`);
  check(/定期\s*5 个/.test(txt), '电脑：「定期」一组', txt);
  check(await ev(`(() => { const r = document.querySelector('.wk-row[data-wk="w:${mon.data.wake.id}"]'); return r && r.querySelector('.wk-when').innerText.replace(/\\s+/g, ' ').trim() === '18:00 每周一' && /下次 .*18:00/.test(r.innerText); })()`), '电脑：每周一 18:00 左边是钟点和“每周一”，下面写下次', await ev(`document.querySelector('.wk-row[data-wk="w:${mon.data.wake.id}"]')?.innerText`));
  check(await ev(`(() => { const r = document.querySelector('.wk-row[data-wk="w:${h2.data.wake.id}"]'); return r && r.querySelector('.wk-when').innerText.includes('定期') && r.innerText.includes('每 2 小时') && /下次/.test(r.innerText); })()`), '电脑：每 2 小时 写“定期”和人话周期');
  check(txt.includes('工作日') && txt.includes('09:30') && txt.includes('每月 1 号') && txt.includes('10:00'), '电脑：工作日 09:30、每月 1 号 10:00');
  await sleep(300);
  await shot('out/wakecron-desk.png');
  // 删的确认文字写周期
  await click(`[data-wk-del="w:${mon.data.wake.id}"]`);
  await until(`!!document.querySelector('dialog.sheet[open]')`, '电脑：删除确认');
  check(await ev(`document.querySelector('dialog.sheet[open]').innerText.includes('以后每周一 18:00 不会再叫 Awen')`), '电脑：删除确认写“以后每周一 18:00 不会再叫”', await ev(`document.querySelector('dialog.sheet[open]')?.innerText`));
  await ev(`document.querySelector('dialog.sheet[open]').close(); 1`);
  // 待办页弹窗
  await ev(`location.hash = '#/todo'; 1`);
  await sleep(800);
  await click('[data-td-wakes]');
  await until(`document.getElementById('td-layer')?.classList.contains('on')`, '待办弹窗打开');
  check(await ev(`(() => { const t = document.querySelector('#td-layer').innerText; return t.includes('工作日 09:30') && /下次/.test(t); })()`), '待办弹窗：工作日 09:30 带下次', await ev(`document.querySelector('#td-layer')?.innerText`));
  await sleep(300);
  await shot('out/wakecron-desk-todolayer.png');

  // 手机
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/settings/wakes'; location.reload(); 1`);
  await sleep(2200);
  await until(`document.querySelectorAll('.wk-row[data-wk]').length === 5`, '手机：列出 5 个');
  check(await ev(`(() => [...document.querySelectorAll('.wk-row')].every((r) => r.getBoundingClientRect().right <= innerWidth + 1) && document.documentElement.scrollWidth <= innerWidth + 1)()`), '手机：不横向溢出');
  check(await ev(`(() => { const r = document.querySelector('.wk-row[data-wk="w:${wd.data.wake.id}"]'); return r && r.querySelector('.wk-when').innerText.includes('工作日') && /下次/.test(r.innerText); })()`), '手机：工作日 09:30 带下次');
  await sleep(400);
  await shot('out/wakecron-phone.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), '手机 360 宽：不横向溢出');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
