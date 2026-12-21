// 真浏览器检查（本机 Chrome，无头，390 宽）：新账号还没接电脑时，秘书页说清原因并引导去装电脑端（审计 docs/first-run-audit.md P3）。
// - 秘书页离线条写“还没有接入电脑”，带“去添加电脑”链接；顶栏小字“还没有接入电脑”；空状态有“去装电脑端”卡片
// - 跟秘书说话：秘书聊天里的提示是“还没有接入电脑…设置 → 电脑 → 添加电脑”，不再说“Awen 程序需要更新”
// - 设置 → AI：说“还没有接入电脑”，不说“要更新到新版”
// - 有电脑（离线）时：卡片收起，提示改成“电脑不在线”
// 截图 out/nomachine-*.png。用法（在仓库根目录）：node relay/test/ui-nomachine.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ob-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;
const post = async (p, body, token) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
const supOf = (accId) => JSON.parse(fs.readFileSync(path.join(data, 'sessions.json'), 'utf8')).find((m) => m.accountId === accId && m.type === 'supervisor')?.supervisor;
const accOf = (name) => JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts.find((a) => a.username === name);

const C = process.env.CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const sessions = new Map(); // 沙箱 iframe 在独立进程里：targetId(=frameId) -> sessionId
const pageErrors = [];
const cdpEvents = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { sessions.set(m.params.targetInfo.targetId, m.params.sessionId); cmd('Runtime.enable', {}, m.params.sessionId); cmd('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId); }
  if (m.method && !m.sessionId) cdpEvents.push(m);
  if (m.method === 'Runtime.exceptionThrown' && !m.sessionId) pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
const until = async (expr, ms = 10000, sid) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr, sid).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, covered: top && !e.contains(top) && !top.contains(e) ? String(top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await sleep(150);
  await tapXY(r.x, r.y);
  return r;
}
const typeInto = async (sel, value) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`); await cmd('Input.insertText', { text: value }); await sleep(150); };
const shown = () => ev(`!!document.querySelector('.ob-mask')`);

try {
  const admin = await post('/api/login', { username: 'admin', password: 'pw123456' });
  const inv = await post('/api/admin/invites', {}, admin.token);
  const su = await post('/api/signup', { invite: inv.token, username: 'fresh', password: 'pw-fresh-1' });
  check(!!su.token, '凭邀请注册', JSON.stringify(su));
  await post('/api/me/setup', { model: 'smart', ship: 'ask' }, su.token);

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(su.token)}); location.reload(); 1`);
  check(await until(`!!document.querySelector('#sup-chat')`), '新账号首页是 Awen 聊天');
  check(await until(`/还没有接入电脑/.test(document.querySelector('#sup-off')?.textContent ?? '')`), '离线条：还没有接入电脑', await ev(`document.querySelector('#sup-off')?.textContent`));
  check(await ev(`!!document.querySelector('#sup-off a[href="#/settings/add"]')`), '离线条带“去添加电脑”链接');
  check(await ev(`[...document.querySelectorAll('.sup-sub')].some((e) => e.textContent === '还没有接入电脑')`), '顶栏小字：还没有接入电脑');
  check(await ev(`(() => { const c = document.querySelector('.nm-card'); return !!c && !c.hidden && c.getClientRects().length > 0 && !!c.querySelector('a[href="#/settings/add"]'); })()`), '空状态有“去装电脑端”卡片');
  await shot('out/nomachine-home.png');

  await ev(`(() => { const t = document.querySelector('#msg'); t.value = '你好'; t.dispatchEvent(new Event('input', { bubbles: true })); sendSup(); return 1; })()`);
  check(await until(`/还没有接入电脑[\\s\\S]*设置 → 电脑 → 添加电脑/.test(document.querySelector('#timeline')?.textContent ?? '')`), '跟 Awen 说话：提示还没有接入电脑、去添加电脑');
  check(!(await ev(`/Awen 程序需要更新/.test(document.querySelector('#timeline')?.textContent ?? '')`)), '不再说“Awen 程序需要更新”');
  await shot('out/nomachine-sent.png');

  await cmd('Page.navigate', { url: `${base}/#/settings/ai` });
  check(await until(`/还没有接入电脑/.test(document.body.innerText)`), '设置 → AI：还没有接入电脑');
  check(!(await ev(`/要更新到新版/.test(document.body.innerText)`)), '设置 → AI：不说要更新到新版');

  // 接一台电脑（专属令牌，不连上 = 离线）：卡片收起，提示变成不在线
  const tok = await post('/api/machines', { machineId: 'pc1', machineName: '家里电脑' }, su.token);
  if (tok.token) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${encodeURIComponent(tok.token)}`);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ t: 'hello', machineId: 'pc1', machineName: '家里电脑', projects: [] }));
    await sleep(800);
    ws.close();
    await sleep(800);
    await cmd('Page.navigate', { url: `${base}/#/` });
    await cmd('Page.reload');
    check(await until(`!!document.querySelector('#sup-chat')`), '有电脑后回到 Awen 页');
    check(await until(`!/还没有接入电脑/.test(document.querySelector('#sup-off')?.textContent ?? '') && !document.querySelector('.nm-card:not([hidden])')`), '有电脑（离线）：卡片收起、不再说没接电脑', await ev(`document.querySelector('#sup-off')?.textContent`));
  } else console.log('（跳过接电脑那段：生成令牌接口返回', JSON.stringify(tok), '）');
  check(pageErrors.length === 0, '页面没有脚本错误', pageErrors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
