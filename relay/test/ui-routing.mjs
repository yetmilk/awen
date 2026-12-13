// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：设置 → 按能力分工。
// 入口和首次提示、出厂来源（带调研日期）、两家都有时的选型号面板（原始型号 ID，按家 + 来源分组）、让 AI 重新调研（进行中 → 结果带来源和可信度、几家意见不同）、
// 采纳勾选的、逐行手动改、恢复出厂（先确认）；只有一家时的提示和低可信度。电脑端是假的（按 research_run 回进度和结果）。
// 用法（在 relay 目录）：node test/ui-routing.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）；截图在 ../out/routing-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-routing-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 假电脑端：上报 providers；收到 research_run 就报进度、过一会交结果
const SRC = [{ title: 'arena.ai WebDev 榜', url: 'https://arena.ai/leaderboard/code/webdev', date: '2026-12-10' }];
const ANSWERS = {
  claude: { summary: 'Claude 看来：编程和网页 Claude 略强，画图交给 GPT Image', recs: [
    { role: 'code', model: 'claude-opus-5-5', reason: '编程榜第一，和 GPT 差距约 1 分', confidence: 'mid', sources: SRC },
    { role: 'ui', model: 'claude-opus-5-5', reason: '网页榜并列第一', confidence: 'mid', sources: SRC },
    { role: 'art', model: 'gpt-image-2', reason: '文生图榜第一；Claude 不能生图', confidence: 'high', sources: SRC },
    { role: 'vision', model: 'claude-sonnet-5-5', reason: '各家差不多，Claude 会员额度有富余', confidence: 'low', sources: SRC },
    { role: 'secretary', model: 'claude-opus-5-5', reason: '中文对话更稳', confidence: 'low', sources: SRC },
    { role: 'light', model: 'gpt-6.2-mini', reason: '轻活用最便宜的', confidence: 'mid', sources: SRC },
  ] },
  openai: { summary: 'GPT 看来：差不多时用便宜的', recs: [
    { role: 'code', model: 'claude-opus-5-5', reason: '编程榜 Claude 略领先', confidence: 'mid', sources: SRC },
    { role: 'ui', model: 'claude-opus-5-5', reason: '网页榜 Claude 居前', confidence: 'mid', sources: SRC },
    { role: 'art', model: 'gpt-image-2', reason: '文生图榜第一', confidence: 'high', sources: SRC },
    { role: 'vision', model: 'claude-sonnet-5-5', reason: '差不多，用有额度的', confidence: 'low', sources: SRC },
    { role: 'secretary', model: 'gpt-6.2', reason: '同样好、便宜一半', confidence: 'low', sources: SRC },
    { role: 'light', model: 'gpt-6.2-mini', reason: '最便宜', confidence: 'mid', sources: SRC },
  ] },
};
const runs = [];
const mkAgent = async (id, name, providers) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'research_run') {
      runs.push({ machine: id, ...m });
      a.send(JSON.stringify({ t: 'research_progress', reqId: m.reqId, step: 'official' }));
      setTimeout(() => a.readyState === 1 && a.send(JSON.stringify({ t: 'research_done', reqId: m.reqId, ok: true, output: ANSWERS[m.provider], model: m.provider === 'claude' ? 'claude-opus-5-5' : 'gpt-6.2' })), 3500);
    } else if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'game', name: 'game', path: '/x/game', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'providers', 'research'] }));
  a.send(JSON.stringify({ t: 'providers', providers }));
  return a;
};
const mac = await mkAgent('mac', 'MacBook Pro', [{ id: 'claude', label: 'Claude', ready: true, auth: 'subscription', canResearch: true, note: '已登录', models: [{ provider: 'claude', source: 'anthropic_api', at: Date.now(), models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map((id) => ({ id, kind: 'text' })) }] }]);
let pc = await mkAgent('pc', '家里台式机', [{ id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'api_key', canResearch: true, canImage: true, note: 'ChatGPT 账号已登录 · API Key 已填', models: [{ provider: 'openai', source: 'openai_api', at: Date.now(), models: [{ id: 'gpt-6.2', kind: 'text' }, { id: 'gpt-6.2-mini', kind: 'text' }, { id: 'gpt-image-2', kind: 'image' }, { id: 'whisper-1', kind: 'other' }] }] }]);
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
// 整页截图：页面在 #settings-page 里滚动，临时把视口拉高到内容的高度再截
const shot = async (name, full = true) => {
  if (full) await sleep(2800); // 等提示条消失
  const h = full ? await ev(`(() => { const p = document.querySelector('#settings-page'); return Math.max(844, Math.ceil((p?.scrollHeight ?? 0) + (p?.getBoundingClientRect().top ?? 0) + 20)); })()`) : 844;
  if (h > 844) { await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: h, deviceScaleFactor: 2, mobile: true }); await sleep(300); }
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  if (h > 844) { await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(200); }
  fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' });
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const reload = async () => { await cmd('Page.reload', { ignoreCache: true }); await sleep(2200); };
await cmd('Page.navigate', { url: `${base}/#/settings` }); await sleep(300); await reload();
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  await tapXY(r.x, r.y);
  return r;
}
// 分工表显示友好名（modelpick.js 的 mpName）：比较时把原始 ID 换成友好名
const NAME = { 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5', 'gpt-6.2': 'GPT-6.2', 'gpt-6.2-mini': 'GPT-6.2 Mini', 'gpt-image-2': 'GPT Image 2' };
const chip = async (role) => { const t = await ev(`document.querySelector('[data-action=rt-pick][data-role=${role}] code')?.textContent`); return Object.keys(NAME).find((k) => NAME[k] === t) ?? t; };
// 选型号面板（方案 C）：先在当前页找卡片，没有就换到 OpenAI 页，再没有就展开“更多型号”
const cardIds = (sel = '.mpc-card') => ev(`[...document.querySelectorAll('dialog[open] ${sel}')].filter(b => !b.disabled).map(b => b.dataset.id).join('|')`);
const pick = async (role, id) => {
  await tap(`[data-action=rt-pick][data-role=${role}]`);
  const has = () => ev(`!!document.querySelector('dialog[open] [data-id="${id}"]')`);
  if (!(await has())) await tap('dialog[open] [data-tab=openai]');
  if (!(await has())) await tap('dialog[open] [data-more]');
  await tap(`dialog[open] [data-id="${id}"]`); await sleep(500);
};
const closeSheet = () => ev(`(() => { const d = document.querySelector('dialog[open]'); d?.dispatchEvent(new Event('cancel', { cancelable: true })); return 1; })()`).then(() => sleep(400));
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const body = () => ev(`document.querySelector('#view')?.innerText ?? ''`);
const sheetText = () => ev(`document.querySelector('dialog[open]')?.innerText ?? ''`);
const waitFor = async (re, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (re.test(await body())) return true; await sleep(250); } return false; };

