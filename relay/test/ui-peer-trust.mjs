// node relay/test/ui-peer-trust.mjs relay — 被授权方“不用每次问我”：事项里都允许 / 以后这个人的都不用问（临时数据，模拟电脑，不连模型）。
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
  fs.writeFileSync(`out/ui-peer-trust-${label}.png`, Buffer.from(r.result.data, 'base64'));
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
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(member.token)}); location.hash = '#/t/new'; location.reload(); 1`);
    await sleep(900);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await sleep(600);
    const page = expr => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f => f.contentDocument).find(d => d?.querySelector(window.__want || '#nt-text,#s-title,#peer-form')) || document;
      const q = sel => d.querySelector(sel); return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 80; i++) { if (await page(expr)) { check(true, name + desc); return; } await sleep(100); }
      throw Error(name + desc + JSON.stringify(await page("[location.hash, d.body.innerText.slice(-600)]")));
    };
    if (!(await page("!!q('#nt-peer')"))) { await js(`location.hash = '#/t/new'; 1`); await sleep(600); }
    await expect(`q('#nt-peer')?.textContent.includes('${model}')`, '新事项里能选借来的型号');
    await page(`(() => { const s = q('#nt-peer'); s.value = [...s.options].find(o => o.textContent.includes('${model}')).value; s.dispatchEvent(new Event('change'));
      q('#nt-text').value = '给 app 加登录'; q('#nt-text').dispatchEvent(new Event('input')); return true; })()`);
    // 选“每次问我”开第一件；同一个人后来加的型号沿用选过的，不再问
    if (mobile) {
      await expect("!q('#nt-disclosure').hidden && q('#nt-disclosure').innerText.includes('能在你电脑上跑命令、联网、读写文件')", '第一次说清权限');
      await sleep(200); await shot(name + '-第一次');
      await page("(q('#nt-agree').click(), q('#nt-ask').click(), true)");
    } else await expect("q('#nt-disclosure').hidden", '同一个人的另一个型号不再问');
    await page("(q('#nt-send').click(), true)");
    const prep = await waitFor(m => m.t === 'peer_prepare', '项目准备');
    ev(work, prep.sessionId, { kind: 'status', state: 'running' });
    work.send(JSON.stringify({ t: 'peer_ready', turn: prep.turn }));
    await waitFor(m => m.t === 'peer_model', '启动模型');
    const patch = (call) => mac.send(JSON.stringify({ t: 'peer_call', turn: prep.turn, call, tool: 'apply_patch', args: { path: 'login.js', before: 'a', after: call } }));
    patch('c1');
    await expect("q('#peer-review .peer-card [data-decision=yes]') && !q('#peer-review [data-scope]')", '确认卡只剩允许 / 拒绝');
    await expect("q('#peer-perm')?.dataset.level === 'ask' && q('#peer-perm').textContent.includes('每次问')", '输入框底下有权限按钮，现在是每次问');
    await sleep(300); await shot(name + '-确认卡');
    if (!mobile) {
      await page("(q('#peer-review [data-decision=yes]').click(), true)");
      await waitFor(m => m.t === 'peer_call' && m.call === 'c1', '允许这一次');
      check(true, name + '点允许就执行');
    }
    await page("(q('#peer-perm').click(), true)");
    await expect("q('#peer-perm-menu')?.querySelectorAll('[data-level]').length === 3", '点开上拉菜单有 3 档');
    await sleep(300); await shot(name + '-权限菜单');
    await page(`(q('#peer-perm-menu [data-level=${mobile ? 'task' : 'all'}]').click(), true)`);
    if (mobile) {
      const c1 = await waitFor(m => m.t === 'peer_call' && m.call === 'c1', '改成本事项不用问：在等的一起放行');
      check(c1.call === 'c1', name + '改档后在等的确认自动放行');
    }
    await expect(`q('#peer-perm')?.dataset.level === '${mobile ? 'task' : 'all'}' && !q('#peer-perm-menu')`, '按钮跟着变成自动允许');
    patch('c2');
    await waitFor(m => m.t === 'peer_call' && m.call === 'c2', '之后自动放行');
    check(await page("!q('#peer-review .peer-card')"), name + '之后不再出确认卡');
    if (mobile) {
      await page("(q('#peer-perm').click(), true)");
      await expect("q('#peer-perm-menu [data-level=ask]')", '再点开菜单');
      await page("(q('#peer-perm-menu [data-level=ask]').click(), true)");
      await expect("q('#peer-perm')?.dataset.level === 'ask'", '能改回每次问');
      patch('c3');
      await expect("q('#peer-review .peer-card')", '改回后又出确认卡');
      await page("(q('#peer-review [data-decision=yes]').click(), true)");
      await waitFor(m => m.t === 'peer_call' && m.call === 'c3', '允许 c3');
    }
    await sleep(300); await shot(name + '-不用问');
    mac.send(JSON.stringify({ t: 'peer_end', turn: prep.turn, text: '完成' }));
    ev(work, prep.sessionId, { kind: 'status', state: 'idle' });
    if (!mobile) {
      await js(`location.hash = '#/settings/peer'; window.__want = '#peer-incoming'; 1`);
      await expect("q('#peer-incoming')?.textContent.includes('跑命令、联网、改文件：不用问我')", '设置里显示不用问我、能改回');
      await sleep(300); await shot(name + '-设置');
      await js(`location.hash = '#/t/new'; window.__want = '#nt-peer'; 1`);
      await sleep(600);
      await page(`(() => { const s = q('#nt-peer'); s.value = [...s.options].find(o => o.textContent.includes('${model}')).value; s.dispatchEvent(new Event('change')); return true; })()`);
      await expect("q('#nt-disclosure').hidden", '以后都不用问：新事项不再要勾同意');
    }
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close(); work.close(); adminWs.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
