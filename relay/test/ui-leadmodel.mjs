// 真浏览器检查（本机 Chrome，无头，390 宽触摸真点 + 1280 宽电脑网页）+ 端到端：事项负责 AI 选模型（relay/src/leadmodel.ts、public/leadmodel.js）。
// - 新建事项页像新会话：项目 / 电脑胶囊、负责 AI 的模型胶囊（原始编号）、输入框直接说要做什么
// - 选模型面板只列原始编号、全部列出；OpenAI 那页写明 MacBook Pro 连不上（ECONNRESET）、在台式机上跑
// - 选了 Codex：负责 AI 在能连上 OpenAI 的台式机上跑（不在连不上的 MacBook）；事项页输入框里的胶囊随时换，换了事项聊天里记一条、下一轮用新模型
// - 哪台都连不上：默认自动用 Claude 顶上（记一条）；设置成“停下来问我”时停着，聊天里给【改用 / 这一轮先用 / 等连上】
// - Codex 跑到一半报 ECONNRESET：这台电脑暂时不用 Codex，这一轮重跑（按设置用 Claude 顶上）
// - 秘书 create_task 带 model: "codex" → 事项的负责 AI 用最新的 Codex 型号；不带用默认
// 截图写到 out/ui-leadmodel-*.png
// 用法（在仓库根目录）：node relay/test/ui-leadmodel.mjs relay（CHROME=Chrome 可执行文件路径）
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const WIN = process.platform === 'win32';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-leadmodel-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relayOpts = { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] };
const relay = WIN ? spawn('npx tsx src/server.ts', { ...relayOpts, shell: true }) : spawn('npx', ['tsx', 'src/server.ts'], { ...relayOpts, detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const killRelay = () => {
  try {
    if (WIN) execSync(`taskkill /pid ${relay.pid} /T /F`, { stdio: 'ignore' });
    else process.kill(-relay.pid, 'SIGKILL');
  } catch {}
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// ---------- 假电脑：MacBook Pro（秘书在这台，连不上 OpenAI）、家里台式机（能连上） ----------
const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'done_mark', 'sup_images', 'providers', 'net', 'codex_worker', 'lead_codex', 'mem'];
const CLAUDE = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-1', 'claude-sonnet-4-5-20250929'];
const OPENAI = ['gpt-6.3-astra', 'gpt-6.2-codex', 'gpt-6.2', 'gpt-6.2-codex-mini', 'gpt-5.2-codex', 'o4-mini'];
const providers = () => [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_api', at: Date.now(), models: CLAUDE.map((id) => ({ id, kind: 'text', efforts: /haiku/.test(id) ? [] : ['low', 'medium', 'high', 'max'] })) }] },
  { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: Date.now(), models: OPENAI.map((id) => ({ id, kind: 'text', name: id.toUpperCase(), efforts: ['low', 'medium', 'high'] })) }] },
];
const netMsg = (openaiOk) => ({ t: 'net', net: { ok: true, at: Date.now(), engines: [{ engine: 'claude', label: 'Claude API', ok: true, at: Date.now() }, { engine: 'openai', label: 'OpenAI / Codex', ok: openaiOk, at: Date.now(), ...(openaiOk ? {} : { kind: 'unreachable', reason: '连不上 OpenAI / Codex（ECONNRESET）' }) }] } });
const agentMsgs = [];
const agents = {};
const replies = new Map();
let rq = 0;
function mkAgent(id, name, projects) {
  return new Promise((resolve) => {
    const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
    a.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      const m = JSON.parse(e.data);
      agentMsgs.push({ ...m, _machine: id });
      if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
      if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
    };
    a.onopen = () => {
      a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects, running: [], features: FEATURES }));
      a.send(JSON.stringify({ t: 'synced' }));
      a.send(JSON.stringify({ t: 'providers', providers: providers() }));
      resolve(a);
    };
  });
}
agents.mac = await mkAgent('mac', 'MacBook Pro', [{ id: 'chat', name: '普通对话', path: '/Users/me/chat', isGit: false, chat: true }, { id: 'errand', name: 'errand', path: '/Users/me/errand', isGit: true }]);
agents.pc = await mkAgent('pc', '家里台式机', [{ id: 'chat', name: '普通对话', path: 'D:/chat', isGit: false, chat: true }, { id: 'game', name: 'game', path: 'D:/code/game', isGit: true }]);
agents.mac.send(JSON.stringify(netMsg(false)));
agents.pc.send(JSON.stringify(netMsg(true)));
await sleep(300);
const call = (machine, roundId, tool, args) => new Promise((r) => { const reqId = `q${++rq}`; replies.set(reqId, r); agents[machine].send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (m) => agents[m._machine].send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
const waitAgent = async (pred, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const i = agentMsgs.findIndex(pred); if (i >= 0) return agentMsgs.splice(i, 1)[0]; await sleep(50); } return null; };
const isLead = (m) => m.t === 'sup_run' && m.role === 'lead';

const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const login = await post('/api/login', { username: 'admin', password: 'pw123456' });
// 当前电脑、秘书都在 MacBook
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (client.onopen = r));
client.send(JSON.stringify({ t: 'set_current_machine', machineId: 'mac' }));
client.send(JSON.stringify({ t: 'set_supervisor', machineId: 'mac' }));
await sleep(300);