try {
  // 1. 设置首页的入口
  check(await waitFor(/按能力分工/), '设置首页有“按能力分工”一行');
  check(/出厂默认（调研于 2026-12-12）/.test(await body()), '入口摘要写出厂默认和调研日期');
  await tap('a.sg-row', '按能力分工');
  check(await waitFor(/什么活交给谁/), '进入分工设置页');
  let t = await body();
  check(/当前来源：出厂默认/.test(t) && /依据 2026-12-12 的调研/.test(t), '来源框：出厂默认 + 调研日期');
  check(/会用你自己连上的模型联网查/.test(t), '首次进来有一句提示');
  check(/写代码 \/ 修 bug/.test(t) && /美术 \/ 画图/.test(t) && /秘书（和你聊天）/.test(t), '分工表各行都在');
  check(/Claude[\s\S]*ChatGPT \/ OpenAI/.test(t) && /MacBook Pro/.test(t) && /家里台式机/.test(t), '已连接的模型账号：两家、在哪台电脑');
  check(!/只连了/.test(t), '两家都有时没有“只连了一家”的提示');
  check((await chip('code')) === 'claude-opus-5-5' && (await chip('art')) === 'gpt-image-2' && (await chip('light')) === 'claude-sonnet-5-5', '分工表显示友好名（出厂推荐按各电脑的列表现算）', [await chip('code'), await chip('art'), await chip('light')].join());
  check(!/旗舰|Opus（|GPT（/.test(t), '没有加工过的名字');
  await tap('[data-action=rt-pick][data-role=code]');
  let pk = await sheetText();
  check(/Claude/.test(pk) && /OpenAI（Codex）/.test(pk) && !(await ev(`!!document.querySelector('dialog[open] input')`)), '选型号面板：按 Claude / OpenAI 分页，没有输入框', pk.slice(0, 400));
  check((await cardIds()) === '|claude-opus-5-5|claude-sonnet-5-5|claude-haiku-5-5' && /Opus 5\.5[\s\S]*最强/.test(pk), 'Claude 页：出厂推荐 + 友好名卡片（带一句话说明）', await cardIds());
  await tap('dialog[open] [data-tab=openai]');
  check((await cardIds()) === 'gpt-6.2|gpt-6.2-mini', 'OpenAI 页：只列能写代码的文字型号', await cardIds());
  await tap('dialog[open] [data-more]');
  const raws = await ev(`[...document.querySelectorAll('dialog[open] .mpc-raw')].map(b => b.dataset.id + (b.disabled ? '-' : '+')).join('|')`);
  check(raws === 'gpt-6.2+|gpt-6.2-mini+|gpt-image-2-|whisper-1-', '“更多型号”里列原始 ID，画图 / 其他的灰掉', raws);
  await shot('routing-picker', false);
  await closeSheet();
  await tap('[data-action=rt-pick][data-role=art]');
  const artC = await cardIds();
  await tap('dialog[open] [data-tab=openai]');
  const artO = await cardIds();
  check(artC === '|svg' && artO === 'gpt-image-2', '画图那行只有出厂推荐、SVG 和画图型号', `${artC} / ${artO}`);
  await closeSheet();
  await tap('.rt-fac-h');
  check(/调研于 2026-12-12/.test(await body()) && /arena\.ai/.test(await body()), '出厂参考展开：带日期和来源');
  await shot('routing-settings');

  // 2. 让 AI 重新调研 → 进行中
  await tap('[data-action=rt-research]');
  check(await waitFor(/AI 正在调研/), '点了按钮进入“调研中”');
  t = await body();
  check(/各查一遍再互相核对/.test(t) && /几家交叉核对/.test(t), '两家都有：交叉核对');
  check(runs.length === 2 && runs.map((r) => r.provider).sort().join() === 'claude,openai', '两台电脑各收到一份调研', JSON.stringify(runs.map((r) => r.provider)));
  check(runs.every((r) => r.today && Array.isArray(r.providers) && r.providers.length === 2), '调研请求带日期和能用的几家');
  await shot('routing-running', false);

  // 3. 结果：自动切过去
  check(await waitFor(/调研结果|和现在不同/, 12000), '做完自动显示结果');
  t = await body();
  check(/由 claude-opus-5-5 \+ gpt-6.2 调研/.test(t), '结果写明谁调研的', t.slice(0, 300));
  check(/几家意见不同/.test(t) && /同样好、便宜一半/.test(t), '秘书那行：两家意见不同，列出各自理由');
  check(/可信度 中/.test(t) && /可信度 高/.test(t), '每条带可信度');
  await tap('.rt-lk');
  check(/arena\.ai WebDev 榜/.test(await body()), '点“来源”展开看来源');
  const checked = await ev(`[...document.querySelectorAll('[data-rt-pick]')].filter(c => c.checked).map(c => c.dataset.rtPick).join(',')`);
  check(checked.split(',').sort().join() === 'light,vision', '和现在不同的默认勾上', checked);
  await ev(`(() => { const c = document.querySelector('[data-rt-pick=vision]'); c.click(); return c.checked; })()`);
  await ev(`(() => { const r = document.querySelector('[data-rt-opt=secretary][value="gpt-6.2"]'); r.click(); return r.checked; })()`);
  await shot('routing-result');
  await tap('[data-action=rt-adopt]');
  check(await waitFor(/当前来源：AI 推荐/), '采纳后回到分工表，来源变成 AI 推荐');
  t = await body();
  check(/由 claude-opus-5-5 \+ gpt-6.2 联网调研/.test(t), '来源框写明哪天谁调研的');
  check((await chip('light')) === 'gpt-6.2-mini', '勾了的（轻活）改了');
  check((await chip('vision')) === 'gpt-6.2', '没勾的（看截图）没改');
  check((await chip('secretary')) === 'gpt-6.2', '意见不同的按选的改');

  // 4. 逐行手动改
  await pick('code', 'gpt-6.2');
  t = await body();
  check(/你改了 1 项/.test(t), '手动改一行：来源写“你改了 1 项”');
  check((await chip('code')) === 'gpt-6.2' && (await ev(`document.querySelector('[data-role=code]').closest('.rt-row').innerText`)).includes('你改的'), '改了的那行标“你改的”');
  await shot('routing-adopted');

  // 5. 恢复出厂（先确认）
  await tap('[data-action=rt-factory]');
  check(/恢复出厂默认？/.test(await sheetText()), '恢复出厂先弹确认');
  await tap('dialog[open] .sheet-item.danger');
  check(await waitFor(/当前来源：出厂默认/), '确认后回到出厂默认');
  check((await chip('code')) === 'claude-opus-5-5', '写代码回到出厂的 claude-opus-5-5');

  // 6. 只有一家：ChatGPT 那台断开
  pc.close();
  await sleep(500);
  await reload();
  check(await waitFor(/只连了 Claude/), '只有 Claude：提示只在 Claude 的模型之间分');
  t = await body();
  check((await chip('art')) === 'SVG / 网页（不用画图模型）' && /画图做不了，用 SVG/.test(t), '画图那行出厂推荐变成 SVG（没有能画图的型号）');
  await tap('[data-action=rt-pick][data-role=code]');
  check(!/gpt-6\.2|GPT|OpenAI/.test(await sheetText()), '没连的那家不出现在选型号面板里');
  await closeSheet();
  check(/连接其他模型/.test(t), '有“连接其他模型”的入口');
  await shot('routing-single');
  await tap('[data-action=rt-research]');
  check(await waitFor(/只能由它自己调研/), '只有一家调研：提示可信度较低');
  check(await waitFor(/只有一家模型参与调研/, 12000), '结果页也提示可信度较低');
  check(/整体可信度 较低/.test(await body()), '结果标“较低”');
  await tap('[data-action=rt-drop]');
  check(await waitFor(/当前来源：出厂默认/), '先不用：表不变');
  check(errors.length === 0, '页面没有脚本错误', errors.join('\n'));
} catch (err) {
  bad++; fails.push(String(err)); console.log('ERR', err);
} finally {
  console.log(`\n通过 ${ok}，失败 ${bad}${fails.length ? '：\n- ' + fails.join('\n- ') : ''}`);
  if (bad) console.log(relayLog.split('\n').slice(-30).join('\n'));
  try { mac.close(); pc.close(); } catch {}
  chrome.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' }); else relay.kill();
  setTimeout(() => process.exit(bad ? 1 : 0), 500);
}
