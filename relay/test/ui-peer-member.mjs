// node relay/test/ui-peer-member.mjs relay — 被授权方怎么知道、怎么用（方案 B）：授权后 Awen 聊天里有通知和“用它开个事项”、借来的型号在选型号面板里标“来自 XX”、同意一次就记住、对方离线时写原因能提醒（临时数据，模拟电脑，不连模型）。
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
const FEATURES = ['peer_tools_v1', 'providers', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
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
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-sonnet-5-5', kind: 'text' }] }] },
  { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-5.5', kind: 'text' }] }] },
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
  fs.writeFileSync(`out/ui-peer-member-${label}.png`, Buffer.from(r.result.data, 'base64'));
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
    const model = mobile ? 'claude-sonnet-5-5' : 'gpt-5.5';
    const g = await areq({ t: 'peer_offer', member: 'friend', machineId: 'mac', model, authorization: 'until_revoked' });
    check(!g.error, name + '授权 ' + model, JSON.stringify(g));
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(member.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(900);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await sleep(800);
    const page = expr => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f => f.contentDocument).find(d => d?.querySelector(window.__want || '#nt-text,#s-title')) || document;
      const q = sel => d.querySelector(sel); const qa = sel => [...d.querySelectorAll(sel)]; return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 80; i++) { if (await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash, d.body.innerText.slice(-700)]")));
    };
    // 1. Awen 聊天里收到通知，按钮直接到新事项
    await js(`window.__want = '#timeline'; 1`);
    await expect(`qa('a.small-btn').some(a => a.textContent.includes('用 ${model} 开个事项') && a.getAttribute('href').startsWith('#/t/new/peer/')) && d.body.innerText.includes('admin 把 ${model} 授权给你用了')`, 'Awen 聊天里有授权通知和“用它开个事项”');
    await sleep(300); await shot(name + '-聊天通知');
    await page(`(qa('a.small-btn').find(a => a.textContent.includes('用 ${model} 开个事项')).click(), true)`);
    await js(`window.__want = '#nt-text'; 1`);
    // 2. 新事项：型号已选好，标“来自 admin”；第一次要勾同意
    await expect(`q('#nt-chips')?.textContent.includes('${model}') && q('#nt-chips').textContent.includes('来自 admin')`, '点了按钮：新事项里型号已选好、标来自 admin');
    check(await page("q('#nt-peer').closest('label').hidden"), name + '不再有单独的“协作”下拉框');
    await page("(q('#nt-text').value = '给 app 加登录', q('#nt-text').dispatchEvent(new Event('input')), true)");
    await expect("!q('#nt-disclosure').hidden && q('#nt-send').disabled", '第一次要勾同意共享');
    await sleep(300); await shot(name + '-新事项');
    // 3. 选型号面板：自己的在上，“来自 admin”一组在下
    await page("(q('#nt-chips .lm-chip').click(), true)");
    await expect(`[...document.querySelectorAll('dialog .mpc-lent [data-lent]')].some(b => b.textContent.includes('${model}') && b.textContent.includes('来自 admin'))`, '选型号面板里有“来自 admin”一组');
    await sleep(400); await shot(name + '-选型号');
    await js(`(document.querySelector('dialog .mpc-raw[data-id]').click(), 1)`);
    await sleep(400);
    await expect("!q('#nt-chips').textContent.includes('来自') && q('#nt-disclosure').hidden", '换成自己的型号：不再用借来的');
    await page("(q('#nt-chips .lm-chip').click(), true)");
    await sleep(300);
    await js(`(document.querySelector('dialog [data-lent]').click(), 1)`);
    await expect(`q('#nt-chips').textContent.includes('来自 admin')`, '在面板里选回借来的型号');
    if (mobile) {
      // 同意一次就记住
      await page("(q('#nt-agree').click(), q('#nt-send').click(), true)");
      const prep = await waitFor(m => m.t === 'peer_prepare', '项目准备');
      ev(work, prep.sessionId, { kind: 'status', state: 'running' });
      work.send(JSON.stringify({ t: 'peer_ready', turn: prep.turn }));
      await waitFor(m => m.t === 'peer_model', '启动模型');
      mac.send(JSON.stringify({ t: 'peer_end', turn: prep.turn, text: '完成' }));
      ev(work, prep.sessionId, { kind: 'status', state: 'idle' });
      await sleep(300);
      await js(`location.hash = '#/t/new/peer/' + encodeURIComponent(${JSON.stringify(g.data?.id ?? '')}); 1`);
      await sleep(300);
      await js(`location.hash = '#/t/new'; 1`); await sleep(200);
      await js(`location.hash = '#/t/new/peer/' + encodeURIComponent(${JSON.stringify(g.data?.id ?? '')}); location.reload(); 1`);
      await sleep(1200);
      await page("(q('#nt-text').value = '再加个注册', q('#nt-text').dispatchEvent(new Event('input')), true)");
      await expect(`q('#nt-chips')?.textContent.includes('来自 admin') && q('#nt-disclosure').hidden && !q('#nt-send').disabled`, '同意过一次：再开不用勾');
    } else {
      // 4. 对方电脑离线：选项上写原因、能提醒对方
      mac.close();
      await expect("q('#nt-hint')?.textContent.includes('对方电脑离线') && q('#nt-send').disabled && q('[data-peer-nudge]')", '对方离线：新事项直接写原因、不能发');
      await page("(q('#nt-chips .lm-chip').click(), true)");
      await expect("[...document.querySelectorAll('dialog .mpc-off')].some(b => b.textContent.includes('对方电脑离线')) && document.querySelector('dialog [data-nudge]')", '面板里灰掉并写原因');
      await sleep(300); await shot(name + '-对方离线');
      await js(`(document.querySelector('dialog [data-nudge]').click(), 1)`);
      await expect("document.body.innerText.includes('已提醒 admin')", '点“提醒 admin”');
    }
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); try { mac.close(); } catch {} work.close(); adminWs.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