// ---------- 浏览器 ----------
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const CHROME = process.env.CHROME || (WIN ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
fs.mkdirSync('out', { recursive: true });
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`out/ui-leadmodel-${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', `out/ui-leadmodel-${name}.png`); };
await cmd('Page.enable'); await cmd('Runtime.enable');
const mobile = async () => {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
};
const desktop = async () => {
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
};
await mobile();
async function tapXY(x, y) {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(600);
}
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await tapXY(r.x, r.y);
  return r;
}
async function type(sel, value) {
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`);
  await cmd('Input.insertText', { text: value });
  await sleep(200);
}
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };
const waitFor = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
const text = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length).map(e => e.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`);
const sheetText = () => text('dialog.sheet[open]');
const chat = () => text('.lead-chat');

try {
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
  await sleep(2200);

  // ---------- 1. 新建事项页（手机） ----------
  check(await waitFor(`!!document.querySelector('#nt-text') && !!document.querySelector('#nt-project')`), '新建事项页：输入框 + 项目选择，像新会话', await text('.nt-page'));
  check(await waitFor(`/默认 · claude-sonnet-5-5/.test(document.querySelector('.lm-chip')?.innerText ?? '')`), '模型胶囊：默认显示原始编号 claude-sonnet-5-5', await text('.lm-chip'));
  check(/要交给负责 AI 办什么/.test(await text('.hello')), '欢迎区：要交给负责 AI 办什么？');
  await shot('1-new');
  await tap('.lm-chip');
  check(await waitFor(`!!document.querySelector('dialog.sheet[open] .mpc-rawall')`), '点模型胶囊：弹出原始编号列表');
  let st = await sheetText();
  check(CLAUDE.every((id) => st.includes(id)), 'Claude 页：全部型号原始编号都列出', st);
  check(/默认（claude-sonnet-5-5）/.test(st), 'Claude 页：有“默认（claude-sonnet-5-5）”', st);
  await tap('dialog.sheet[open] [data-tab="openai"]');
  st = await sheetText();
  check(OPENAI.every((id) => st.includes(id)), 'OpenAI 页：全部型号原始编号都列出（含 mini、o4-mini）', st);
  check(!/GPT-6\.2-CODEX/.test(st), '不显示接口给的美化名称', st);
  check(/MacBook Pro：连不上 OpenAI/.test(st) && /家里台式机 上跑/.test(st), 'OpenAI 页顶上：MacBook Pro 连不上、会在家里台式机上跑', st);
  await shot('2-picker-openai');
  await tap('dialog.sheet[open] .mpc-raw[data-id="gpt-6.2-codex"]');
  check(await waitFor(`/gpt-6.2-codex/.test(document.querySelector('.lm-chip')?.innerText ?? '')`), '选了 gpt-6.2-codex：胶囊变成它', await text('.lm-chip'));
  check(/家里台式机/.test(await text('#nt-hint')), '输入框上方提示：在家里台式机上跑', await text('#nt-hint'));
  await type('#nt-text', '负责 AI 要能选 Codex');
  await shot('3-new-filled');
  await tap('#nt-send');
  let run = await waitAgent(isLead);
  check(run?.model === 'gpt-6.2-codex' && run._machine === 'pc', '负责 AI 用 gpt-6.2-codex，在能连上 OpenAI 的家里台式机上跑', JSON.stringify({ model: run?.model, m: run?._machine }));
  check(/负责 AI 要能选 Codex/.test(run?.prompt ?? ''), '第一句话交给了负责 AI');
  const T = await ev(`location.hash.split('/')[2]`);
  check(await waitFor(`S.tasks.find(t => t.id === ${JSON.stringify(T)})?.leadModel === 'gpt-6.2-codex'`), '事项上记着 leadModel');
  if (run) done(run);
  await sleep(400);

  // ---------- 2. 事项页里换模型 ----------
  check(await waitFor(`/gpt-6.2-codex/.test(document.querySelector('#lm-chips')?.innerText ?? '')`), '事项页输入框里有模型胶囊 gpt-6.2-codex', await text('#task-composer'));
  await shot('4-task');
  await tap('#lm-chips .lm-chip');
  await tap('dialog.sheet[open] [data-tab="claude"]');
  await tap('dialog.sheet[open] .mpc-raw[data-id="claude-opus-5-5"]');
  check(await waitFor(`/从 gpt-6.2-codex 换成 claude-opus-5-5/.test(document.querySelector('.lead-chat')?.innerText ?? '')`), '换了：事项聊天里记一条（换了引擎、上下文照常带上）', await chat());
  check(await waitFor(`/claude-opus-5-5/.test(document.querySelector('#lm-chips')?.innerText ?? '')`), '胶囊变成 claude-opus-5-5', await text('#lm-chips'));
  await type('#msg', '接着做');
  await tap('#send-btn');
  run = await waitAgent(isLead);
  check(run?.model === 'claude-opus-5-5' && run._machine === 'mac', '下一轮用 claude-opus-5-5（在秘书那台 MacBook 跑）', JSON.stringify({ model: run?.model, m: run?._machine }));
  check(/接着做/.test(run?.prompt ?? '') && /负责 AI 要能选 Codex/.test(run?.prompt ?? ''), '新模型的输入里有之前的聊天（记录延续）');
  if (run) done(run);
  await sleep(300);
  await shot('5-switched');

  // ---------- 3. 换回 Codex，台式机也连不上：默认自动用 Claude 顶上 ----------
  await tap('#lm-chips .lm-chip');
  await tap('dialog.sheet[open] [data-tab="openai"]');
  await tap('dialog.sheet[open] .mpc-raw[data-id="gpt-6.2-codex"]');
  await sleep(300);
  agents.pc.send(JSON.stringify(netMsg(false)));
  await sleep(400);
  await type('#msg', '进度怎么样');
  await tap('#send-btn');
  run = await waitAgent(isLead);
  check(run && !/^gpt/.test(run.model), '哪台都连不上 OpenAI：这一轮用 Claude 顶上', run?.model);
  check(await waitFor(`/先用 .* 顶上，连上后自动换回 gpt-6.2-codex/.test(document.querySelector('.lead-chat')?.innerText ?? '')`), '事项聊天里记一条“先用 Claude 顶上”', await chat());
  if (run) done(run);
  await sleep(300);
  await shot('6-fallback');

  // ---------- 4. 设置成“停下来问我”：停着、给按钮 ----------
  await ev(`location.hash = '#/settings/ai'; 1`); await sleep(1000);
  check(await waitFor(`!!document.querySelector('#lead-fallback-set')`), '设置里有“负责 AI 用 Codex、OpenAI 连不上时”', await text('.sg-form'));
  check(/负责 AI 默认模型/.test(await text('.sg-form')), '设置里的“负责 AI 默认模型”');
  await shot('7-settings');
  await ev(`(() => { const s = document.querySelector('#lead-fallback-set'); s.value = 'ask'; s.dispatchEvent(new Event('change')); return 1; })()`);
  await sleep(400);
  await ev(`location.hash = '#/t/${T}'; 1`); await sleep(900);
  await type('#msg', '再看看');
  await tap('#send-btn');
  check(!(await waitAgent(isLead, 1500)), '停下来问我：没有开新的一轮');
  check(await waitFor(`!!document.querySelector('.lm-ask-acts')`), '事项聊天里有【改用 / 这一轮先用 / 等连上】', await chat());
  check(await waitFor(`S.tasks.find(t => t.id === ${JSON.stringify(T)})?.engineWait?.model === 'gpt-6.2-codex'`), '事项标着在等你决定');
  await shot('8-ask');
  await tap('.lm-ask-acts [data-act="once"]');
  run = await waitAgent(isLead);
  check(run && !/^gpt/.test(run.model) && /再看看/.test(run.prompt), '点“这一轮先用 Claude”：用 Claude 跑这一轮', run?.model);
  if (run) done(run);
  await sleep(300);

  // ---------- 5. 台式机恢复，Codex 跑到一半 ECONNRESET：暂时不用它，这一轮重跑 ----------
  agents.pc.send(JSON.stringify(netMsg(true)));
  client.send(JSON.stringify({ t: 'set_supervisor', leadFallback: 'claude' }));
  await sleep(400);
  await type('#msg', '继续');
  await tap('#send-btn');
  run = await waitAgent(isLead);
  check(run?.model === 'gpt-6.2-codex' && run._machine === 'pc', '台式机恢复：换回 gpt-6.2-codex', JSON.stringify({ model: run?.model, m: run?._machine }));
  if (run) agents.pc.send(JSON.stringify({ t: 'sup_done', roundId: run.roundId, ok: false, error: '连不上 OpenAI：stream disconnected before completion: ECONNRESET', model: 'gpt-6.2-codex', engineDown: 'openai' }));
  const again = await waitAgent(isLead);
  check(again && !/^gpt/.test(again.model) && /继续/.test(again.prompt), 'ECONNRESET：这一轮用 Claude 重跑', again?.model);
  check(await waitFor(`/连不上 OpenAI（.*ECONNRESET/.test(document.querySelector('.lead-chat')?.innerText ?? '')`), '事项聊天里写明 Codex 连不上', await chat());
  if (again) done(again);
  await sleep(300);
  await shot('9-econnreset');

  // ---------- 6. 秘书开事项：用户说用 codex → 最新的 Codex 型号 ----------
  client.send(JSON.stringify({ t: 'sup_send', text: '开个事项用 codex 查一下登录页' }));
  const sec = await waitAgent((m) => m.t === 'sup_run' && m.role === 'secretary');
  const ct = await call('mac', sec.roundId, 'create_task', { title: '查登录页', text: '查登录页', model: 'codex' });
  check(ct.ok && ct.data?.leadModel === 'gpt-6.2-codex', '秘书 create_task 带 model: codex → gpt-6.2-codex', JSON.stringify(ct));
  const ct2 = await call('mac', sec.roundId, 'create_task', { title: '改文案', text: '改文案' });
  check(ct2.ok && /默认/.test(ct2.data?.leadModel ?? ''), '秘书不带 model → 用默认', JSON.stringify(ct2.data));
  agents.mac.send(JSON.stringify({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' }));
  await sleep(500);

  // ---------- 7. 电脑网页（1280） ----------
  await desktop();
  await ev(`location.hash = '#/t/new'; 1`); await sleep(1200);
  check(await waitFor(`!!document.querySelector('#nt-text') && document.body.classList.contains('desk')`), '电脑网页：新建事项页');
  await shot('10-desk-new');
  await ev(`location.hash = '#/t/${T}'; 1`); await sleep(1200);
  check(await waitFor(`/gpt-6.2-codex/.test(document.querySelector('#tpanel iframe')?.contentDocument?.querySelector('#lm-chips')?.innerText ?? '')`, 10000), '电脑网页：事项（右侧分栏）输入框里有模型胶囊');
  check(/claude-sonnet-5-5/.test(await ev(`document.querySelector('#tpanel iframe')?.contentDocument?.querySelector('.lead-chat')?.innerText ?? ''`)) && !/用 sonnet /.test(await ev(`document.querySelector('#tpanel iframe')?.contentDocument?.querySelector('.lead-chat')?.innerText ?? ''`)), '事项聊天里的提示写原始编号（claude-sonnet-5-5），不写 sonnet');
  await shot('11-desk-task');
  check(!errors.length, '页面没有脚本错误', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack ?? err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (bad) console.log(log.split('\n').filter((l) => /\[lead\]|Error|error/.test(l)).slice(-30).join('\n'));
try { cdp.close(); } catch {}
chrome.kill();
killRelay();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
