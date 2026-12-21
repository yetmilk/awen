// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：全产品的“选模型”都用同一个选型号面板（public/modelpick.js，方案 C）。
// - 型号：分提供方直接列出全部原始编号。
// - 思考强度：输入框旁单独的胶囊，滑档选（只列这个型号能调的档）；型号不能调时不显示；选了随 create_session / set_model / set_supervisor 发出，
//   relay 转给电脑端的 run 里带 effort。
// 会话只列那台电脑上报的型号，秘书和负责 AI 两家都列（原始编号，leadmodel.js）；老设置里的别名（opus）显示成最新那个的原始编号。电脑端是假的。
// 用法（在 relay 目录）：node test/ui-modelpick.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）；截图在 ../out/modelpick-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-modelpick-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：Mac 只有 Claude（API Key 列表）；台式机有 Claude 订阅 + ChatGPT 订阅（Codex 缓存）。记下发给台式机的 run
const runs = [];
const mkAgent = async (id, name, providers) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'run') runs.push({ machine: id, ...m });
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: `${id}-game`, name: `${id}-game`, path: `/x/${id}`, isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'secretary_codex'] }));
  a.send(JSON.stringify({ t: 'providers', providers }));
  return a;
};
const ALL = ['low', 'medium', 'high', 'max'];
const claudeList = (source, ids) => ({ provider: 'claude', source, at: Date.now(), models: ids.map((id) => ({ id, kind: 'text', efforts: /haiku/.test(id) ? [] : ALL })) });
await mkAgent('mac', 'MacBook Pro', [{ id: 'claude', label: 'Claude', ready: true, auth: 'api_key', note: 'API Key', models: [claudeList('anthropic_api', ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])] }]);
await mkAgent('pc', '家里台式机', [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [claudeList('anthropic_oauth', ['claude-opus-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])] }, // 旧版 Opus 故意排在前面：卡片要按版本号挑最新的
  { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', note: 'ChatGPT 账号已登录', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: [{ id: 'gpt-6.2-sol', kind: 'text', efforts: ['low', 'medium', 'high'] }, { id: 'gpt-6.2-astra', kind: 'text', hidden: true }] }] },
]);
await sleep(400);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = []; const errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) { events.push(m); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' });
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const go = async (hash) => { await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2500); };
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els.at(-1); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  await tapXY(r.x, r.y);
  return r;
}
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const sheetText = () => ev(`[...document.querySelectorAll('dialog[open]')].at(-1)?.innerText ?? ''`);
const cards = () => ev(`[...document.querySelectorAll('dialog[open] .mpc-raw')].filter(b => !b.disabled).map(b => b.dataset.id).join('|')`);
const raws = () => ev(`[...document.querySelectorAll('dialog[open] .mpc-raw')].map(b => b.dataset.id).join('|')`);
const until = async (expr, ms = 6000) => { for (let t = 0; t < ms; t += 200) { if (await ev(expr)) return true; await sleep(200); } return false; };
const mark = () => events.length;
const wsSent = (from, re) => events.slice(from).some((e) => e.method === 'Network.webSocketFrameSent' && re.test(e.params.response.payloadData));
const txt = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const closeAll = () => ev(`(() => { for (const d of document.querySelectorAll('dialog[open]')) d.dispatchEvent(new Event('cancel', { cancelable: true })); return 1; })()`).then(() => sleep(400));
/** 强度滑档：点某一档，再点“完成” */
const pickEffort = async (name) => { await tap('dialog[open] .mpc-ticks button', name); await tap('dialog[open] .mpc-done'); await sleep(400); };

try {
  // 1. 新建会话（台式机的项目）：型号按钮显示“默认”，旁边有思考强度胶囊
  await go('#/');
  await until(`S.projects.some(p => p.machineId === 'pc' && !p.chat)`);
  const pid = await ev(`S.projects.find(p => p.machineId === 'pc' && !p.chat)?.id`);
  await go('#/new/' + encodeURIComponent(pid));
  check(await until(`!!document.querySelector('[data-action=new-model-pick]')`), '新建会话：模型是一个按钮');
  await ev(`(() => { const s = document.querySelector('#new-project'); if (s.value !== ${JSON.stringify(pid)}) { s.value = ${JSON.stringify(pid)}; s.dispatchEvent(new Event('change',{bubbles:true})); } return 1; })()`);
  check((await txt('#model-text')) === '默认', '新建会话：没选时显示“默认”');
  check(await until(`!!document.querySelector('[data-action=new-effort-pick]')`), '新建会话：有思考强度胶囊（默认型号能调）');
  await tap('[data-action=new-model-pick]');
  let pk = await sheetText();
  check(!(await ev(`!!document.querySelector('dialog[open] input')`)), '型号面板：没有输入框 / 搜索');
  check(/Claude/.test(pk) && /OpenAI（Codex）/.test(pk), '型号面板：Claude / OpenAI 分页', pk.slice(0, 300));
  check((await raws()) === '|claude-opus-5-1|claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5', 'Claude 页：默认、旧型号和最新型号直接列出', await raws());
  check(pk.includes('claude-opus-5-1') && !pk.includes('更多型号'), '原始编号无需展开');
  await shot('modelpick-new');
  await tap('dialog[open] [data-tab=openai]');
  check((await raws()) === 'gpt-6.2-sol|gpt-6.2-astra', 'OpenAI 页列出全部原始编号（含隐藏的）', await raws());
  await tap('dialog[open] .mpc-raw[data-id="gpt-6.2-sol"]');
  check((await txt('#model-text')) === 'gpt-6.2-sol' && (await ev(`localStorage.getItem('rc_model')`)) === 'gpt-6.2-sol', '新建会话：选了以后按钮显示原始编号、记住原始 ID', await txt('#model-text'));
  // 强度：gpt-6.2-sol 只能调低 / 中 / 高
  await tap('[data-action=new-effort-pick]');
  pk = await sheetText();
  check(/思考强度[\s\S]*gpt-6\.2-sol/.test(pk) && (await ev(`[...document.querySelectorAll('dialog[open] .mpc-ticks button')].map(b => b.textContent).join()`)) === '低,中,高', '强度滑档：只列这个型号能调的档', pk.slice(0, 200));
  await shot('modelpick-effort');
  await pickEffort('高');
  check((await ev(`localStorage.getItem('rc_effort')`)) === 'high' && /思考 高/.test(await txt('[data-action=new-effort-pick]')), '新建会话：强度选“高”，胶囊显示、记住', await txt('[data-action=new-effort-pick]'));

  // 2. 老设置里存的别名：显示成最新的原始编号
  await ev(`localStorage.setItem('rc_model', 'opus'); 1`);
  await go('#/new/' + encodeURIComponent(pid));
  check(await until(`document.querySelector('#model-text')?.textContent === 'claude-opus-5-5'`), '老设置的别名 opus：显示成 claude-opus-5-5', await txt('#model-text'));
  await ev(`localStorage.removeItem('rc_model'); localStorage.removeItem('rc_effort'); 1`);

  // 3. 会话：建的时候带强度，relay 转给电脑端；会话里换型号 / 强度发 set_model
  const sid = await ev(`request({ t: 'create_session', projectId: ${JSON.stringify(pid)}, text: '你好', effort: 'high' }).then(r => r.session.id).catch(e => 'ERR ' + e.message)`);
  check(sid && !/^ERR/.test(sid), '建了一个会话', sid);
  await sleep(500);
  check(runs.some((r) => r.sessionId === sid && r.effort === 'high'), '电脑端收到的 run 带 effort', JSON.stringify(runs.map((r) => r.effort)));
  await go('#/s/' + sid);
  check(await until(`!!document.querySelector('[data-action=s-model-pick]')`), '会话页：模型是一个按钮');
  check(await until(`/思考 高/.test(document.querySelector('[data-action=s-effort-pick]')?.textContent ?? '')`), '会话页：强度胶囊显示“思考 高”', await txt('[data-action=s-effort-pick]'));
  await tap('[data-action=s-model-pick]');
  check((await cards()) === '|claude-opus-5-1|claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5', '会话页面板：只列这台电脑的', await cards());
  let m = mark();
  await tap('dialog[open] .mpc-raw[data-id="claude-sonnet-5-5"]');
  await sleep(400);
  check(wsSent(m, /"t":"set_model".*"model":"claude-sonnet-5-5".*"effort":"high"/), '会话页：选了发 set_model（原始 ID + 现在的强度）');
  check(await until(`document.querySelector('#s-model')?.textContent === 'claude-sonnet-5-5'`), '会话页：按钮显示原始编号', await txt('#s-model'));
  m = mark();
  await tap('[data-action=s-effort-pick]');
  await pickEffort('低');
  check(wsSent(m, /"t":"set_model".*"effort":"low"/), '会话页：强度改“低”发 set_model');
  check(await until(`/思考 低/.test(document.querySelector('[data-action=s-effort-pick]')?.textContent ?? '')`), '会话页：强度胶囊跟着变', await txt('[data-action=s-effort-pick]'));
  // 换到不能调强度的 Haiku：强度胶囊消失，发出的 effort 是 null
  m = mark();
  await tap('[data-action=s-model-pick]');
  await tap('dialog[open] .mpc-raw[data-id="claude-haiku-5-5"]');
  await sleep(400);
  check(wsSent(m, /"model":"claude-haiku-5-5","effort":null/), '换到 Haiku：强度清掉');
  check(await until(`!document.querySelector('[data-action=s-effort-pick]')`), '换到 Haiku：不显示强度胶囊');
  await shot('modelpick-session');
  // /model 命令也打开同一个面板
  await ev(`pickModel(); 1`); await sleep(500);
  check(/换模型/.test(await sheetText()) && !!(await cards()), '/model：同一个面板');
  await closeAll();

  // 4. 设置 → 模型和工作方式：秘书两家都列；负责 AI 只写原始编号；强度一行
  await go('#/settings/swap');
  check(await until(`document.querySelector('#sw-billing')?.value === 'subscription'`), '默认只允许订阅兜底');
  for (const mode of ['off', 'subscription']) {
    m = mark();
    await ev(`document.querySelector('#sw-billing').value = '${mode}'; document.querySelector('#sw-billing').dispatchEvent(new Event('change',{bubbles:true})); 1`);
    await sleep(350);
    check(wsSent(m, new RegExp('"claudeFallback":"'+mode+'"')), '切换备用模型设置 ' + mode);
  }
  await go('#/settings/ai');
  check(await until(`!!document.querySelector('[data-action=lead-model-pick]')`), '设置：负责 AI 的模型是按钮');
  check(await until(`document.querySelector('[data-action=lead-model-pick] .mp-field-t')?.textContent === '默认 · claude-sonnet-5-5'`), '设置：负责 AI 默认显示原始编号“默认 · claude-sonnet-5-5”', await txt('[data-action=lead-model-pick] .mp-field-t'));
  check((await txt('[data-action=sup-model] .mp-field-t')) === '默认 · claude-opus-5-5', '设置：Awen 默认显示“默认 · claude-opus-5-5”', await txt('[data-action=sup-model] .mp-field-t'));
  check(!!(await ev(`document.querySelector('[data-action=sup-effort-pick]') && document.querySelector('[data-action=lead-effort-pick]')`)), '设置：Awen / 负责 AI 各有思考强度一行');
  await tap('[data-action=lead-model-pick]');
  pk = await sheetText();
  check(/负责 AI 的默认模型/.test(pk) && /OpenAI/.test(pk) && !!(await ev(`document.querySelector('dialog[open] .mpc-raw[data-id="claude-opus-5-5"]')`)), '负责 AI 面板：Claude / OpenAI 两页，列原始编号', pk.slice(0, 300));
  await shot('modelpick-lead');
  m = mark();
  await tap('dialog[open] .mpc-raw[data-id="claude-opus-5-5"]');
  await sleep(500);
  check(wsSent(m, /"leadModel":"claude-opus-5-5"/), '负责 AI：选了发 set_supervisor（原始 ID）');
  check(await until(`document.querySelector('[data-action=lead-model-pick] .mp-field-t')?.textContent === 'claude-opus-5-5'`), '负责 AI：设置页显示新选的', await txt('[data-action=lead-model-pick] .mp-field-t'));
  m = mark();
  await tap('[data-action=lead-effort-pick]');
  await pickEffort('超高');
  check(wsSent(m, /"leadEffort":"max"/), '负责 AI 强度：选“超高”发 leadEffort');
  check(await until(`/超高/.test(document.querySelector('[data-action=lead-effort-pick]')?.textContent ?? '')`), '负责 AI 强度：设置页显示', await txt('[data-action=lead-effort-pick]'));
  await tap('[data-action=sup-model]');
  check(/Awen 的模型/.test(await sheetText()) && /OpenAI/.test(await sheetText()), 'Awen 面板有 Claude 和 OpenAI');
  await tap('dialog[open] [data-tab=openai]');
  m = mark();
  await tap('dialog[open] .mpc-raw[data-id="gpt-6.2-sol"]');
  check(wsSent(m, /"model":"gpt-6.2-sol"/), 'Awen 可以选 Codex');
  await tap('[data-action=sup-model]');
  await tap('dialog[open] [data-tab=claude]');
  m = mark();
  await tap('dialog[open] .mpc-raw[data-id="claude-sonnet-5-5"]');
  await sleep(500);
  check(wsSent(m, /"model":"claude-sonnet-5-5"/), 'Awen：选了发 set_supervisor（原始 ID）');
  await tap('[data-action=light-model-pick]');
  await tap('dialog[open] [data-tab=openai]');
  m = mark();
  await tap('dialog[open] .mpc-raw[data-id="gpt-6.2-sol"]');
  check(wsSent(m, /"lightModel":"gpt-6.2-sol"/) &&
    await until(`document.querySelector('[data-action=light-model-pick] .mp-field-t')?.textContent === 'gpt-6.2-sol'`), '整理记忆可独立保存 Codex 型号');
  // 改回默认
  await tap('[data-action=lead-model-pick]');
  m = mark();
  await tap('dialog[open] .mpc-raw[data-id=""]');
  await sleep(500);
  check(wsSent(m, /"t":"set_supervisor"/) && !wsSent(m, /"leadModel":"claude/), '负责 AI：能改回默认');
  await go('#/settings/routing');
  check(await until(`document.querySelector('[data-action=sup-model] .mp-field-t')?.textContent === 'claude-sonnet-5-5'`), '旧链接打开 AI 模型仍显示 Awen 原始编号');

  // 5. 窗口大小变了也不报错
  await cmd('Emulation.setDeviceMetricsOverride', { width: 760, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  check(errors.length === 0, '页面没有报错', errors.join('\n'));
} catch (err) {
  check(false, '脚本出错', err.stack);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log(relayLog.slice(-1500));
  chrome.kill();
  relay.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
  setTimeout(() => process.exit(bad ? 1 : 0), 500);
}
