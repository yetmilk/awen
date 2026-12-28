// node relay/test/ui-peer-switch.mjs relay — 借用方换型号：真 relay + 真浏览器，两个隔离账号，模拟电脑，不连模型。
// 名额满 → 卡片点“换型号接着跑” → 同一事项接着跑、带原话；做到一半换（这一轮不断，做完才换）；换回自己的型号带近期记录、用新线程；
// 没授权的（别人的授权、被撤的、自己没有的型号、没同意的）直接发请求也被拒。手机 390、电脑 1280 各走一遍面板。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort(), dport = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-switch-'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', MACHINE_DROP_GRACE_MS: '1500', LEAD_BATCH_MS: '40', LEAD_BATCH_MAX_MS: '80' } });
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const until = async (fn, what, ms = 9000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await fn(); if (v) return v; } throw Error('等不到 ' + what + '\n' + log.slice(-1500)); };
const pass = (s) => console.log('✔', s);
const base = `http://127.0.0.1:${port}`;
const post = async (route, body, token) => { const r = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j.token; };
let n = 0;
async function connect(role, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=${role}&token=${token}`), msgs = [];
  const send = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (role === 'agent' && m.reqId && !m.t.startsWith('sup_')) send({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
  await new Promise((r) => (ws.onopen = r));
  const take = (t, f = () => true) => until(() => { const i = msgs.findIndex((m) => m.t === t && f(m)); return i >= 0 && msgs.splice(i, 1)[0]; }, t);
  return { ws, msgs, send, take, async request(m) { const reqId = 'r' + ++n; send({ ...m, reqId }); const r = await take('reply', (x) => x.reqId === reqId); if (!r.ok) throw Error(r.error); return r.data; } };
}
const text = (ids) => ids.map((id) => ({ id, kind: 'text' }));
const PROVIDERS = [
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: text(['claude-opus-5-6', 'claude-sonnet-5-6']) }] },
  { id: 'openai', label: 'OpenAI', ready: true, models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: text(['gpt-5.5']) }] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: text(['gemini-4-neon-high']) }] },
];
const socks = [];
let chrome, shot = async () => {};
try {
  await until(() => fetch(base + '/api/version').catch(() => 0), '启动');
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const signup = async (username) => post('signup', { invite: await post('admin/invites', {}, admin), username, password: 'friend-pw-1' });
  const guestTok = await signup('小林'), otherTok = await signup('小周');
  const gTok = await post('machines', { machineId: 'gmac', machineName: '小林的电脑' }, guestTok);
  const [a, o, g, own, other, guest] = await Promise.all([
    connect('agent', 'agtok-123456'), connect('agent', await post('machines', { machineId: 'omac', machineName: '小周的电脑' }, otherTok)), connect('agent', gTok),
    connect('client', admin), connect('client', otherTok), connect('client', guestTok)]);
  socks.push(a, o, g, own, other, guest);
  const features = ['peer_tools_v1', 'peer_gemini_v1', 'providers', 'report_status', 'worktree', 'claude_accounts', 'stage_transfer', 'lead', 'secretary', 'supervisor'];
  const hello = (x, id, name) => { x.send({ t: 'hello', machine: { id, name }, running: [], projects: [{ id: 'p', name: '官网改版', path: '/tmp/p', isGit: true }], features });
    x.send({ t: 'providers', providers: x === g ? PROVIDERS.slice(0, 2) : PROVIDERS }); };
  hello(a, 'amac', '管理员的电脑'); hello(o, 'omac', '小周的电脑'); hello(g, 'gmac', '小林的电脑');
  await sleep(400);
  const share = (c, machineId, member, model) => c.request({ t: 'peer_offer', authorization: 'until_revoked', member, machineId, model });
  const [opus, sonnet, gpt] = (await share(own, 'amac', '小林', 'claude-opus-5-6,claude-sonnet-5-6,gpt-5.5')).ids;
  const gem = (await share(other, 'omac', '小林', 'gemini-4-neon-high')).id;
  const foreign = (await share(own, 'amac', '小周', 'claude-opus-5-6')).id; // 授权给小周的，小林不能用

  // ---- 开事项，第一轮正常做完 ----
  const { task } = await guest.request({ t: 'task_create', title: '首页按钮改色', text: '把首页按钮改成绿色', projectId: 'gmac/p', machineId: 'gmac', peerId: opus });
  const sid = task.sessionIds[0];
  const ev = (event) => g.send({ t: 'event', sessionId: sid, event });
  const session = (f, what) => until(() => { const s = guest.msgs.filter((m) => (m.t === 'session' && m.session.id === sid)).at(-1)?.session; return s && f(s) && s; }, what);
  async function begin(host, model) {
    const prep = await g.take('peer_prepare', (m) => m.sessionId === sid);
    ev({ kind: 'status', state: 'running' });
    g.send({ t: 'peer_ready', turn: prep.turn });
    const run = await host.take('peer_model');
    assert.equal(run.model, model);
    return { ...run, workspace: prep.workspace };
  }
  async function finish(host, run, said) {
    host.send({ t: 'peer_end', turn: run.turn, text: said });
    await g.take('peer_end', (m) => m.turn === run.turn);
    ev({ kind: 'text', text: said }); ev({ kind: 'report', status: 'done', text: said }); ev({ kind: 'status', state: 'idle' });
    await session((s) => s.state === 'idle' && s.preview === said, '这一轮结束');
  }
  let run = await begin(a, 'claude-opus-5-6');
  const workspace = run.workspace;
  await finish(a, run, '按钮改成绿色了，在 index.html');

  // ---- 浏览器 ----
  chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const wsUrl = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} }, 'Chrome', 30000);
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
  shot = async (name) => { await sleep(350); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/ui-peer-switch-${name}.png`, Buffer.from(r.result.data, 'base64')); };
  const see = (expr, what) => until(() => js(`!!(${expr})`), what).catch(async (e) => { throw Error(e.message + '\n' + await js('document.body.innerText.slice(-900)')); });
  const click = (sel) => js(`(document.querySelector(${JSON.stringify(sel)})?.click(), 1)`);
  const size = (width, height) => cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 500 });
  await size(390, 844);
  await cmd('Page.navigate', { url: base + '/' }); await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(guestTok)}); location.hash = '#/s/${sid}'; location.reload(); 1`);
  await see(`document.querySelector('#s-model')?.textContent === 'claude-opus-5-6' && !document.querySelector('#s-model').closest('button').hidden`, '借用方的事项露出选型号按钮');
  pass('手机：借用方的事项有选型号按钮，显示原始型号名');

  // ---- 名额满 ----
  own.send({ t: 'set_supervisor', claudeMax: 1 });
  const mine = await own.request({ t: 'task_create', title: '占名额', text: '占着', projectId: 'amac/p', machineId: 'amac', model: 'claude-opus-5-6' });
  await a.take('run', (m) => m.sessionId === mine.task.sessionIds[0]);
  a.send({ t: 'event', sessionId: mine.task.sessionIds[0], event: { kind: 'status', state: 'running' } });
  await see(`S.peer.incoming.filter((c) => /满了/.test(c.problem ?? '')).length === 2`, '满了的型号标出来');
  guest.send({ t: 'send', sessionId: sid, text: '再加一个 hover 变深' });
  await see(`document.querySelector('[data-action="peer-switch-go"]')`, '满额卡片上的按钮');
  await shot('手机-满额卡片');
  await assert.rejects(guest.request({ t: 'peer_switch', sessionId: sid, peerId: sonnet, agree: true, go: true }), /满了/);
  assert.ok(!g.msgs.some((m) => m.t === 'run' || m.t === 'peer_prepare'), '没有自动换');
  await click('[data-action="peer-switch-go"]');
  await see(`document.querySelector('[data-lent="${gpt}"]') && document.querySelector('[data-lent="${gem}"]') && !document.querySelector('[data-lent="${sonnet}"]')`, '面板：能用的能点，满了的不能点');
  assert.ok(!(await js(`document.querySelector('dialog').innerHTML.includes('${foreign}')`)), '没授权的不在面板里');
  await js(`document.querySelector('[data-lent="${gpt}"]').scrollIntoView({ block: 'center' })`);
  await shot('手机-选型号');
  await click(`[data-lent="${gpt}"]`);
  await see(`[...document.querySelectorAll('dialog button')].some((b) => b.innerText.includes('同意并换用'))`, '先同意共享内容');
  await shot('手机-同意');
  await js(`([...document.querySelectorAll('dialog button')].find((b) => b.innerText.includes('同意并换用')).click(), 1)`);
  run = await begin(a, 'gpt-5.5');
  assert.match(run.prompt, /再加一个 hover 变深/); assert.match(run.prompt, /按钮改成绿色了/); assert.match(run.prompt, /把首页按钮改成绿色/);
  assert.deepEqual(run.workspace, workspace);
  pass('名额满 → 选对方的另一个型号 → 同一事项接着跑，没发出的那句和之前的记录都带上，工作目录没变');

  // ---- 做到一半换到另一位授权人：这一轮不断 ----
  await assert.rejects(guest.request({ t: 'peer_switch', sessionId: sid, peerId: gem }), /先同意/);
  await guest.request({ t: 'peer_trust', id: gpt, sessionId: sid, trust: true });
  assert.deepEqual(await guest.request({ t: 'peer_switch', sessionId: sid, peerId: gem, agree: true }), { later: true });
  let s = await session((x) => x.peerNext, '等着换');
  assert.equal(s.peer.model, 'gpt-5.5');
  await sleep(300);
  assert.ok(!a.msgs.some((m) => m.t === 'peer_cancel' && m.turn === run.turn), '在跑的一轮没被打断');
  await see(`document.querySelector('#s-model').textContent === 'gemini-4-neon-high'`, '按钮显示下一轮用的');
  await finish(a, run, 'hover 也加好了');
  s = await session((x) => x.peer?.model === 'gemini-4-neon-high' && !x.peerNext, '做完才换');
  assert.ok(!(guest.msgs.filter((m) => m.t === 'peer_view').at(-1).peer.allowed ?? []).includes(sid), '换了授权人：“这个事项里都允许”不跟过去');
  guest.send({ t: 'send', sessionId: sid, text: '再检查一下' });
  run = await begin(o, 'gemini-4-neon-high');
  assert.match(run.prompt, /hover 也加好了/); assert.deepEqual(run.workspace, workspace);
  pass('做到一半换到另一位授权人：这一轮照常做完，下一轮换过去，记录还在，改文件要重新同意');

  // ---- 跑着的时候排队 + 换回自己的型号 ----
  await size(1280, 800);
  await see(`innerWidth === 1280`, '电脑宽度');
  await js(`document.querySelector('#s-model').closest('button').click()`);
  await see(`document.querySelector('.mpc-raw[data-id="claude-sonnet-5-6"], [data-tab="claude"]')`, '自己的型号也在面板里');
  await click('[data-tab="claude"]');
  await see(`document.querySelector('.mpc-raw[data-id="claude-sonnet-5-6"]')`, '自己的 Claude');
  await shot('电脑-选型号');
  await click('.mpc-raw[data-id="claude-sonnet-5-6"]');
  await session((x) => x.peerNext?.model === 'claude-sonnet-5-6', '等着换回自己的');
  guest.send({ t: 'send', sessionId: sid, text: '补一行说明' });
  await session((x) => x.queued?.length === 1, '排着');
  o.send({ t: 'peer_end', turn: run.turn, text: '检查过了，没问题' });
  await g.take('peer_end', (m) => m.turn === run.turn);
  ev({ kind: 'text', text: '检查过了，没问题' }); ev({ kind: 'status', state: 'idle' });
  const nat = await g.take('run', (m) => m.sessionId === sid);
  assert.equal(nat.model, 'claude-sonnet-5-6'); assert.equal(nat.text.split('\n')[0], '补一行说明');
  assert.equal(nat.freshThread, true); assert.equal(nat.claudeSessionId, undefined); assert.match(nat.history, /检查过了，没问题/);
  assert.deepEqual(nat.workspace, workspace);
  const native = (event) => g.send({ t: 'event', sessionId: sid, executionId: nat.executionId, event });
  native({ kind: 'status', state: 'running' }); native({ kind: 'init', claudeSessionId: 'c1', model: 'claude-sonnet-5-6', cwd: '/tmp/p' });
  native({ kind: 'text', text: '说明补好了' }); native({ kind: 'result', ok: true, summary: '说明补好了' }); native({ kind: 'report', status: 'done', text: '说明补好了' }); native({ kind: 'status', state: 'idle' });
  s = await session((x) => x.state === 'idle' && x.claudeSessionId === 'c1', '自己的型号做完');
  assert.ok(!s.peer && !s.peerLeft);
  await see(`document.querySelector('#s-model').textContent === 'claude-sonnet-5-6' && !document.querySelector('#peer-perm')`, '页面换回自己的');
  await shot('电脑-换回自己的');
  pass('换回自己的型号：排着的消息用新型号发出，带近期记录、新线程、同一个工作目录');

  // ---- 越权 ----
  const deny = (m, re) => assert.rejects(guest.request({ t: 'peer_switch', sessionId: sid, ...m }), re);
  await deny({ peerId: foreign, agree: true }, /邀请失效/);
  await deny({ peerId: 'nope', agree: true }, /邀请失效/);
  await deny({ peerId: '', agree: true }, /授权无效/);
  await deny({ model: 'gemini-4-neon-high' }, /没有 gemini/);
  await own.request({ t: 'peer_revoke', id: sonnet });
  await deny({ peerId: sonnet, agree: true }, /邀请失效/);
  await assert.rejects(own.request({ t: 'peer_switch', sessionId: sid, peerId: foreign, agree: true }), /找不到/);
  s = guest.msgs.filter((m) => m.t === 'session' && m.session.id === sid).at(-1).session;
  assert.equal(s.model, 'claude-sonnet-5-6'); assert.ok(!s.peer && !s.peerNext);
  pass('别人的授权、不存在的、撤了的、自己没有的型号、别人的事项：直接发请求都被拒，型号没变');

  // 自己的 → 共享的（下一条消息起），名额还满着的不能选
  assert.deepEqual(await guest.request({ t: 'peer_switch', sessionId: sid, peerId: gpt }), { later: false });
  guest.send({ t: 'send', sessionId: sid, text: '最后看一眼' });
  run = await begin(a, 'gpt-5.5');
  assert.match(run.prompt, /说明补好了/);
  assert.ok(!g.msgs.some((m) => m.t === 'run' && m.sessionId === sid), '没有同时在自己的电脑上跑');
  await finish(a, run, '看过了');
  pass('自己的型号也能再换成共享的，记录还在');
  // ---- 自己的型号在跑、选好了共享的，电脑断网又连回来（一直在跑）：不提前换；做完才换，自动的话不带过去 ----
  await guest.request({ t: 'peer_switch', sessionId: sid, model: 'claude-sonnet-5-6' });
  guest.send({ t: 'send', sessionId: sid, text: '跑个长的' });
  const long = await g.take('run', (m) => m.sessionId === sid);
  const lv = (x, event) => x.send({ t: 'event', sessionId: sid, executionId: long.executionId, event });
  lv(g, { kind: 'status', state: 'running' }); lv(g, { kind: 'init', claudeSessionId: 'c2', model: 'claude-sonnet-5-6', cwd: '/tmp/p' });
  await session((x) => x.claudeSessionId === 'c2', '在跑');
  await guest.request({ t: 'peer_switch', sessionId: sid, peerId: gpt });
  g.ws.close();
  await session((x) => x.state === 'stopped', '断线标成被打断', 45000);
  s = await session((x) => x.peerNext?.peer?.id === gpt, '还等着换');
  assert.ok(!s.peer, '断网时不提前换');
  const g2 = await connect('agent', gTok); socks.push(g2);
  g2.send({ t: 'hello', machine: { id: 'gmac', name: '小林的电脑' }, running: [sid], projects: [{ id: 'p', name: '官网改版', path: '/tmp/p', isGit: true }], features });
  s = await session((x) => x.state === 'running', '恢复成在跑');
  assert.ok(!s.peer && s.peerNext);
  lv(g2, { kind: 'interrupt', reason: 'network' }); lv(g2, { kind: 'error', message: '网络断了' }); lv(g2, { kind: 'status', state: 'error' });
  s = await session((x) => x.peer?.id === gpt, '这一轮结束才换');
  await sleep(300);
  assert.equal(s.autoResume, undefined); assert.equal(s.pending?.kind, 'failed');
  assert.ok(!g2.msgs.some((m) => m.t === 'peer_prepare'), '没有用户的话就不启动共享型号');
  pass('断网重连不提前换；这一轮失败后留着卡片等你，不自动把活交给共享型号');
  console.log('✔ 全过');
} catch (err) { console.error('✘', err); await shot('失败'); process.exitCode = 1; }
finally {
  for (const s of socks) s.ws.close();
  chrome?.kill(); relay.kill(); await sleep(500);
  for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  process.exit();
}
