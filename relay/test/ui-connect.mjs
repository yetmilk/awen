// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：设置 → 模型账号（方案 B：每台电脑一张卡）。
// 订阅登录：装 Codex → 开始登录 → 显示网址和验证码 → 电脑报“已登录”；API Key：手机上用电脑的公钥加密后发出，
// 假电脑端用私钥解开核对；服务器的日志和数据目录里找不到 Key；旧版电脑端、离线电脑的提示。
// 电脑端是假的（按 openai_connect 回 connect_state）。不用真账号、不花钱。
// 用法（在 relay 目录）：node test/ui-connect.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）；截图在 ../out/connect-*.png
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-connect-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：有一对 RSA 钥匙（公钥报给手机），按 openai_connect 改状态
const KEY = 'sk-test-' + 'Ab9_'.repeat(10) + 'zZ42'; // 测试用的假 Key（不是真的）
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const seen = []; let gotKey = '';
const claudeP = { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'claude', source: 'anthropic_api', at: Date.now(), models: [{ id: 'claude-opus-5-5', kind: 'text' }, { id: 'claude-sonnet-5-5', kind: 'text' }] }] };
const mkAgent = async (id, name, features, providers, state) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const st = state ? { ...state } : null;
  const push = () => { a.send(JSON.stringify({ t: 'connect_state', state: st })); };
  const oa = () => {
    const ps = [claudeP];
    if (st?.chatgpt || st?.apiKey) ps.push({ id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: st.apiKey ? 'api_key' : 'subscription', canImage: true, models: [
      ...(st.chatgpt ? [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-6.2-sol', kind: 'text' }, { id: 'gpt-6.1-terra', kind: 'text' }] }] : []),
      ...(st.apiKey ? [{ provider: 'openai', source: 'openai_api', at: Date.now(), models: [{ id: 'gpt-6.2', kind: 'text' }, { id: 'gpt-image-2', kind: 'image' }, { id: 'whisper-1', kind: 'other' }] }] : []),
    ] });
    a.send(JSON.stringify({ t: 'providers', providers: ps }));
  };
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t !== 'openai_connect') { if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); return; }
    seen.push({ machine: id, action: m.action, enc: m.enc });
    const reply = (data, error) => a.send(JSON.stringify(error ? { t: 'reply', reqId: m.reqId, ok: false, error } : { t: 'reply', reqId: m.reqId, ok: true, data }));
    if (m.action === 'install_codex') {
      st.codex = { installed: false, installing: true }; push(); reply({ started: true });
      setTimeout(() => { st.codex = { installed: true, version: '0.99.0' }; push(); }, 1500);
    } else if (m.action === 'login_start') {
      st.login = { phase: 'starting' }; push(); reply({ started: true });
      setTimeout(() => { st.login = { phase: 'code', url: 'https://auth.openai.com/codex/device', code: 'WXYZ-1234', expiresAt: Date.now() + 15 * 60_000 }; push(); }, 800);
    } else if (m.action === 'set_key') {
      try {
        gotKey = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(m.enc, 'base64')).toString();
      } catch (err) { return reply(null, '解不开：' + err.message); }
      st.apiKey = { tail: gotKey.slice(-4), from: 'secrets' }; st.test = { which: 'key', ok: true, at: Date.now(), message: 'Key 能用：拿到 3 个型号' };
      push(); oa(); reply({ tail: gotKey.slice(-4), models: 3 });
    } else if (m.action === 'test_key') { st.test = { which: 'key', ok: true, at: Date.now(), message: '连接正常' }; push(); reply({ ok: true }); }
    else if (m.action === 'remove_key') { delete st.apiKey; delete st.test; push(); oa(); reply({}); }
    else reply({});
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'game', name: 'game', path: '/x/game', isGit: true }], running: [], features }));
  a.send(JSON.stringify({ t: 'providers', providers: [claudeP] }));
  if (st) push();
  a.finishLogin = () => { st.login = { phase: 'done' }; st.chatgpt = true; push(); oa(); };
  return a;
};
const pc = await mkAgent('pc', '家里台式机', ['lead', 'providers', 'research', 'connect', 'codex_worker', 'image_gen'], null, { pubKey: pub, codex: { installed: false }, chatgpt: false });
const old = await mkAgent('old', '旧笔记本', ['lead', 'providers'], null, null);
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
const shot = async (name) => {
  await sleep(600);
  const h = await ev(`(() => { const p = document.querySelector('#settings-page'); return Math.max(844, Math.ceil((p?.scrollHeight ?? 0) + (p?.getBoundingClientRect().top ?? 0) + 20)); })()`);
  if (h > 844) { await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: h, deviceScaleFactor: 2, mobile: true }); await sleep(300); }
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  if (h > 844) { await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(200); }
  fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
await cmd('Page.navigate', { url: `${base}/#/settings` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2200);
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150); await tapXY(r.x, r.y); return r;
}
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const body = () => ev(`document.querySelector('#view')?.innerText ?? ''`);
const card = (id) => ev(`document.querySelector('[data-cn-m="${id}"]')?.innerText ?? ''`);
const waitFor = async (fn, re, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (re.test(await fn())) return true; await sleep(250); } return false; };

