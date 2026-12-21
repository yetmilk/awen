// node relay/test/ui-peer-gemini.mjs relay — 跨账号协作授权 Gemini 型号：授权页列出 Gemini 型号（蓝点）并写明用谁的额度、只开放项目工具；授权后被授权方新事项里型号带蓝点、标来自谁；
// 老电脑端（没报 peer_gemini_v1）不列 Gemini（临时数据，模拟电脑，不连模型）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑
const FEATURES = ['peer_tools_v1', 'peer_gemini_v1', 'providers', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const mkAgent = async (id, name, proj, token = "agtok-123456") => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${token}`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
mac.send(JSON.stringify({ t: 'providers', providers: [
  // 和 MacBook Pro 12-20 17:0x 实际上报的数量一样：Claude 14、OpenAI 9、Gemini 17（以前排成一长列，Gemini 在第 24 个之后）
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-sonnet-5-5', kind: 'text' }, ...Array.from({ length: 13 }, (_, i) => ({ id: `claude-x-${i}`, kind: 'text' }))] }] },
  { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-5.5', kind: 'text' }, ...Array.from({ length: 8 }, (_, i) => ({ id: `gpt-x-${i}`, kind: 'text' }))] }] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', note: '已登录', models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-4-neon-high', kind: 'text' }, ...Array.from({ length: 16 }, (_, i) => ({ id: `gemini-x-${i}`, kind: 'text' }))] }] },
] }));
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const post = async (route, body, token) => (await fetch('http://127.0.0.1:' + port + '/api/' + route, { method:'POST',
  headers: { 'content-type':'application/json', authorization:'Bearer ' + token }, body: JSON.stringify(body) })).json();
const invite = await post('admin/invites', {}, login.token);
const member = await post('signup', { invite:invite.token, username:'friend', password:'friend-pw-1' });
const computer = await post('machines', { machineId:'mac', machineName:'work' }, member.token);
const work = await mkAgent('mac','work','app',computer.token);
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const shot = async (label) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/ui-peer-gemini-${label}.png`, Buffer.from(r.result.data, 'base64'));
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const adminWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const aGot = [];
adminWs.onmessage = (e) => aGot.push(JSON.parse(e.data));
await new Promise((r) => (adminWs.onopen = r));
let rq = 0;
const areq = async (m) => { const reqId = 'a' + ++rq; adminWs.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 150; i++) { const x = aGot.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw Error('没回复'); };
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    const page = expr => js(`(() => { const d = document; const q = sel => d.querySelector(sel); const qa = sel => [...d.querySelectorAll(sel)]; return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 80; i++) { if (await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash, d.body.innerText.slice(-700)]")));
    };
    // 1. 授权方：授权页 → 授权新成员 → 选电脑：Gemini 型号带蓝点、写明额度和隔离
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/peer'; location.reload(); 1`);
    await sleep(1200);
    await expect("q('#peer-new')", '授权页打开了');
    await page("(q('#peer-new').click(), true)");
    await expect("q('#peer-member')", '授权表单');
    await page("(q('#peer-member').value = 'friend', q('#peer-member').dispatchEvent(new Event('input')), true)");
    await expect("q('#peer-next') && !q('#peer-next').disabled", '找到 friend');
    await page("(q('#peer-next').click(), true)");
    await expect("qa('[data-ptab]').map(b => b.dataset.ptab).join() === 'claude,openai,google' && q('[data-ptab=google]').textContent.includes('17')", '型号按 Claude / OpenAI / Gemini 分页签，Gemini 页签一眼能看到（17 个）');
    await sleep(200); await shot(name + '-授权页签');
    await page("(q('[data-ptab=google]').click(), true)");
    await expect("q('[data-model=\"gemini-4-neon-high\"] .rt-dot.rt-google') && !q('[data-model=\"gpt-5.5\"]')", '点 Gemini 页签：只列 Gemini 型号、蓝点');
    await page("(q('[data-model^=gemini]:not([disabled])').click(), true)");
    await expect("q('[data-ptab=google]').textContent.includes('已选 1') && !q('#peer-next').disabled", '选了一个：页签上显示已选 1');
    await expect("q('#peer-sheet').innerText.includes('Antigravity CLI 登录的 Google 账号额度') && q('#peer-sheet').innerText.includes('只开放项目工具')", '写明 Gemini 用谁的额度、只开放项目工具');
    check(!/工人|派活/.test(await page('q("#peer-sheet").innerText')), name + '授权页没有“工人”“派活”');
    await sleep(300); await shot(name + '-授权选型号');
    await page("(q('#peer-sheet').querySelector('.peer-close, [aria-label=\"关闭\"]')?.click(), document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true)");
    // 2. 授权（走同一个接口），被授权方新事项里：型号带蓝点、来自 admin
    if (mobile) {
      const g = await areq({ t: 'peer_offer', member: 'friend', machineId: 'mac', model: 'gemini-4-neon-high', authorization: 'until_revoked' });
      check(!g.error, '授权 gemini-4-neon-high', JSON.stringify(g));
      globalThis.__offer = g.data?.id;
    }
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(member.token)}); location.hash = '#/t/new/peer/' + encodeURIComponent(${JSON.stringify('')} + (${JSON.stringify(globalThis.__offer ?? '')})); location.reload(); 1`);
    await sleep(1500);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await expect("q('#nt-chips')?.textContent.includes('gemini-4-neon-high') && q('#nt-chips').textContent.includes('来自 admin') && q('#nt-chips .rt-dot.rt-google')", '新事项里借来的 Gemini 带蓝点、标来自 admin');
    await sleep(300); await shot(name + '-被授权方新事项');
  }
  // 3. 老电脑端不列 Gemini
  const old = await mkAgent('old', '旧电脑', 'x');
  old.send(JSON.stringify({ t: 'hello', machine: { id: 'old', name: '旧电脑' }, projects: [], running: [], features: FEATURES.filter(f => f !== 'peer_gemini_v1') }));
  old.send(JSON.stringify({ t: 'providers', providers: [{ id: 'google', label: 'Gemini', ready: true, models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-4-neon-high', kind: 'text' }] }] }, { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-sonnet-5-5', kind: 'text' }] }] }] }));
  await sleep(300);
  const lm = await areq({ t: 'peer_models', machineId: 'old' });
  check(JSON.stringify(lm.data?.models) === '["claude-sonnet-5-5"]', '老电脑端不列 Gemini', JSON.stringify(lm));
  const bad2 = await areq({ t: 'peer_offer', member: 'friend', machineId: 'old', model: 'gemini-4-neon-high', authorization: 'until_revoked' });
  check(/版本太旧/.test(bad2.error ?? ''), '老电脑端授权 Gemini 报版本太旧', JSON.stringify(bad2));
  old.close();
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); try { mac.close(); } catch {} work.close(); adminWs.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
