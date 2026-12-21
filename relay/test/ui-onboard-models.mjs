// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：聊天式报到 · 电脑接上了但还没接模型（方案 A，relay/src/firstrun.ts + relay/public/onboard-models.js）。
// - 新账号报到、接电脑；电脑报了 providers（一家都没 ready）和 connect 状态 → Awen 那条照原话发：“还差一步”，带“接一家模型”卡
// - 卡里 Claude / ChatGPT·Codex / Gemini 三家 + “找人共享给你”；点 ChatGPT“登录”原地展开设置页同一套面板，点“在电脑上安装 Codex”发到电脑
// - 电脑报 ChatGPT 接好了 → 卡片变“✓ ChatGPT 接好了”
// 截图 out/onboard-models-*.png。用法（仓库根目录）：node relay/test/ui-onboard-models.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ob-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AWEN_VOICE_MS: '1500' };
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
const supOf = (accId) => { try { return JSON.parse(fs.readFileSync(path.join(data, 'sessions.json'), 'utf8')).find((m) => m.accountId === accId && m.type === 'supervisor')?.supervisor; } catch { return undefined; } };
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
const supTexts = () => ev(`[...document.querySelectorAll('.sup-msg')].map((e) => e.innerText)`);
const lastSup = async () => (await supTexts())?.at(-1) ?? '';
const memOf = (accId) => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(data, 'memory', accId + '.json'), 'utf8'))); } catch { return ''; } };

try {
  const admin = await post('/api/login', { username: 'admin', password: 'pw123456' });
  const inv = await post('/api/admin/invites', {}, admin.token);
  check(!!inv.token, '管理员生成邀请', JSON.stringify(inv));

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // 1. 凭邀请注册：不弹配置页，Awen 聊天里出报到消息
  await cmd('Page.navigate', { url: `${base}/#/invite/${inv.token}` });
  check(await until(`document.querySelector('#invite-form')?.hidden === false`), '邀请注册页出来了');
  await typeInto('#username', 'newbie');
  await typeInto('#password', 'pw-newbie-1');
  await typeInto('#password2', 'pw-newbie-1');
  await tap('#invite-form button[type=submit]');
  check(await until(`[...document.querySelectorAll('.sup-msg')].some((e) => e.innerText.includes('我怎么称呼你'))`, 15000), 'Awen 聊天里出了报到消息');
  check(!(await ev(`!!document.querySelector('.ob-mask')`)), '不再弹“先定两件事”');
  check(/待你处理/.test(await lastSup()) && /执行 AI/.test(await lastSup()), '报到消息讲清两层：执行 AI、待你处理');
  check(await ev(`[...document.querySelectorAll('.sup-msg button')].some((b) => b.innerText.includes('叫我newbie'))`), '有“叫我newbie”按钮');
  const acc0 = accOf('newbie');
  check(acc0?.needsSetup === true, '新账号带 needsSetup');
  check(!supOf(acc0.id)?.model, 'Awen 模型用默认（不再让选）');
  check(await ev(`!document.querySelector('.ask-seg .ask-n') && !document.querySelector('.sup-flag.act:not([hidden])')`), '报到的问题不算“待你处理”');
  

  await tap('.sup-msg button', '叫我newbie');
  check(await until(`[...document.querySelectorAll('.sup-msg')].some((e) => e.innerText.includes('要不要先问你一声'))`), '问合并上线前要不要先问');
  await tap('.sup-msg button', '先问我');
  check(await until(`!!document.querySelector('[data-fr-pair] .fr-pin')`), '出“把电脑接进来”卡片');
  const start = await post('/api/pair/start', { hostname: 'mbp', machineName: 'MacBook Pro', os: 'darwin' });
  await typeInto('[data-fr-pair] .fr-pin', start.code);
  await tap('[data-fr-pair] button[type=submit]');
  await until(`(document.querySelector('[data-fr-pair]')?.innerText ?? '').includes('MacBook Pro')`);
  await tap('[data-fr-pair] [data-fr=confirm]');
  const poll = await until(`true`, 500) && await post('/api/pair/poll', { secret: start.secret });
  check(poll.status === 'approved', '电脑拿到令牌');
  const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${poll.agentToken}`);
  await new Promise((r) => (agent.onopen = r));
  const got = [];
  let st = { codex: { installed: false }, chatgpt: false, gemini: { installed: false, loggedIn: false } };
  agent.onmessage = (e) => { const m = JSON.parse(e.data); got.push(m.t + (m.action ? ':' + m.action : '')); if (m.reqId && m.t !== 'sup_reply') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  agent.send(JSON.stringify({ t: 'hello', machine: { id: poll.machineId, name: 'MacBook Pro' }, running: [], bootAt: Date.now(),
    projects: [{ id: 'p', name: 'errand', path: data, isGit: true, errand: true }], features: ['secretary', 'supervisor', 'lead', 'manager', 'providers', 'connect', 'local_models'] }));
  agent.send(JSON.stringify({ t: 'providers', providers: [{ id: 'claude', label: 'Claude', ready: false, auth: 'subscription', canResearch: false }] }));
  agent.send(JSON.stringify({ t: 'connect_state', state: st }));
  check(await until(`[...document.querySelectorAll('.sup-msg')].some((e) => e.innerText.includes('还差一步'))`, 20000), '没接模型：Awen 那条说“还差一步”');
  check(await until(`!!document.querySelector('[data-om-card] [data-om=open]')`, 10000), '带“接一家模型”卡');
  const card = await ev(`document.querySelector('[data-om-card]').innerText`);
  check(/Claude/.test(card) && /ChatGPT · Codex/.test(card) && /Gemini/.test(card) && /找人共享给你/.test(card) && /newbie/.test(card), '卡里三家平级 + 找人共享（带用户名）', card);
  check(!(await ev(`[...document.querySelectorAll('.sup-msg')].some((e) => /会失败/.test(e.innerText))`)), '不说“会失败”');
  check(got.includes('peer_shared'), '电脑连上时 relay 推了“别人共享给你的”（peer_shared）', got.join());
  await ev(`document.querySelector('[data-om-card]').scrollIntoView()`);
  await shot('out/onboard-models-none.png');
  await tap('[data-om-card] [data-om=open]', '登录');
  check(await until(`!!document.querySelector('[data-om-card] [data-a=install_codex]')`), '点 ChatGPT“登录”：原地展开，先装 Codex');
  await tap('[data-om-card] [data-a=install_codex]');
  check(await until(`${JSON.stringify(got)}.length >= 0`) && (await (async () => { for (let i = 0; i < 30; i++) { if (got.includes('openai_connect:install_codex')) return true; await sleep(200); } return false; })()), '“在电脑上安装 Codex”发到了电脑', got.join());
  st = { ...st, codex: { installed: true, version: '0.71' }, chatgpt: true };
  agent.send(JSON.stringify({ t: 'connect_state', state: st }));
  agent.send(JSON.stringify({ t: 'providers', providers: [{ id: 'claude', label: 'Claude', ready: false, auth: 'subscription', canResearch: false }, { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', canResearch: false }] }));
  check(await until(`(document.querySelector('[data-om-card]')?.innerText ?? '').includes('ChatGPT 接好了')`, 20000), '接好 ChatGPT：卡片变“✓ ChatGPT 接好了”');
  await shot('out/onboard-models-done.png');
  check(pageErrors.length === 0, '页面没有脚本错误', pageErrors.join('\n'));
  agent.close();
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
