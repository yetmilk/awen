// 真浏览器：照用户的规矩来聊天喊他时，话下面带着「待你处理」的那张卡片（relay/public/chatask.js linkHtml）。
// 手机 390 / 电脑 1280：卡片完整、不出屏、能直接点；待你处理里同一张还在；处理了收成一行，刷新后也对。截图：out/askwake-*.png
// 用法（在仓库根目录）：node relay/test/ui-askwake.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-askwake-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500', UASK_EXPIRED_KEEP_MS: '6000' };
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
  if (m.t === 'sup_run' && /还没定要不要/.test(m.prompt) && !/进度怎么样/.test(m.prompt)) return done(m.roundId); // 系统直接挂的叫她看一眼：不用做什么
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r)); console.log('· agent 连上');
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'inject_now', 'ask_wake'] }));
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
const lastAsks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks;

// 手机 App 推送通道
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const frames = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { frames.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r)); console.log('· 推送通道连上');
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const waitFrame = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = frames.find(pred); if (f) return f; await sleep(30); } return null; };

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r)); console.log('· 浏览器连上');
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) { check(true, what); return true; } await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };

const Q = (s) => JSON.stringify(s);
const supEvents = () => [...new Map(wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map((e) => [e.kind + e.seq, e])).values()];
const pushes = (id) => frames.filter((f) => f.t === 'push' && f.tag === 'ua:' + id);
const chatCard = (title) => `[...document.querySelectorAll('#timeline .sup-uask')].filter((x) => x.textContent.includes(${Q(title)})).at(-1)`;
/** 用户在聊天里说一句，Awen 这一轮用 fn 挂卡 */
const round = async (text, fn) => {
  wsend({ t: 'sup_send', text });
  const r = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user' && m.prompt.includes(text), 'Awen 轮：' + text);
  const out = await fn(r.roundId);
  await call(r.roundId, 'post_message', { title: '说完了：' + text });
  done(r.roundId);
  return out;
};
/** 点了以后发给 Awen 的那句：收到几次（把轮次收掉） */
const answered = async (needle) => {
  await waitFor((m) => m.t === 'sup_run' && m.prompt.includes(needle), 'Awen 收到：' + needle).then((m) => done(m.roundId));
  await sleep(400);
  return supEvents().filter((e) => e.kind === 'user' && e.text.includes(needle)).length;
};
const badge = () => ev(`needsCount()`);

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${Q(login.token)}); 1`);
  const RULE = '发版叫到号以后要强提醒我，「待你处理」没及时看就来聊天里喊我';
  wsend({ t: 'mem_set', reqId: 'mem', text: `# 通用\n- ${RULE}\n` });
  const ct = await round('把订单系统发上线', (id) => call(id, 'create_task', { title: '订单系统上线', text: '把订单系统发上线', project: 'mygame' }));
  check(ct.ok, '开事项', Q(ct));
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  agent.send(JSON.stringify({ t: 'event', sessionId: run.sessionId, event: { kind: 'status', state: 'running' } }));
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 800, false]]) {
    const n = mobile ? 'phone' : 'desk', t = (x) => name + x, id = 'go-' + n;
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await ev(`location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    agent.send(JSON.stringify({ t: 'event', sessionId: run.sessionId, event: { kind: 'user_ask', id, ask: 'auth', title: '去发布平台点确认', text: '订单系统排到了，只有你本人能点；点完自动接着发布。', url: 'https://example.com/publish', options: ['我点好了'], expiresInSec: 900 } }));
    for (let i = 0; i < 100 && !lastAsks()?.some((a) => a.id === id); i++) await sleep(50);
    const r = await round(t('进度怎么样'), (rid) => call(rid, 'post_message', { title: '订单系统叫到号了，去点一下确认', detail: '卡片挂了 5 分钟还没点，后面的发布都在等。', ask: id, rule: RULE }));
    check(r.ok, t('：带着卡片发进聊天'), Q(r));
    const link = `[...document.querySelectorAll('#timeline .ua-link')].at(-1)`;
    await until(`!!${link}?.querySelector('[data-uask][data-choice]')`, t('：话下面是那张卡片，按钮在'));
    await ev(`${link}.scrollIntoView({ block: 'center' }); 1`);
    const box = await ev(`(() => { const l = ${link}, r = l.getBoundingClientRect(); return { fit: r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth, h: Math.round(r.height) }; })()`);
    check(box.fit, t('：不出屏'), Q(box));
    check((await badge()) === 1, t('：待你处理里还是一张，不重复计数'), await badge());
    check(frames.some((f) => f.t === 'push' && f.tag === 'ua:' + id), t('：推过手机'));
    await sleep(400); await shot(`out/askwake-${n}.png`);
    await ev(`${link}.querySelector('[data-choice="我点好了"]').click(); 1`);
    await until(`/已选：我点好了/.test(${link}.textContent) && !${link}.querySelector('button')`, t('：点了收成一行'));
    check(!(lastAsks() ?? []).some((a) => a.id === id) && (await badge()) === 0, t('：待你处理里同时没了'));
    let sent; for (let i = 0; i < 60 && !(sent = agentMsgs.find((m) => m.sessionId === run.sessionId && /我点好了/.test(JSON.stringify(m)))); i++) await sleep(50);
    check(!!sent, t('：点的按钮发给了执行 AI'), Q(agentMsgs.map((m) => [m.t, m.sessionId])) + log.slice(-600));
    if (sent) agentMsgs.splice(agentMsgs.indexOf(sent), 1);
    await ev(`location.reload(); 1`); await sleep(2500);
    await until(`/已选：我点好了/.test(${link}?.textContent)`, t('：刷新后还是一行'));
    await ev(`${link}.scrollIntoView({ block: 'center' }); 1`); await sleep(300); await shot(`out/askwake-${n}-done.png`);
  }
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
