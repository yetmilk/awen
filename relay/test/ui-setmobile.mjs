// 真浏览器检查（本机 Chrome，无头，手机 390 宽 + 电脑 1280 宽）：手机设置按常见 App 的分法重新归类、最深两层（用户 12-19 定的 B 方案）。
// 手机：Awen 顶栏直接有设置；设置首页 账号卡 / 搜索 / AI 与模型 / 个性化 / 电脑与项目 / 通知 / 隐私与安全 / 关于；
// 模型账号一页列所有电脑，“添加账号”弹层选 Gemini 后直接展开登录（一共 5 下点到“用 Google 账号登录”）；电脑页直接看额度；
// 换页方向：设置里返回一律按“返回”播（以前同一深度的子页之间返回按“前进”播）；从抽屉点进去淡入；顶栏单独淡入淡出。
// 电脑端（1280 宽）设置不变。界面里不出现“工人”。
// 电脑端是假的（按 openai_connect 回 connect_state / providers）。
// 用法（在 relay 目录）：node test/ui-setmobile.mjs .；截图在 ../out/setmobile-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-setmobile-'));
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
const st = { codex: { installed: true, version: '0.177.1' }, chatgpt: true, gemini: { installed: true, version: '1.5.31', loggedIn: false } };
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
a.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'game', name: 'game', path: '/x/game', isGit: true }], running: [], features: ['lead', 'providers', 'research', 'connect', 'codex_worker', 'image_gen', 'gemini_worker', 'worktree', 'supervisor', 'secretary', 'sup_chat', 'manage_claude_accounts'] }));
providers(); push();
a.send(JSON.stringify({ t: 'usage', usage: { windows: [{ key: 'five_hour', label: '5 小时', percent: 42 }, { key: 'seven_day', label: '周', percent: 18 }] }, claudeAccounts: { active: 'default', profiles: [{ id: 'default', label: '默认', auth: 'signed_in', identity: 'me@example.com' }] } }));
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
let W = 390, H = 844, MOBILE = true;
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
await size(W, H, true);
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const open = async (h) => { await cmd('Page.navigate', { url: `${base}/${h}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2500); await rec(); };
// 记下每次换页的动画方向、顶栏有没有单独起名
const rec = () => ev(`(() => { window.__navs = []; const o = document.startViewTransition?.bind(document); if (!o || window.__wrapped) return 1; window.__wrapped = 1; document.startViewTransition = (cb) => { __navs.push(document.documentElement.dataset.nav + (document.querySelector('[data-vt-bar]') ? '+bar' : '')); return o(cb); }; return 1; })()`);
const navs = async () => { const v = await ev('JSON.stringify(window.__navs)'); await ev('window.__navs = []; 1'); return JSON.parse(v); };
await open('#/');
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


const hash = () => ev('location.hash');
const waitHash = async (re, ms = 5000) => { for (let t = 0; t < ms; t += 200) { if (re.test(await hash())) return true; await sleep(200); } return false; };
const noWorker = async (name) => check(!/工人|派活/.test(await body()), `${name}：没有“工人”“派活”`);

try {
  // 1. Awen 顶栏直接有设置
  check(await waitFor(() => ev(`document.querySelector('#sup-chat .bar [data-action=settings]')?.getClientRects().length ? 'y' : ''`), /y/), 'Awen 首页顶栏有设置按钮');
  let taps = 0;
  await click('#sup-chat .bar [data-action=settings]'); taps++;
  check(await waitHash(/^#\/settings$/), '点了进设置首页', await hash());
  await sleep(600);
  let t = await body();
  check(['AI 与模型', '个性化', '电脑与项目', '通知', '隐私与安全', '关于', '退出登录'].every((x) => t.includes(x)), '设置首页按新分组', t.slice(0, 400));
  check(await ev(`!!document.querySelector('.sg-acct') && !!document.querySelector('#sg-search')`), '最上面账号卡 + 搜索框');
  check(/claude-|默认/.test(await ev(`document.querySelector('#sup-model')?.innerText ?? ''`)), 'Awen 用的模型那行直接写着型号', await ev(`document.querySelector('#sup-model')?.innerText`));
  check(/5 小时 42%/.test(t), '电脑与额度那行直接写额度');
  await noWorker('设置首页');
  await shot('setmobile-home');
  // 搜索
  await ev(`(() => { const i = document.querySelector('#sg-search'); i.value = 'gemini'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  t = await ev(`document.querySelector('#sg-found')?.innerText ?? ''`);
  check(/模型账号/.test(t) && await ev(`document.querySelector('#sg-groups').hidden`), '搜“gemini”找到模型账号，其他分组先收起', t);
  await shot('setmobile-search');
  await ev(`(() => { const i = document.querySelector('#sg-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  check(!(await ev(`document.querySelector('#sg-groups').hidden`)), '清空搜索：分组回来');
  await navs();

  // 2. 登录 Gemini：设置 → 模型账号 → 添加账号 → Gemini → 用 Google 账号登录
  await click('a[href="#/settings/models"]'); taps++;
  check(await waitFor(body, /家里台式机/), '模型账号：不用先选电脑，直接列出电脑和账号');
  check(await ev(`!!document.querySelector('.sg-addacc')`), '最上面有“添加账号”');
  check((await navs())[0]?.startsWith('forward'), '进模型账号：前进动画');
  await noWorker('模型账号');
  await click('.sg-addacc'); taps++;
  t = await ev(`document.querySelector('dialog[open]')?.innerText ?? ''`);
  check(/Claude/.test(t) && /ChatGPT/.test(t) && /Gemini/.test(t), '添加账号弹层：选哪家', t);
  await ev(`[...document.querySelectorAll('dialog[open] .sheet-item')].find(b => b.innerText.includes('Gemini')).click(); 1`); taps++;
  await sleep(700);
  t = await card();
  check(/用 Google 账号登录/.test(t), '选了 Gemini（只有一台电脑，不用再选）：直接展开登录', t);
  await shot('setmobile-models');
  await click('[data-action=gm-do][data-a=gemini_login_start]'); taps++;
  check(await waitFor(card, /授权码/), '开始登录：出现贴授权码的输入框');
  check(taps === 5, `登录 Gemini 一共点 ${taps} 下（以前 7 下还要翻两屏）`);

  // 3. 返回方向：以前同一深度的子页之间返回按“前进”播
  await ev('history.back(); 1'); await waitHash(/^#\/settings$/); await sleep(700);
  check((await navs())[0]?.startsWith('back'), '模型账号返回设置首页：返回动画');
  await click('a[href="#/settings/pcs"]'); await sleep(700);
  await click('a[href="#/settings/m/pc"]'); await sleep(900);
  t = await body();
  check(/额度/.test(t) && /5 小时 42%/.test(t), '电脑页直接看额度', t.slice(0, 300));
  await noWorker('电脑页');
  await navs();
  await click('.sg-related a[href="#/settings/models/pc"]'); await sleep(900);
  check((await navs())[0]?.startsWith('forward'), '电脑页 → 那台电脑的模型账号：前进');
  await ev('history.back(); 1'); await waitHash(/^#\/settings\/m\/pc$/); await sleep(700);
  let n = await navs();
  check(n[0]?.startsWith('back'), '再返回电脑页：返回动画（以前按前进播）', JSON.stringify(n));
  check(n[0]?.endsWith('+bar'), '换页时顶栏单独一层（不跟着整页滑）', JSON.stringify(n));
  await click('.bar .back'); await waitHash(/^#\/settings\/pcs$/); await sleep(700);
  check((await navs())[0]?.startsWith('back'), '左上返回电脑列表：返回动画');

  // 3b. 手机上设置首页下面的页都是平级：互相跳不叠历史，返回直接回上一级（用户 12-18：返回只回上一级，navplan.js）
  await open('#/settings');
  await click('a[href="#/settings/model"]'); await sleep(900);
  await click('#settings-page a[href="#/settings/swap"]'); await sleep(900);
  check(await hash() === '#/settings/swap', 'AI 模型和分工 → 模型用不了时换谁', await hash());
  await click('.bar .back'); await sleep(900);
  check(await hash() === '#/settings', '平级页返回：回设置首页（上一级）', await hash());

  // 3c. 第一次打开就是设置深处的地址（通知、书签）：页面正常画出来，返回到上一级
  //     用安卓 App 的 UA：App 里没有 CloseWatcher，加载时就要垫一条上一级（initHistory → parentOf → settingsParent）
  await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 ErrandAndroid/0.1' });
  await cmd('Page.navigate', { url: 'about:blank' }); await sleep(300);
  await cmd('Page.navigate', { url: `${base}/#/settings/m/pc` }); await sleep(2500); await rec();
  check(await ev('history.length') >= 3 && await ev('history.state?.n') === 1, '安卓 App 冷启动：下面垫了一条上一级', await ev('JSON.stringify([history.length, history.state])'));
  check(/Awen 电脑端版本/.test(await body()), '冷启动直接打开电脑页：正常显示', (await body()).slice(0, 100));
  await click('.bar .back'); await sleep(900);
  check(await hash() === '#/settings/pcs', '冷启动的电脑页返回：回到电脑列表', await hash());

  await cmd('Emulation.setUserAgentOverride', { userAgent: '' });
  // 4. 我的规矩：上一级直接是设置首页
  await open('#/settings/memory');
  await click('.bar .back');
  check(await waitHash(/^#\/settings$/), '我的规矩返回：直接回设置首页（中间那页去掉了）', await hash());

  // 5. 从抽屉进设置：淡入（不和抽屉收起叠着滑）
  await open('#/');
  await click('#view .dr-btn'); await sleep(500);
  await click('#side a[href="#/settings"]');
  await waitHash(/^#\/settings$/); await sleep(600);
  n = await navs();
  check(n[0]?.startsWith('fade'), '从抽屉点设置：淡入', JSON.stringify(n));

  // 6. 其他页不出现“工人”
  for (const h of ['#/settings/model', '#/settings/projects', '#/settings/work', '#/settings/security', '#/settings/account']) { await open(h); await sleep(800); await noWorker(h); }


  // 7. 电脑端不变
  W = 1280; H = 860; MOBILE = false; await size(W, H, false);
  await open('#/settings');
  check(await ev(`!!document.querySelector('.sg-grid') && !document.querySelector('#sg-search')`), '电脑端设置首页照旧（没换成手机版）');
  await open('#/settings/models');
  check(await waitFor(body, /选一台电脑/), '电脑端模型账号照旧先选电脑');
  await shot('setmobile-desktop');
} catch (e) { check(false, '跑到一半出错', e.stack); }
check(!errors.length, '没有脚本报错', JSON.stringify(errors));
console.log(`\n${ok} 通过，${bad} 失败`);
if (bad) console.log('失败：', fails);
try { cdp.close(); } catch {}
chrome.kill(); relay.kill(); try { a.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
