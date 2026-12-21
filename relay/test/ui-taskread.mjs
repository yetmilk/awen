// 真浏览器检查（本机 Chrome，无头）：事项的已读 / 未读（public/taskread.js），所有设备同步。
// 事项的会话做完一轮、你还没看 → 左栏那行红点 + 加粗、“全部事项”旁“N 件未读”、手机 ☰ 上红点；
// 别的设备看过了这里跟着消失；打开没看过的会话：上次看之后那一轮前插“以下为新消息”。截图写到 out/taskread-*.png
// 用法（在仓库根目录）：node relay/test/ui-taskread.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（一直在线）、公司 PC（中途下线）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: proj, running: [], features: FEATURES }));
  return a;
};
// 同一个仓库在两台电脑上名字不同（game / 游戏项目），另一个仓库 site 只在公司 PC 上
const mac = await mkAgent('mac', '家里Mac', [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true, remote: 'github.com/me/game' }]);
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const dport = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10); const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const pageErrs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
// 无头 Chrome 只改了左栏时可能给的是旧画面：截图前先等两帧、用 captureBeyondViewport 强制重画
const shot = async (file) => { await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(1100); };
const click = async (sel, ms = 400) => { const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 0; e.click(); return 1; })()`); if (!r) throw new Error('找不到 ' + sel); await sleep(ms); };
/** 左栏读成 [{ h: 分组名（项目名也算一组）, rows: [事项 id], tags }] */
const side = () => js(`JSON.stringify((() => { const out = []; for (const e of document.querySelectorAll('#side .side-tasks > *')) { if (e.matches('.side-gh, .side-gf, .side-pg')) out.push({ h: e.innerText.replace(/\\s+/g, ' ').trim(), rows: [], tags: [] }); else if (e.matches('.side-t-row')) { out.at(-1).rows.push(e.querySelector('a.side-t').getAttribute('href').slice(4)); out.at(-1).tags.push(e.querySelector('.side-tag')?.innerText ?? ''); } } return out; })())`).then(JSON.parse);
const grp = async (name) => (await side()).find((x) => x.h.startsWith(name)) ?? { h: '', rows: [], tags: [] };

try {
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game' });
    const t = c.data?.task ?? c.task;
    if (!t) throw new Error('建事项失败 ' + JSON.stringify(c));
    ev(mac, t.sessionIds[0], { kind: 'status', state: 'running' });
    return t;
  };
  const LONG = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 步：一段比较长的过程说明，把对话撑高`).join('\n');
  /** 工人做完一轮：说几句、交结果、停下 */
  const turn = async (sid, ask, answer) => {
    ev(mac, sid, { kind: 'user', text: ask });
    ev(mac, sid, { kind: 'status', state: 'running' });
    ev(mac, sid, { kind: 'text', text: answer });
    ev(mac, sid, { kind: 'status', state: 'idle' });
    await sleep(500);
  };
  const row = (id) => js(`(() => { const a = document.querySelector('#side a.side-t[href="#/t/' + ${JSON.stringify(id)} + '"]'); const r = a?.closest('.side-t-row'); return r ? { dot: !!r.querySelector('.tr-dot'), bold: r.classList.contains('tr-unread') } : null; })()`);
  const sum = () => js(`document.querySelector('#side .tr-sum')?.textContent ?? ''`);
  const relayRead = (sid) => (cmsgs.filter((m) => m.session?.id === sid || (Array.isArray(m.sessions) && m.sessions.some((s) => s.id === sid))).map((m) => m.session?.id === sid ? m.session : m.sessions.find((s) => s.id === sid)).at(-1) ?? {});
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);
  const a = await mkTask('首页加载提速');
  const b = await mkTask('改登录页文案');
  const sa = a.sessionIds[0], sb = b.sessionIds[0];
  await turn(sa, '先看看首页为什么慢', '查过了：首页一次拉了 3 个接口。\n' + LONG);
  await turn(sb, '把登录页文案改一下', '改好了');
  await sleep(600);
  let ra = await row(a.id), rb = await row(b.id);
  check(ra?.dot && ra.bold && rb?.dot, '做完一轮没看：左栏两件都标红点、加粗', JSON.stringify({ ra, rb }));
  check((await sum()) === '2 件未读', '“全部事项”旁写 2 件未读', await sum());
  await shot(path.join(RELAY, '..', 'out', 'taskread-side.png'));
  // 别的设备（假网页）看过了 b：这里跟着消失
  csend({ t: 'mark_read', sessionId: sb });
  await sleep(700);
  rb = await row(b.id);
  check(rb && !rb.dot && !rb.bold, '别的设备看过：这台的红点跟着消失（同步）', JSON.stringify(rb));
  check((await sum()) === '1 件未读', '剩 1 件未读', await sum());
  // a 又做完一轮（你在电脑上看过第一轮之后）
  await go('#/t/' + a.id);
  await sleep(800);
  ra = await row(a.id);
  check(ra && !ra.dot, '打开事项：红点消失', JSON.stringify(ra));
  // 手机（没有右侧分栏）：a 又做完一轮、b 也做完一轮
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);
  await turn(sa, '那就合成一个接口', '合好了，首页从 2.1 秒降到 0.8 秒。');
  await turn(sb, '再改一句', '改好了第二句');
  await sleep(500);
  check(await js(`(() => { const d = document.querySelector('.dr-btn .dr-tu'); return !!d && !d.hidden && getComputedStyle(d).display !== 'none'; })()`), '手机：☰ 上有红点（有事项没看）');
  await shot(path.join(RELAY, '..', 'out', 'taskread-phone.png'));
  await click('.dr-btn', 600);
  check((await row(a.id))?.dot && (await row(b.id))?.dot, '手机抽屉里两件都标红点（又做完一轮又标上）');
  await shot(path.join(RELAY, '..', 'out', 'taskread-phone-drawer.png'));
  await go('#/t/' + a.id);
  await sleep(1000);
  const div = await js(`(() => { const d = document.querySelector('#timeline > .tr-newline'); if (!d) return null; const n = d.nextElementSibling; const t = document.getElementById('timeline').getBoundingClientRect(); const r = d.getBoundingClientRect(); return { text: d.textContent, next: n?.textContent.slice(0, 30), inView: r.top >= t.top - 2 && r.bottom <= t.bottom, n: document.querySelectorAll('.tr-newline').length }; })()`);
  check(div && div.text === '以下为新消息' && /合成一个接口/.test(div.next) && div.n === 1, '打开没看过的会话：上次看之后那一轮前有“以下为新消息”', JSON.stringify(div));
  check(div?.inView, '打开时“以下为新消息”在屏幕上', JSON.stringify(div));
  await shot(path.join(RELAY, '..', 'out', 'taskread-session.png'));
  await sleep(400);
  const s = relayRead(sa);
  check(s.readAt >= s.finishedAt, 'relay 记下看过（readAt ≥ finishedAt）', JSON.stringify({ readAt: s.readAt, finishedAt: s.finishedAt }));
  // 往回翻：只有第一轮的长回复（让分隔线离开屏幕的情况）也要滚到分隔线
  await turn(sb, '把长说明也放上', '放好了：\n' + LONG);
  await go('#/t/' + b.id);
  await sleep(1000);
  const div2 = await js(`(() => { const d = document.querySelector('#timeline > .tr-newline'); if (!d) return null; const t = document.getElementById('timeline').getBoundingClientRect(); const r = d.getBoundingClientRect(); return { next: d.nextElementSibling?.textContent.slice(0, 30), inView: r.top >= t.top - 2 && r.bottom <= t.bottom }; })()`);
  check(div2?.inView && /再改一句/.test(div2.next), '新内容超过一屏：滚到“以下为新消息”从那里往下看', JSON.stringify(div2));
  check(!pageErrs.length, '页面没有报错', pageErrs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
