// 真浏览器检查（本机 Chrome，无头）：电脑连着服务器、但网络调不通它用的模型引擎（没开 VPN 时 HTTP 403）时，网页显示“网络不可用：…”而不是普通的在线
// （当前电脑、侧栏电脑列表、设置里的电脑一行），恢复后标签消失；只有 OpenAI / Codex 不通时照常在线、标出“OpenAI / Codex 不可用”和原因。手机和电脑两种宽度，截图写到 out/netstate-*.png
// 用法（在仓库根目录）：node relay/test/ui-netstate.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-netstate-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（正常）、家里台式机（连着服务器，但没开 VPN：Claude API 被拦）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'mem', 'net'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
const pc = await mkAgent('pc', '家里台式机', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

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
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const GB = 1024 ** 3;
const errors = [];
try {
  await cmd('Runtime.enable');
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });
  mac.send(JSON.stringify({ t: 'mem', mem: { total: 16 * GB, avail: 6.4 * GB, at: Date.now() } }));
  pc.send(JSON.stringify({ t: 'mem', mem: { total: 64 * GB, avail: 41 * GB, at: Date.now() } }));
  pc.send(JSON.stringify({ t: 'net', net: { ok: false, kind: 'blocked', reason: 'Claude API 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）', at: Date.now(), ip: '113.87.1.2', loc: 'CN', source: 'probe' } }));
  csend({ t: 'set_current_machine', machineId: 'pc' });
  await sleep(300);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(1800);
    const chip = await js(`document.querySelector('#sup-chat .cur-mchip')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
    check(/家里台式机（网络不可用）/.test(chip), `${name}：当前电脑标着“网络不可用”`, chip);
    await shot(`out/netstate-sup-${name}.png`);
    if (!mobile) {
      await js(`document.querySelector('[data-action=side-fold][aria-expanded=false]')?.click(); 1`);
      await sleep(400);
      await shot(`out/netstate-side-${name}.png`);
      const side = await js(`[...document.querySelectorAll('.side-m')].map((x) => x.textContent.replace(/\\s+/g, ' ')).join(' | ')`);
      check(/家里台式机\s*网络不可用/.test(side) && !/家里Mac\s*网络不可用/.test(side), `${name}：侧栏电脑列表里台式机标着网络不可用`, side);
    }
    await js(`location.hash = '#/settings'; 1`);
    await sleep(900);
    const rows = await js(`document.body.innerText`);
    check(/网络不可用：Claude API 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）（出口 113\.87\.1\.2 · CN）/.test(rows), `${name}：设置里的电脑一行写明原因和出口`, rows.slice(0, 300));
    await shot(`out/netstate-settings-${name}.png`);
    await js(`location.hash = '#/'; 1`);
    await sleep(500);
  }
  // 恢复：标签消失
  pc.send(JSON.stringify({ t: 'net', net: { ok: true, at: Date.now(), ip: '38.1.1.1', loc: 'US', source: 'probe' } }));
  await sleep(600);
  const chip2 = await js(`document.querySelector('#sup-chat .cur-mchip')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  check(/(当前电脑：)?\s*家里台式机/.test(chip2) && !/网络不可用/.test(chip2), '恢复后不再显示网络不可用', chip2);
  // 只有 OpenAI / Codex 不通：照常在线，侧栏标“OpenAI / Codex 不可用”，设置里写明原因
  const at = Date.now();
  pc.send(JSON.stringify({ t: 'net', net: { ok: true, at, ip: '38.1.1.1', loc: 'US', source: 'probe', engines: [
    { engine: 'claude', label: 'Claude API', ok: true, at },
    { engine: 'openai', label: 'OpenAI / Codex', ok: false, kind: 'blocked', reason: 'OpenAI / Codex 被拦截（HTTP 403，可能没开 VPN 或所在地区不支持）', at },
  ] } }));
  await sleep(600);
  const chip3 = await js(`document.querySelector('#sup-chat .cur-mchip')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  check(!/网络不可用/.test(chip3), '只有 Codex 不通：当前电脑不显示网络不可用（照常在线）', chip3);
  const side3 = await js(`[...document.querySelectorAll('.side-m')].map((x) => x.textContent.replace(/\\s+/g, ' ')).join(' | ')`);
  check(/家里台式机\s*OpenAI \/ Codex 不可用/.test(side3), '只有 Codex 不通：侧栏标“OpenAI / Codex 不可用”', side3);
  await shot('out/netstate-partial-side-desktop.png');
  await js(`location.hash = '#/settings'; 1`);
  await sleep(900);
  const rows3 = await js(`document.body.innerText`);
  check(/在线 · 网络不可用：OpenAI \/ Codex 被拦截.*（先不用这个引擎）/.test(rows3), '只有 Codex 不通：设置里写明哪个引擎、什么原因', rows3.slice(0, 300));
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  await shot('out/netstate-partial-settings-mobile.png');
  await js(`location.hash = '#/'; 1`);
  await sleep(300);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  check(errors.length === 0, '页面没有报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  chrome.kill();
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
