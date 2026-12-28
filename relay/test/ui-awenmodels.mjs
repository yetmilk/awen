// 真浏览器检查（本机 Chrome，无头，390 宽 + 1280 电脑宽）：设置 → AI 模型 → Awen 后台的活（public/awenmodels.js）。
// 收起时一行（出厂默认走同厂低档 / N 类单独设了）；展开六行，每行默认“默认省流（同厂低档）”；点一行弹选型号面板（第一项“默认省流”，在聊天型号那一家的标签下），选了发 set_awen_models；
// 在聊天里让 Awen 改（假电脑端回 set_my_model）的行标“你在聊天里说的”。电脑端是假的。
// 用法（在 relay 目录）：node test/ui-awenmodels.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）；截图在 ../out/awenmodels-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-awenmodels-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：Mac 只有 Claude（API Key 列表）；台式机有 Claude 订阅 + ChatGPT 订阅（Codex 缓存）。记下发给台式机的 run
const runs = [];
let supPlan = null;
const mkAgent = async (id, name, providers, extra = []) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'run') runs.push({ machine: id, ...m });
    if (m.t === 'sup_run' && m.trigger === 'user' && supPlan) { const p = supPlan; supPlan = null;
      a.send(JSON.stringify({ t: 'sup_call', reqId: 'c' + Date.now(), roundId: m.roundId, tool: 'set_my_model', args: p }));
      setTimeout(() => a.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '改好了' })), 400); }
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: `${id}-game`, name: `${id}-game`, path: `/x/${id}`, isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'secretary_codex', ...extra] }));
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
// 第三台：装了 Gemini CLI、电脑端新版（报 secretary_gemini）
await mkAgent('nb', '工作笔记本', [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', note: '已登录', models: [claudeList('anthropic_oauth', ['claude-opus-5-5', 'claude-sonnet-5-5'])] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-3.5-flash', kind: 'text' }, { id: 'gemini-3.1-pro-preview', kind: 'text' }] }] },
], ['gemini_worker', 'secretary_gemini']);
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
  const awenText = () => ev(`[...document.querySelectorAll('.awm-head, .awm-job')].map(e => e.textContent.replace(/[ \\n]+/g, ' ')).join(' | ')`);
  await go('#/settings/model');
  check(/Awen 辅助与后台活.*出厂默认走同厂低档.*分开设/.test(await awenText()), '收起时一行：出厂默认走同厂低档', await awenText());
  await tap('[data-action=awen-jobs-toggle]');
  const t1 = await awenText();
  check((await ev(`document.querySelectorAll('.awm-job').length`)) === 6, '展开六行');
  const rows1 = t1.split(' | ').slice(1);
  check(['快速查询', '后台回传和定时唤醒', '事项有动静时看一眼', '判断要不要你验收', '替系统转告你', '回看你的话、改规矩'].every((l, i) => rows1[i]?.startsWith(l) && /默认省流（同厂低档）/.test(rows1[i])), '六行各是哪类活，默认都是默认省流（同厂低档）', t1);
  await shot('awenmodels-open');
  let m = events.length;
  await tap('[data-action=awen-job-pick][data-job=accept]');
  const sh = await sheetText();
  check(/判断要不要你验收/.test(sh) && /默认省流（自动选同厂低档快模型）/.test(sh) && /按「claude-opus-5-5」所在厂家/.test(sh), '面板：标题和“默认省流”默认项', sh.slice(0, 200));
  await shot('awenmodels-sheet');
  await tap('dialog[open] [data-id="claude-sonnet-5-5"]'); await sleep(600);
  check(wsSent(m, /"t":"set_awen_models".*"accept":"claude-sonnet-5-5"/), '选了发 set_awen_models');
  check(await until(`/判断要不要你验收[\\s\\S]*claude-sonnet-5-5/.test(document.querySelector('.awm-job [data-job=accept]')?.closest('.awm-job')?.innerText ?? '')`), '那行显示新型号');
  check(/1 类单独设了/.test(await awenText()), '头一行显示 1 类单独设了', await awenText());
  // 改回默认
  m = events.length;
  await tap('[data-action=awen-job-pick][data-job=accept]');
  await tap('dialog[open] [data-id=""]'); await sleep(600);
  check(wsSent(m, /"t":"set_awen_models".*"accept":null/), '选“默认省流”发 null');
  check(await until(`/出厂默认走同厂低档/.test(document.querySelector('.awm-head')?.innerText ?? '')`), '又都是出厂默认');

  // Gemini：面板里有 Gemini 标签，列原始编号，能选
  m = events.length;
  await tap('[data-action=awen-job-pick][data-job=manager]');
  await tap('dialog[open] [data-tab=google]'); await sleep(400);
  check(/gemini-3\.5-flash/.test(await cards()) && /gemini-3\.1-pro-preview/.test(await cards()), 'Gemini 标签：列原始编号、能选', await raws());
  await shot('awenmodels-gemini');
  await tap('dialog[open] [data-id="gemini-3.1-pro-preview"]'); await sleep(600);
  check(wsSent(m, /"t":"set_awen_models".*"manager":"gemini-3.1-pro-preview"/), '选 Gemini 发 set_awen_models');
  check(await until(`/事项有动静时看一眼[\\s\\S]*gemini-3.1-pro-preview/.test(document.querySelector('[data-job=manager]')?.closest('.awm-job')?.innerText ?? '')`), '那行显示 gemini-3.1-pro-preview', await awenText());
  // 改回默认：面板停在 Gemini 标签，“默认省流”在聊天型号那一家（Claude）的标签下
  m = events.length;
  await tap('[data-action=awen-job-pick][data-job=manager]');
  await tap('dialog[open] [data-tab=claude]');
  await tap('dialog[open] [data-id=""]'); await sleep(600);
  check(wsSent(m, /"t":"set_awen_models".*"manager":null/), '从 Gemini 改回“默认省流”发 null');

  // 聊天里让 Awen 改：标“你在聊天里说的”
  supPlan = { job: 'voice', model: 'gpt-6.2-sol' };
  await ev(`(() => { const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws?role=client&token=' + localStorage.getItem('rc_token')); ws.onopen = () => ws.send(JSON.stringify({ t: 'sup_send', text: '转告我的话用 gpt-6.2-sol' })); return 1; })()`);
  check(await until(`/你在聊天里说的/.test(document.querySelector('[data-job=voice]')?.closest('.awm-job')?.innerText ?? '')`, 10000), '聊天里改的那行标“你在聊天里说的”', await awenText());
  check(/替系统转告你[^|]*gpt-6.2-sol/.test(await awenText()), '那行是 gpt-6.2-sol', await awenText());
  await shot('awenmodels-said');

  // 电脑宽度
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  check((await ev(`document.querySelectorAll('.awm-job').length`)) === 6, '电脑宽度：六行都在');
  await shot('awenmodels-desktop');
  check(!errors.length, '页面没有脚本错误', errors.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err.stack);
} finally {
  chrome.kill(); relay.kill();
  console.log(`\n通过 ${ok}，失败 ${bad}`);
  if (bad) console.log(relayLog.slice(-2000));
  process.exit(bad ? 1 : 0);
}
