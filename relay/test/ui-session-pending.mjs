// 真浏览器检查（本机 Chrome，无头，手机宽度 / 电脑宽度）：工人会话页“需要你决定”的卡片在对话最后（工人最后一条回复下面），
// 随对话滚动，不在对话上面占一块、不盖住回复；卡片不在屏幕上时输入框上面一行提示，点了滚过去；回答后卡片消失。
// 截图写到 out/session-pending-*.png。用法（在仓库根目录）：node relay/test/ui-session-pending.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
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
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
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
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

try {
  const W = (await creply({ t: 'create_session', projectId: 'mac/game', text: '出方案\n' + '要求一条一行\n'.repeat(40) })).data.session.id;
  await sleep(300);
  for (let i = 1; i <= 12; i++) ev(mac, W, { kind: 'text', text: `第 ${i} 段：录屏和测试的说明，`.repeat(6) });
  ev(mac, W, { kind: 'text', text: '最后一句：没有提交，也没有合并。' });
  ev(mac, W, { kind: 'report', status: 'needs_decision', text: '审核③：两段录屏已就绪，请看后决定手感是否通过', options: ['审核③通过', '手感要调整'] });
  ev(mac, W, { kind: 'status', state: 'idle' });
  await sleep(500);
  const lay = () => js(`(() => {
    const tl = document.querySelector('#timeline'), pb = document.querySelector('#pending-box');
    const last = [...tl.querySelectorAll('.msg.assistant')].filter((m) => /最后一句/.test(m.textContent)).pop();
    const pin = document.querySelector('#s-pin');
    if (!pb) return JSON.stringify({ pb: false, pin: pin && !pin.hidden });
    const a = last.getBoundingClientRect(), b = pb.getBoundingClientRect(), t = tl.getBoundingClientRect();
    return JSON.stringify({ pb: true, inTl: pb.parentNode === tl, isLast: tl.lastElementChild === pb, below: b.top >= a.bottom - 1, lastVisible: a.top >= t.top - 1 && a.bottom <= t.bottom + 1, cardVisible: b.bottom <= t.bottom + 1 && b.top >= t.top - 1, pin: pin && !pin.hidden, pinText: pin?.textContent.replace(/\s+/g, ' ').trim() });
  })()`).then(JSON.parse);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/s/${W}'; location.reload(); 1`);
    await sleep(2000);
    let x = await lay();
    check(x.pb && x.inTl && x.isLast && x.below, `${name}：卡片在对话最后、在工人最后一条回复下面`, JSON.stringify(x));
    check(x.cardVisible && !x.pin, `${name}：打开就贴到底，卡片在屏幕上，不出提示行`, JSON.stringify(x));
    check(await js(`!document.querySelector('.session > #pending-box')`), `${name}：对话上面没有单独一块卡片`);
    await shot(`out/session-pending-${name}.png`);
    // 往上翻：卡片随对话滚走，出提示行；点了滚回卡片
    await js(`document.querySelector('#timeline').scrollTop = 0; 1`);
    await sleep(400);
    x = await lay();
    check(!x.cardVisible && x.pin && /需要你决定：审核③/.test(x.pinText), `${name}：往上翻时卡片随对话滚走，输入框上面一行“需要你决定”提示`, JSON.stringify(x));
    await js(`document.querySelector('#s-pin').click(); 1`);
    await sleep(900);
    x = await lay();
    check(x.cardVisible && !x.pin, `${name}：点提示滚到卡片，提示收起`, JSON.stringify(x));
    // 工人又说了一句：新消息在卡片上面，卡片还是最后
    ev(mac, W, { kind: 'text', text: `补充一句（${name}）` });
    await sleep(600);
    x = await lay();
    check(x.isLast, `${name}：工人新的回复加在卡片上面，卡片还在最后`, JSON.stringify(x));
  }
  // 回答了：卡片消失
  csend({ t: 'dismiss_pending', sessionId: W });
  await sleep(800);
  const x = await lay();
  check(!x.pb && !x.pin, '处理了：卡片和提示都没了', JSON.stringify(x));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
