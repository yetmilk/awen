// 真浏览器检查（本机 Chrome，无头，电脑端 1280 宽 + 手机 390 宽）：事项交给 Gemini 执行（用户 12-19 选的方案 1）。
// 设置 → 模型账号和额度 → 某台电脑 → Gemini：装 Antigravity CLI → 用 Google 账号登录（显示网址、贴授权码）→ 已登录、按型号显示额度；
// 换模型面板多一个 Gemini 标签、列原始型号 ID；“用不了时怎么办”多一行 Gemini 和接手顺序。
// 电脑端是假的（按 openai_connect 回 connect_state / providers）。不用真账号、不花钱。
// 用法（在 relay 目录）：node test/ui-gemini.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）；截图在 ../out/gemini-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-gemini-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const CODE = '4/0AeanS0Zfake-code_for_test';
const URL = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode&access_type=offline&code_challenge_method=S256&state=abc&response_type=code&client_id=x';
const claudeP = { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_api', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-sonnet-5-5', kind: 'text' }] }] };
const now = Date.now();
const quota = { at: now, tier: 'Google AI Pro', buckets: [{ model: 'Gemini 4 Neon / Carbon · Five Hour Limit', remaining: 0.18, resetsAt: now + 3 * 3600_000 }, { model: 'Gemini 4 Neon / Carbon · Weekly Limit', remaining: 0.86, resetsAt: now + 3 * 3600_000 }] };
const gModels = ['gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-carbon-high', 'gemini-4-carbon-low', 'gemini-4-hydrogen-high'];
let gotCode = '';
const st = { codex: { installed: true, version: '0.177.1' }, chatgpt: true, gemini: { installed: false, loggedIn: false } };
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const push = () => a.send(JSON.stringify({ t: 'connect_state', state: st }));
const providers = () => {
  const ps = [claudeP, { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: now, models: [{ id: 'gpt-6.2-sol', kind: 'text' }] }] }];
  if (st.gemini.loggedIn) ps.push({ id: 'google', label: 'Gemini（Google）', ready: true, auth: 'subscription', note: 'me@gmail.com 已登录 · Google AI Pro', quota, models: [{ provider: 'google', source: 'gemini_cli', at: now, models: gModels.map((id) => ({ id, kind: 'text' })) }] });
  a.send(JSON.stringify({ t: 'providers', providers: ps }));
};
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  const reply = (d, err) => a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: !err, ...(err ? { error: err } : { data: d }) }));
  if (m.t !== 'openai_connect') { if (m.reqId) reply({}); return; }
  if (m.action === 'gemini_install') { st.gemini = { ...st.gemini, installing: true }; push(); reply({ started: true }); setTimeout(() => { st.gemini = { installed: true, version: '1.5.31', loggedIn: false }; push(); }, 1200); }
  else if (m.action === 'gemini_login_start') { st.gemini.login = { phase: 'starting' }; push(); reply({ started: true }); setTimeout(() => { st.gemini.login = { phase: 'url', url: URL, expiresAt: Date.now() + 5 * 60_000 }; push(); }, 800); }
  else if (m.action === 'gemini_login_code') { gotCode = m.enc; st.gemini.login = { phase: 'checking' }; push(); reply({}); setTimeout(() => { st.gemini = { ...st.gemini, login: { phase: 'done' }, loggedIn: true, account: 'me@gmail.com' }; push(); providers(); }, 1000); }
  else if (m.action === 'gemini_logout') { st.gemini = { ...st.gemini, loggedIn: false, login: undefined, account: undefined }; push(); providers(); reply({}); }
  else reply({});
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'game', name: 'game', path: '/x/game', isGit: true }], running: [], features: ['lead', 'providers', 'research', 'connect', 'codex_worker', 'image_gen', 'gemini_worker', 'worktree', 'supervisor', 'secretary', 'sup_chat'] }));
providers(); push();
await sleep(400);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
let W = 1280, H = 860, MOBILE = false;
const size = (w, h, mobile) => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
const shot = async (name) => {
  await sleep(600);
  const h = await ev(`(() => { const p = document.querySelector('#settings-page'); return Math.max(${H}, Math.ceil((p?.scrollHeight ?? 0) + (p?.getBoundingClientRect().top ?? 0) + 20)); })()`);
  if (h > H) { await size(W, h, MOBILE); await sleep(300); }
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  if (h > H) { await size(W, H, MOBILE); await sleep(200); }
  fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Runtime.enable');
await size(W, H, false);
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
await cmd('Page.navigate', { url: `${base}/#/settings/models/pc` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2500);
async function click(sel, text) {
  const okc = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return false; e.scrollIntoView({block:'center'}); e.click(); return true; })()`);
  if (!okc) console.log('CLICK MISS', sel, text ?? '');
  await sleep(500);
  return okc;
}
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const card = () => ev(`document.querySelector('[data-gm-m="pc"]')?.innerText ?? ''`);
const body = () => ev(`document.querySelector('#view')?.innerText ?? ''`);
const waitFor = async (fn, re, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (re.test(await fn())) return true; await sleep(250); } return false; };

try {
  // 1. 设置页多一节 Gemini
  check(await waitFor(body, /Gemini（Google）/), '模型账号和额度页多一节 Gemini（Google）');
  let t = await card();
  check(/还没接入/.test(t), 'Gemini 那行：还没接入');
  await click('[data-action=gm-open][data-m=pc]');
  t = await card();
  check(/先在这台电脑上装好它/.test(t), '没装 Antigravity CLI：先说要装');
  await shot('gemini-install');
  await click('[data-action=gm-do][data-a=gemini_install]');
  check(await waitFor(card, /正在电脑上安装 Antigravity CLI/, 3000), '安装中显示进度');
  check(await waitFor(card, /Antigravity CLI（agy）1\.5\.31 已装/, 8000), '装好后自动刷新：显示版本');

  // 2. 登录：网址 → 贴授权码 → 已登录
  await click('[data-action=gm-do][data-a=gemini_login_start]');
  check(await waitFor(card, /登录完页面会给一串授权码/, 8000), '登录：出现步骤和授权码输入框');
  check(await ev(`document.querySelector('[data-gm-m="pc"] a[href^="https://accounts.google.com/"]')?.textContent === '打开登录页'`), '有“打开登录页”链接，指向 Google');
  check(/AI Pro \/ Ultra/.test(await card()), '提醒用开了订阅的 Google 账号');
  await shot('gemini-login');
  await ev(`(() => { const i = document.querySelector('[data-cn-key="gm:pc"]'); i.value = 'not a code'; return 1; })()`);
  await click('[data-action=gm-code][data-m=pc]');
  check(gotCode === '', '格式不对的授权码不发给电脑');
  await ev(`(() => { const i = document.querySelector('[data-cn-key="gm:pc"]'); i.value = ${JSON.stringify(' ' + CODE + ' ')}; return 1; })()`);
  await click('[data-action=gm-code][data-m=pc]');
  check(await waitFor(() => Promise.resolve(gotCode), new RegExp('^' + CODE.replace(/[/.]/g, '\\$&') + '$'), 3000), '授权码转给电脑（去掉空格）');
  check(!relayLog.includes(CODE), '服务器日志里没有授权码');
  check(await waitFor(card, /me@gmail\.com 已登录/, 8000), '登录成功后显示账号');

  // 3. 额度：按型号、原始 ID、几点重置
  check(await waitFor(card, /Five Hour Limit[\s\S]*剩 18%/, 6000), '额度按型号组和限额显示（剩余百分比）', await card());
  t = await card();
  check(/Google AI Pro/.test(t) && /重置/.test(t), '显示档位和重置时间');
  await click('[data-action=gm-open][data-m=pc]', '收起');
  await shot('gemini-quota');

  // 4. 换模型面板：多一个 Gemini 标签，列原始 ID
  await ev(`pickSessionModel('', '家里台式机', () => {}); 1`);
  await sleep(1200);
  const tabs = await ev(`[...document.querySelectorAll('dialog[open] .mpc-tabs [data-tab]')].map(b => b.textContent).join('|')`);
  check(tabs === 'Claude|OpenAI（Codex）|Gemini（Antigravity CLI）', '换模型面板三个标签：Claude / OpenAI（Codex）/ Gemini（Antigravity CLI）', tabs);
  await click('dialog[open] [data-tab=google]');
  const ids = await ev(`[...document.querySelectorAll('dialog[open] .mpc-raw code')].map(c => c.textContent).join(',')`);
  check(ids.includes('gemini-4-carbon-high') && ids.includes('gemini-4-neon-xhigh'), 'Gemini 标签列原始型号 ID（有 Carbon、Neon）', ids);
  await shot('gemini-picker');
  await ev(`document.querySelector('dialog[open]')?.close(); document.querySelector('dialog')?.remove(); 1`);

  // 5. 用不了时怎么办：多一行 Gemini、接手顺序
  await cmd('Page.navigate', { url: `${base}/#/settings/swap` }); await sleep(1500);
  t = await body();
  check(/Gemini 用不了时/.test(t) && /谁先接手/.test(t) && /换到 Gemini 时用哪个型号/.test(t), '用不了时怎么办：多一行 Gemini、接手顺序、换到 Gemini 的型号', t.slice(0, 400));
  await ev(`(() => { const s = document.querySelector('#sw-order'); s.value = 'claude,google,openai'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await sleep(1200);
  check(await waitFor(async () => (await ev(`document.querySelector('#sw-order')?.value ?? ''`)), /^claude,google,openai$/, 4000), '接手顺序保存后还在');
  await shot('gemini-swap');

  // 6. 手机宽度也看一眼
  W = 390; H = 844; MOBILE = true; await size(W, H, true);
  await cmd('Page.navigate', { url: `${base}/#/settings/models/pc` }); await sleep(1800);
  check(await waitFor(card, /Five Hour Limit/, 6000), '手机上也能看到 Gemini 额度');
  await shot('gemini-quota-mobile');

  // 7. 退出登录（先确认）
  await click('[data-action=gm-open][data-m=pc]');
  await click('[data-action=gm-logout]');
  check(/退出 Gemini 登录？/.test(await ev(`document.querySelector('dialog[open]')?.innerText ?? ''`)), '退出先确认');
  await click('dialog[open] .sheet-item.danger');
  check(await waitFor(card, /用 Google 账号登录/, 4000), '退出后回到登录');
  check(errors.length === 0, '页面没有脚本错误', errors.join('\n'));
} catch (err) {
  bad++; fails.push(String(err)); console.log('ERR', err);
} finally {
  console.log(`\n通过 ${ok}，失败 ${bad}${fails.length ? '：\n- ' + fails.join('\n- ') : ''}`);
  if (bad) console.log(relayLog.split('\n').slice(-30).join('\n'));
  try { a.close(); } catch {}
  chrome.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' }); else relay.kill();
  setTimeout(() => process.exit(bad ? 1 : 0), 500);
}
