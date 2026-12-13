// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：新账号第一次使用的配置（relay/public/onboard.js）。
// - 凭邀请注册 → 弹“先定两件事”：默认选“聪明”“先问我”；点“省额度”→【开始使用】→ 保存进秘书设置（model sonnet、shipAsk true），标记清掉
// - 刷新不再弹；设置 → AI 助手 → 模型和工作方式 里能看到并改“合并和部署”
// - 老账号（管理员）登录不弹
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
const onOpt = (k) => ev(`document.querySelector('.ob-opt.on[data-ob-k="${k}"]')?.dataset.obV ?? null`);

try {
  const admin = await post('/api/login', { username: 'admin', password: 'pw123456' });
  const inv = await post('/api/admin/invites', {}, admin.token);
  check(!!inv.token, '管理员生成邀请', JSON.stringify(inv));

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  // 1. 凭邀请注册：注册完马上弹配置页，默认“聪明”“先问我”
  await cmd('Page.navigate', { url: `${base}/#/invite/${inv.token}` });
  check(await until(`!document.querySelector('#invite-form')?.hidden`), '邀请注册页出来了');
  await typeInto('#username', 'newbie');
  await typeInto('#password', 'pw-newbie-1');
  await typeInto('#password2', 'pw-newbie-1');
  await tap('#invite-form button[type=submit]');
  check(await until(`!!document.querySelector('.ob-mask')`), '注册完弹出第一次使用的配置');
  check((await ev(`document.querySelector('.ob-top h1')?.textContent`)) === '先定两件事' && (await ev(`document.querySelectorAll('.ob-card').length`)) === 2, '一页两项');
  check((await onOpt('model')) === 'smart' && (await onOpt('ship')) === 'ask', '默认选“聪明”“先问我”');
  check(accOf('newbie')?.needsSetup === true, '新账号带 needsSetup');
  await shot('out/onboard-first.png');
  // 没点【开始使用】就刷新：还会弹（服务器的标记还在）
  await cmd('Page.reload');
  check(await until(`!!document.querySelector('.ob-mask')`), '没做完就刷新：配置页还在');

  // 2. 点“省额度”，再点回“先问我”以外的再点回来（确认选项能来回切），【开始使用】
  await tap('.ob-opt[data-ob-v="save"]');
  check((await onOpt('model')) === 'save', '点“省额度”选上了');
  await tap('.ob-opt[data-ob-v="auto"]');
  check((await onOpt('ship')) === 'auto', '点“做完直接上”选上了');
  await tap('.ob-opt[data-ob-v="ask"]');
  check((await onOpt('ship')) === 'ask', '再点“先问我”切回来');
  await shot('out/onboard-picked.png');
  await tap('#ob-go');
  check(await until(`!document.querySelector('.ob-mask')`), '点【开始使用】后配置页关掉');
  const acc = accOf('newbie');
  check(!acc.needsSetup, '服务器清掉了 needsSetup');
  const sup = supOf(acc.id);
  check(sup?.model === 'sonnet' && sup?.shipAsk === true, '保存进秘书设置：model sonnet、shipAsk true', JSON.stringify(sup));

  // 3. 刷新：不再弹
  await cmd('Page.reload');
  await sleep(3000);
  check(!(await shown()), '刷新后不再弹');

  // 4. 设置 → AI 助手 → 模型和工作方式：看得到“合并和部署”，改成“做完直接上”能保存
  await cmd('Page.navigate', { url: `${base}/#/settings/ai` });
  check(await until(`!!document.querySelector('#ship-ask-set')`), '设置页有“合并和部署”');
  check((await ev(`document.querySelector('#ship-ask-set').value`)) === 'ask' && /sonnet/.test(await ev(`document.querySelector('[data-action=sup-model] code')?.textContent ?? ''`)), '设置页显示配置页选的：先问我、sonnet（有型号列表时显示成原始型号 ID）');
  await shot('out/onboard-settings.png');
  await ev(`(() => { const s = document.querySelector('#ship-ask-set'); s.value = 'auto'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await sleep(600);
  check(supOf(acc.id)?.shipAsk === false, '设置页改成“做完直接上”保存了');

  // 5. 老账号（管理员）登录：不弹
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
  check(!(await shown()), '老账号登录不弹配置页');
  check(supOf(accOf('admin').id)?.shipAsk === undefined, '老账号的设置没被改');

  // 6. 接口：不认识的值退回、不会存
  const bad1 = await fetch(`${base}/api/me/setup`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ model: 'opus', ship: 'ask' }) });
  check(bad1.status >= 400, '不认识的模型被退回', bad1.status);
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
