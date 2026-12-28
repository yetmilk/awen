// node relay/test/ui-peer-limit.mjs relay — 协作授权份数放宽：在授权页按真实三步连着授权给 4 个人（各 9 个型号），再给第 5 个人全选 40 个型号，都成功、不报“请先撤销不用的”（临时数据，模拟电脑，不连模型）。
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
const NAMES = ['小林', '小周', '小陈', '小吴', '小郑'];
for (const username of NAMES) {
  const invite = await post('admin/invites', {}, login.token);
  check(!!(await post('signup', { invite: invite.token, username, password: 'friend-pw-1' })).token, `邀请并注册 ${username}`);
}
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 150 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const shot = async (label) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/ui-peer-limit-${label}.png`, Buffer.from(r.result.data, 'base64'));
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const page = (expr) => js(`(() => { const d = document; const q = (s) => d.querySelector(s); const qa = (s) => [...d.querySelectorAll(s)]; return ${expr} })()`);
const expect = async (expr, desc) => {
  for (let i = 0; i < 80; i++) { if (await page(expr)) return check(true, desc); await sleep(100); }
  throw Error(desc + ' ' + JSON.stringify(await page('[location.hash, d.body.innerText.slice(-700)]')));
};
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(700);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/peer'; location.reload(); 1`);
  await sleep(1200);
  for (const [i, who] of NAMES.entries()) {
    const n = i < 4 ? 3 : 99; // 每家选几个（前 4 个人各 3×3=9 个，最后一个人全选）
    await expect("q('#peer-new')", `${who}：授权页`);
    await page("(q('#peer-new').click(), true)");
    await expect("q('#peer-member')", `${who}：第 1 步`);
    await page(`(q('#peer-member').value = '${who}', q('#peer-member').dispatchEvent(new Event('input')), true)`);
    await expect("q('#peer-next') && !q('#peer-next').disabled", `${who}：找到人`);
    await page("(q('#peer-next').click(), true)");
    await page("(q('[data-machine=mac][aria-checked=false]')?.click(), true)"); // 页面刚打开、电脑列表还没到时不会预选
    await expect("qa('[data-ptab]').length === 3", `${who}：第 2 步`);
    for (const tab of ['claude', 'openai', 'google']) {
      await page(`(q('[data-ptab=${tab}]').click(), true)`);
      const ids = await page(`qa('[data-model]').map((b) => b.dataset.model).slice(0, ${n})`);
      for (const id of ids) await page(`(q('[data-model="${id}"]').click(), true)`);
    }
    await page("(q('#peer-next').click(), true)");
    await expect("q('#peer-ok')", `${who}：第 3 步`);
    if (i === 3) await shot('第4人确认');
    await page("(q('#peer-ok').click(), true)");
    const want = i < 4 ? 9 : 40;
    await expect(`q('#peer-mask').hidden && S.peer.outgoing.filter((o) => o.member === '${who}').length === ${want}`, `${who}：授权成功（${want} 个型号）`);
    check(!(await page("d.body.innerText.includes('请先撤销不用的')")), `${who}：没报“请先撤销不用的”`);
    if (i === 3) { await sleep(400); await shot('第4人成功'); }
  }
  check((await page('S.peer.outgoing.length')) === 76, '一共 76 份授权都在');
} catch (err) { bad++; console.log('✘', err.message); await shot('失败'); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
