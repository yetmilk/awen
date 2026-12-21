// node relay/test/ui-awen-peer.mjs relay — Awen 借别人共享的型号回话（relay/public/awenpeer.js）：
// 被授权方一台电脑都没接，“Awen 的模型”弹窗里也能看到“来自 admin”的 Claude / OpenAI / Gemini 三家型号（带颜色点）、选中；选了胶囊上显示“型号 · 来自 admin”；
// 借来回的话底下有“用 admin 共享的 … 回的”；授权方的授权卡上有“也给 friend 的 Awen 用”开关和今天借了几轮（临时数据，模拟电脑，不连模型）。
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
const FEATURES = ['peer_tools_v1', 'peer_gemini_v1', 'peer_awen_v1', 'providers', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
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

const post = async (route, body, token) => (await fetch('http://127.0.0.1:' + port + '/api/' + route, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const login = await post('login', { username: 'admin', password: 'pw123456' });
const invite = await post('admin/invites', {}, login.token);
const member = await post('signup', { invite: invite.token, username: 'friend', password: 'friend-pw-1' });
const adminWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const aGot = [];
adminWs.onmessage = (e) => aGot.push(JSON.parse(e.data));
await new Promise((r) => (adminWs.onopen = r));
let rq = 0;
const areq = async (m) => { const reqId = 'a' + ++rq; adminWs.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 150; i++) { const x = aGot.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw Error('没回复'); };
const g = await areq({ t: 'peer_offer', member: 'friend', machineId: 'mac', model: 'claude-sonnet-5-5,gpt-5.5,gemini-4-neon-high', authorization: 'until_revoked' });
const ids = g.data?.ids ?? [];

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
  fs.writeFileSync(`out/ui-awen-peer-${label}.png`, Buffer.from(r.result.data, 'base64'));
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
try {
  check(ids.length === 3, 'admin 把 Claude / OpenAI / Gemini 三个型号授权给 friend', JSON.stringify(g));
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    const page = (expr) => js(`(() => { const d = document; const q = sel => d.querySelector(sel); const qa = sel => [...d.querySelectorAll(sel)]; return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 80; i++) { if (await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash, d.body.innerText.slice(-700)]")));
    };
    // 1. friend（一台电脑都没接）：Awen 的模型弹窗里有“来自 admin”的三家型号
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(member.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(1500);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await expect("q('[data-action=sup-model]')", 'Awen 聊天里有模型胶囊');
    await page("(pickSupModel(), true)");
    await expect("qa('.mpc [data-lent]').length === 3", '没接电脑也能看到 3 个共享型号');
    const txt = await page("q('.mpc').innerText");
    check(/来自 admin/.test(txt) && /别人共享给你的/.test(txt), name + '标清“来自 admin”', txt.slice(0, 300));
    check(await page("['rt-claude','rt-openai','rt-google'].every(c => q('.mpc .mpc-lent .rt-dot.' + c))"), name + 'Claude / OpenAI / Gemini 三家都在，带各自颜色点');
    check(await page("!!q('.mpc [data-awen-borrow]')?.checked"), name + '“自己的用不了时自动借”默认开');
    check(!/工人|派活/.test(txt), name + '弹窗里没有“工人”“派活”');
    await sleep(300); await shot(name + '-选共享');
    // 选 Gemini 那个
    await page(`(q('.mpc [data-lent="${ids[2]}"]').click(), true)`);
    await expect("q('#sup-model')?.textContent.includes('gemini-4-neon-high · 来自 admin')", '选中后胶囊上显示“gemini-4-neon-high · 来自 admin”');
    await page("(pickSupModel(), true)");
    await expect(`q('.mpc [data-lent="${ids[2]}"].cur')`, '再打开：选中的那个打着勾');
    await page("(q('.mpc').close(), q('.mpc')?.remove(), true)");
    // 选回自己的（默认）
    if (!mobile) {
      await page("(pickSupModel(), true)");
      await expect("q('.mpc .mpc-raw[data-id=\"\"]')", '弹窗里有“默认”那一项');
      await page("(q('.mpc .mpc-raw[data-id=\"\"]').click(), true)");
      await expect("!q('#sup-model')?.textContent.includes('来自 admin')", '选回自己的：不再显示来自 admin');
    }
    // 2. admin：授权卡上有“也给 friend 的 Awen 用”
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/peer'; location.reload(); 1`);
    await sleep(1200);
    await expect("q('.peer-awen')?.innerText.includes('也给 friend 的 Awen 用')", '授权方的授权卡上有“也给 friend 的 Awen 用”');
    check(await page("q('[data-awen-allow]')?.dataset.on === '0'"), name + '默认开着（按钮是“不给了”）');
    await sleep(300); await shot(name + '-授权方');
  }
  // 3. 借来回的话底下的小字（直接渲染一条带 via 的消息）
  const html = await js(`supMsgHtml({ kind: 'sup_msg', seq: 99, ts: Date.now(), text: '你好', title: '你好', via: '用 admin 共享的 gpt-5.5 回的' })`);
  check(/sup-via[\s\S]*用 admin 共享的 gpt-5\.5 回的/.test(html ?? ''), '借来回的话底下有“用 admin 共享的 gpt-5.5 回的”', String(html).slice(0, 200));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); try { mac.close(); } catch {} adminWs.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
