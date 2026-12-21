// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：新用户第一次用 Awen 的聊天式报到（relay/src/firstrun.ts + relay/public/onboard.js，方案 A）。
// - 凭邀请注册 → 不弹配置页；Awen 聊天里出报到消息，问怎么称呼（按钮 + 自己打字都行）
// - 打字回称呼 → 出“记下了（通用）”、写进规矩；点“先问我” → shipAsk 开、规矩里多一条、出“把电脑接进来”卡片
// - 模拟电脑申请配对（/api/pair/start）→ 在卡片里填 6 位数 → 确认 → 电脑拿令牌连上、报项目 → 卡片变“接上了”，Awen 说“接上了”并给只看不改的小事按钮；needsSetup 清掉
// - 刷新不重复报到；老账号（管理员）不走这一遍
// 截图写到 out/onboard-*.png。用法（在仓库根目录）：node relay/test/ui-onboard.mjs relay（CHROME=Chrome 路径）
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
  await shot('out/onboard-hello.png');

  // 2. 自己打字回称呼
  await typeInto('#msg', '叫我在成');
  await tap('#send-btn');
  check(await until(`!!document.querySelector('.fr-rule') && document.querySelector('.fr-rule').innerText.includes('叫我在成就行')`), '出“记下了（通用）：叫我在成就行。”');
  check(/叫我在成就行/.test(memOf(acc0.id)), '规矩里写进了称呼', memOf(acc0.id).slice(0, 300));
  check(await until(`[...document.querySelectorAll('.sup-msg')].some((e) => e.innerText.includes('要不要先问你一声'))`), '接着问合并上线前要不要先问');
  await shot('out/onboard-rule.png');

  // 3. 点“先问我”
  await tap('.sup-msg button', '先问我');
  check(await until(`!!document.querySelector('[data-fr-pair] .fr-pin')`), '出“把电脑接进来”卡片');
  check(await until(`document.querySelector('#sup-off')?.hidden === true`), '有接电脑卡片时不再重复提示没接电脑');
  await sleep(300);
  check(supOf(acc0.id)?.shipAsk === true, 'shipAsk 打开了', JSON.stringify(supOf(acc0.id)));
  check(/合并、推送、部署前先问我/.test(memOf(acc0.id)), '规矩里多了“合并、推送、部署前先问我”');
  check(await ev(`document.querySelectorAll('.fr-rule').length`) === 2, '两条“记下了”');
  await ev(`document.querySelector('[data-fr-pair]').scrollIntoView()`);
  await shot('out/onboard-pair.png');

  // 4. 电脑申请配对，卡片里填 6 位数，确认
  const start = await post('/api/pair/start', { hostname: 'mbp', machineName: 'MacBook Pro', os: 'darwin' });
  check(/^\d{6}$/.test(start.code ?? ''), '电脑拿到 6 位数', JSON.stringify(start));
  await typeInto('[data-fr-pair] .fr-pin', start.code);
  await tap('[data-fr-pair] button[type=submit]');
  check(await until(`(document.querySelector('[data-fr-pair]')?.innerText ?? '').includes('MacBook Pro')`), '卡片里找到了这台电脑');
  await tap('[data-fr-pair] [data-fr=confirm]');
  const poll = await until(`true`, 500) && await post('/api/pair/poll', { secret: start.secret });
  check(poll.status === 'approved' && !!poll.agentToken, '电脑拿到令牌', JSON.stringify(poll));
  // 电脑用令牌连上、报项目
  const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${poll.agentToken}`);
  await new Promise((r) => (agent.onopen = r));
  agent.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId && m.t !== 'sup_reply') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  agent.send(JSON.stringify({ t: 'hello', machine: { id: poll.machineId, name: 'MacBook Pro' }, running: [], bootAt: Date.now(),
    projects: [{ id: 'p', name: 'errand', path: data, isGit: true, errand: true }], features: ['secretary', 'supervisor', 'lead', 'manager'] }));
  check(await until(`(document.querySelector('[data-fr-pair]')?.innerText ?? '').includes('接上了')`, 10000), '卡片变成“接上了”');
  check(await until(`[...document.querySelectorAll('.sup-msg')].some((e) => e.innerText.includes('接上了') && e.innerText.includes('errand'))`, 20000), 'Awen 说“接上了”，列出项目');
  check(await ev(`[...document.querySelectorAll('.sup-msg button')].some((b) => b.innerText.includes('看看 errand 这周都改了啥'))`), '给了只看不改的小事按钮');
  check(!accOf('newbie').needsSetup, 'needsSetup 清掉了');
  await shot('out/onboard-ready.png');
  agent.close();

  // 5. 刷新：不重复报到
  await cmd('Page.reload');
  await sleep(3000);
  check((await supTexts()).filter((t) => t.includes('我怎么称呼你')).length === 1, '刷新后报到消息只有一条');

  // 6. 老账号（管理员）：不走这一遍
  await ev(`localStorage.clear()`);
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(1500);
  await ev(`location.reload()`);
  check(await until(`!!document.querySelector('#login-form')`), '退出后到登录页');
  await typeInto('#username', 'admin');
  await typeInto('#password', 'pw123456');
  await tap('#login-form button[type=submit]');
  await sleep(3000);
  check(!(await ev(`!!document.querySelector('#login-form')`)), '管理员登录成功');
  check(!(await supTexts()).some((t) => t.includes('我怎么称呼你')), '老账号没有报到消息');
  check(supOf(accOf('admin').id)?.shipAsk === undefined, '老账号的设置没被改');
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