try {
  // 1. 入口
  await tap('a.sg-row', 'AI 模型');
  check(await waitFor(body, /模型账号和额度/), 'AI 模型里有账号和额度入口');
  await tap('a.sg-row', '模型账号');
  check(await waitFor(body, /只在那台电脑上用/), '进入模型账号页，说明账号接在哪台就在哪台生效');
  let t = await body();
  check(/家里台式机/.test(t) && /旧笔记本/.test(t), '每台电脑一张卡');
  // 手机上 12-19 起所有电脑的账号放一页（setmobile.js），不用先点进某台电脑
  check(/电脑端是旧版/.test(await body()), '旧版电脑端：提示先更新');
  t = await card('pc');
  check(/Claude[\s\S]*Anthropic[\s\S]*2 个型号/.test(await body()), 'Claude 那行标出型号列表的来源和个数', t);
  check(/还没接入/.test(t), 'ChatGPT / OpenAI 那行：还没接入');
  await shot('connect-cards');

  // 2. 订阅登录：先装 Codex
  await tap('[data-action=cn-open][data-m=pc]');
  t = await card('pc');
  check(/订阅登录/.test(t) && /API Key/.test(t), '展开后两种方式：订阅登录 / API Key');
  check(/先在这台电脑上装好它/.test(t), '没装 Codex：先说要装');
  await tap('[data-action=cn-do][data-a=install_codex]');
  check(await waitFor(() => card('pc'), /正在电脑上安装 Codex/, 3000), '安装中显示进度');
  check(await waitFor(() => card('pc'), /Codex 0\.99\.0 已装/, 8000), '装好后自动刷新：显示装好的版本');
  check(await ev(`!!document.querySelector('[data-action=cn-do][data-a=login_start]')`), '出现“开始登录”按钮');
  await tap('[data-action=cn-do][data-a=login_start]');
  check(await waitFor(() => card('pc'), /WXYZ-1234/, 8000), '登录：显示验证码');
  t = await card('pc');
  check(/https:\/\/auth\.openai\.com\/codex\/device/.test(t) && /打开登录页/.test(t), '显示登录页地址和“打开登录页”');
  check(/约 1[45] 分钟内有效/.test(t), '写明有效期');
  await shot('connect-device-code');
  pc.finishLogin();
  check(await waitFor(() => card('pc'), /已用 ChatGPT 账号登录/, 8000), '电脑报登录成功后自动显示“已登录”');
  check(await waitFor(() => card('pc'), /Codex 自带的型号列表[\s\S]*|codex|2 个型号/, 3000), '订阅的型号列表显示出来');

  // 3. API Key：加密后发出
  await tap('[data-action=cn-tab][data-m=pc][data-v=key]');
  check(/platform\.openai\.com\/api-keys/.test(await card('pc')), 'Key 步骤：去哪拿');
  check(/公钥加密/.test(await card('pc')), '说明 Key 怎么保护');
  await tap('[data-cn-key=pc]');
  await ev(`(() => { const i = document.querySelector('[data-cn-key=pc]'); i.value = 'not-a-key'; return 1; })()`);
  await tap('[data-action=cn-setkey]');
  check(seen.filter((s) => s.action === 'set_key').length === 0, '格式不对的不发出去');
  await ev(`(() => { const i = document.querySelector('[data-cn-key=pc]'); i.value = ${JSON.stringify(KEY)}; return 1; })()`);
  check((await ev(`document.querySelector('[data-cn-key=pc]').type`)) === 'password', '输入框是密码框（不明文显示）');
  await tap('[data-action=cn-setkey]');
  check(await waitFor(() => card('pc'), /已保存 API Key（…zZ42）/, 8000), '保存后只显示末 4 位');
  const sk = seen.find((s) => s.action === 'set_key');
  check(sk && /^[A-Za-z0-9+/]+=*$/.test(sk.enc) && !sk.enc.includes('sk-'), '发给电脑的是密文', sk?.enc?.slice(0, 40));
  check(gotKey === KEY, '电脑用私钥解开就是填的 Key');
  check((await ev(`document.querySelector('[data-cn-key=pc]').value`)) === '', '保存后输入框清空');
  check(!(await ev(`document.body.innerHTML.includes(${JSON.stringify(KEY)})`)), '页面里找不到 Key');
  check(!(await ev(`JSON.stringify(localStorage).includes('sk-test')`)), 'localStorage 里没有 Key');
  check(/能画图/.test(await card('pc')), '有 Key 后标“能画图”');
  await shot('connect-key-saved');
  await tap('[data-action=cn-do][data-a=test_key]');
  check(await waitFor(() => card('pc'), /连接正常/, 4000), '测试连接显示结果');

  // 4. 服务器上没有 Key
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  check(!walk(data).some((f) => fs.readFileSync(f).includes(KEY)) && !relayLog.includes(KEY), '服务器数据目录和日志里都没有 Key');

  // 5. 删除 Key（先确认）
  await tap('[data-action=cn-rmkey]');
  check(/删除这台电脑上的 API Key？/.test(await ev(`document.querySelector('dialog[open]')?.innerText ?? ''`)), '删除先确认');
  await tap('dialog[open] .sheet-item.danger');
  check(await waitFor(() => card('pc'), /保存并测试/, 4000), '删除后回到填 Key');
  check(errors.length === 0, '页面没有脚本错误', errors.join('\n'));
} catch (err) {
  bad++; fails.push(String(err)); console.log('ERR', err);
} finally {
  console.log(`\n通过 ${ok}，失败 ${bad}${fails.length ? '：\n- ' + fails.join('\n- ') : ''}`);
  if (bad) console.log(relayLog.split('\n').slice(-30).join('\n'));
  try { pc.close(); old.close(); } catch {}
  chrome.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' }); else relay.kill();
  setTimeout(() => process.exit(bad ? 1 : 0), 500);
}
