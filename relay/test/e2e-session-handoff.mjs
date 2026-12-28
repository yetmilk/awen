import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const scratch = fs.mkdtempSync(path.join(root, 'out/handoff-'));
const home = path.join(scratch, 'home');
if (modelsEnabled()) fs.cpSync(process.env.HANDOFF_TEST_PROFILE, home, { recursive: true });

function modelsEnabled() {
  if (!process.argv[2] || !process.env.HANDOFF_TEST_PROFILE) return false;
  const profile = fs.realpathSync(process.env.HANDOFF_TEST_PROFILE);
  assert.ok(profile.startsWith(path.join(root, 'out', 'handoff-profile-')));
  return true;
}
const cfg = path.join(scratch, 'config.json');
const token = randomUUID();
const models = process.argv.slice(2);
const sample = path.join(scratch, 'sample');
fs.mkdirSync(sample);
const local = '127.0.0.1';
const free = net.createServer().listen(0, local);
await once(free, 'listening');
const port = free.address().port;
await new Promise(resolve => free.close(resolve));
const bridge = new WebSocketServer({ host: local, port: 0 });
await once(bridge, 'listening');
fs.writeFileSync(cfg, JSON.stringify({
  relayUrl: 'ws://' + local + ':' + bridge.address().port + '/ws', agentToken: token,
  claudePath: process.env.HANDOFF_TEST_CLAUDE,
  machineId: 'handoff', machineName: '隔离验收', dataDir: path.join(home, 'data'),
  projects: [{ id: 'sample', name: '隔离验收', path: sample }],
}));
const env = { ...testAgentEnv(home, cfg), TMPDIR: scratch, AGY_WARM: '0', GIT_CEILING_DIRECTORIES: scratch,
  ERRAND_SELFUPDATE_REPO: sample, ERRAND_MANAGED: 'launchd', ERRAND_RESTART_SUP_GRACE_MS: '0',
  CODEX_HOME: path.join(home, '.codex') };
const relayEnv = { ...env, PORT: String(port), HOST: local, DATA_DIR: path.join(scratch, 'relay'),
  RELAY_SECRET: randomUUID() + randomUUID(), RELAY_PASSWORD: randomUUID(), RELAY_AGENT_TOKEN: token, AUTO_UPDATE_AGENTS: '0' };
const base = 'http://' + local + ':' + port;
const received = [], replies = [], runs = [], hellos = [];
let chrome, page, evaluate;
let relay, agent, web, pipe, log = '', synced = 0;
function start(folder, args, environment) {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
    cwd: path.join(root, folder), env: environment, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-5000); });
  return child;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const closed = once(child, 'exit');
  child.kill('SIGTERM');
  await closed;
}
async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await sleep(50);
  } while (Date.now() < deadline);
  throw Error('等待超时：' + label);
}
async function launchRelay() {
  relay = start('relay', ['src/server.ts'], relayEnv);
  await until(() => fetch(base + '/api/version').then(result => result.ok, () => false), 'relay');
}
function launchAgent() {
  agent = start('agent', ['src/index.ts', cfg], env);
}
bridge.on('connection', downstream => {
  let ready = false, flushed = false;
  function confirm() {
    if (!ready || !flushed || downstream.readyState !== 1) return;
    pipe = downstream;
    synced++;
  }
  const upstream = new WebSocket('ws://' + local + ':' + port + '/ws?role=agent', { headers: { Authorization: 'Bearer ' + token } });
  const queue = [];
  upstream.on('error', () => {});
  upstream.on('open', () => queue.forEach(data => upstream.send(data)));
  upstream.on('close', code => code === 1006 ? downstream.terminate() : downstream.close(code === 1012 ? 1012 : 1011));
  downstream.on('close', () => upstream.close());
  downstream.on('error', () => {});
  upstream.on('message', data => {
    const msg = JSON.parse(String(data));
    if (msg.t === 'host_ready') { ready = true; confirm(); }
    if (msg.t === 'run') runs.push(msg.sessionId);
    if (downstream.readyState === 1) downstream.send(String(data));
  });
  downstream.on('message', data => {
    const msg = JSON.parse(String(data));
    if (msg.t === 'hello') hellos.push(msg);
    if (msg.t === 'providers') console.log('可用引擎', msg.providers?.filter(provider => provider.ready).map(provider => provider.id));
    if (msg.t === 'synced') { flushed = true; confirm(); }
    if (msg.t === 'event' || msg.t === 'reply') received.push(msg);
    if (msg.event?.kind === 'error') console.log('执行错误', msg.event.message.slice(0, 160));
    if (upstream.readyState === 0) queue.push(String(data));
    if (upstream.readyState === 1) upstream.send(String(data));
  });
});
async function openPage(token) {
  const profile = path.join(scratch, 'browser');
  chrome = spawn(process.env.CHROME, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--disable-background-networking', base + '/'],
    { env: { ...env, HANDOFF_TEST_PROFILE: '' }, stdio: 'ignore' });
  const file = path.join(profile, 'DevToolsActivePort');
  await until(() => fs.existsSync(file), '浏览器');
  const browserPort = Number.parseInt(fs.readFileSync(file, 'utf8'), 10);
  const pages = await (await fetch('http://127.0.0.1:' + browserPort + '/json/list')).json();
  page = new WebSocket(pages.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await once(page, 'open');
  let counter = 0;
  const calls = new Map();
  page.on('message', data => {
    const message = JSON.parse(String(data));
    calls.get(message.id)?.(message.result);
    calls.delete(message.id);
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++counter;
    const timer = setTimeout(() => reject(Error('浏览器没有响应 ' + method)), 10000);
    calls.set(id, result => { clearTimeout(timer); resolve(result); });
    page.send(JSON.stringify({ id, method, params }));
  });
  evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
  await until(() => evaluate('location.origin === ' + JSON.stringify(base) + ' && document.readyState === "complete"'), '打开页面');
  await evaluate('localStorage.setItem("rc_token",' + JSON.stringify(token) + ')');
  await call('Page.reload', {});
  await until(() => evaluate('S.connected && S.machines.some(machine => machine.online)'), '网页上线');
  await evaluate('window.handoffPage = true');
}
async function client() {
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: relayEnv.RELAY_PASSWORD }) })).json();
  web = new WebSocket('ws://' + local + ':' + port + '/ws?role=client&token=' + login.token);
  web.on('message', data => replies.push(JSON.parse(String(data))));
  await once(web, 'open');
  if (process.env.CHROME && !page) await openPage(login.token);
}
async function request(msg) {
  const reqId = randomUUID();
  web.send(JSON.stringify({ ...msg, reqId }));
  const reply = await until(() => replies.find(item => item.reqId === reqId), msg.t);
  assert.ok(reply.ok, reply.error);
  return reply.data;
}
function hostPids() {
  const folder = path.join(home, '.errand/session-hosts');
  return fs.readdirSync(folder, { recursive: true }).filter(file => file.endsWith('.json')).map(file => JSON.parse(fs.readFileSync(path.join(folder, file))).pid);
}
function children(pid) {
  return execFileSync('ps', ['-axo', 'ppid=,pid='], { encoding: 'utf8' }).trim().split('\n')
    .map(line => line.trim().split(/\s+/).map(Number)).filter(pair => pair[0] === pid).map(pair => pair[1]);
}
try {
  await launchRelay();
  launchAgent();
  await until(() => synced, '隔离电脑连入');
  await client();
  const host = hostPids()[0];
  assert.ok(host);
  let termId;
  if (models.length) await sleep(4000);
  const ids = [];
  for (const model of models) {
    const { session } = await request({ t: 'create_session', projectId: 'handoff/sample', model,
      text: '这是隔离测试，请只在当前目录执行一次 shell 命令 sleep 25，然后回复 HANDOFF_OK，不要修改文件。' });
    ids.push(session.id);
    await until(() => received.find(item => item.sessionId === session.id && ['init', 'error'].includes(item.event.kind)), '模型启动', 60000);
    assert.ok(!received.some(item => item.sessionId === session.id && item.event.kind === 'error'));
  }
  if (ids.length) termId = (await request({ t: 'term_open', sessionId: ids[0], cols: 80, rows: 24 })).term.id;
  if (process.env.HANDOFF_CONTROL) await until(() => received.some(item => item.event?.kind === 'tool'), '执行命令', 60000);
  let before = children(host);
  console.log('运行中', models, '会话服务', host, '子进程', before);
  const measurements = [];
  for (let iteration = 0; iteration < (page ? 5 : 1); iteration++) {
    const target = synced + 1;
    const begin = Date.now();
    await stop(relay);
    await launchRelay();
    await until(() => synced >= target, '部署重连');
    if (page) await until(() => evaluate('window.handoffPage && S.connected && S.machines.some(machine => machine.online)'), '网页原地重连');
    measurements.push(Date.now() - begin);
  }
  console.log('切换至重新同步', measurements, 'ms');
  await client();
  if (!ids.length) {
    termId = randomUUID();
    pipe.send(JSON.stringify({ t: 'term_open', reqId: 'term', projectId: 'sample', sessionId: 'sample', termId, cols: 80, rows: 24 }));
    const term = await until(() => received.find(item => item.reqId === 'term'), '终端');
    assert.ok(term.ok, term.error);
    before = children(host);
  }
  const nextSync = synced + 1;
  const ended = once(agent, 'exit');
  pipe.send(JSON.stringify({ t: 'restart_agent', reqId: 'test-restart', now: true }));
  await until(() => agent.exitCode !== null, '旧连接退出');
  assert.equal((await ended)[0], 0);
  launchAgent();
  await until(() => synced >= nextSync, '新版进程上线');
  const latest = hellos.at(-1);
  assert.notEqual(latest.bootAt, hellos[0].bootAt);
  assert.ok(latest.terminals.some(term => term.id === termId));
  assert.ok(hostPids().includes(host));
  const after = children(host);
  console.log('新连接接回', latest.running, '子进程', after);
  assert.ok(before.length && before.every(pid => after.includes(pid)));
  for (const id of ids) {
    assert.ok(latest.running.includes(id));
    if (process.env.HANDOFF_CONTROL) {
      await request({ t: 'send', sessionId: id, text: '改成 HANDOFF_CONTROLS_OK，不要再启动命令。', now: true });
      const injection = await until(() => received.find(item => item.sessionId === id && item.event?.kind === 'inject'), '接回后插话');
      assert.ok(injection.event.ok, injection.event.reason);
      web.send(JSON.stringify({ t: 'stop', sessionId: id }));
      await until(() => received.some(item => item.sessionId === id && item.event.kind === 'status' && item.event.state === 'stopped'), '接回后停止');
      console.log('已插话并停止', id);
      continue;
    }
    await until(() => received.some(item => item.sessionId === id && item.event.kind === 'status' && item.event.state !== 'running'), '交付', 120000);
    const events = received.filter(item => item.sessionId === id).map(item => item.event);
    assert.equal(runs.filter(sid => sid === id).length, 1);
    assert.equal(events.filter(event => event.kind === 'result' && event.ok).length, 1);
    assert.match(JSON.stringify(events), /HANDOFF_OK/);
  }
  pipe.send(JSON.stringify({ t: 'term_close', termId }));
  await stop(agent);
  assert.deepEqual(hostPids(), []);
  console.log('通过：接管、单次交付、主动退出');
} catch (error) {
  console.error(log.replaceAll(token, '[token]').slice(-1400));
  throw error;
} finally {
  page?.close();
  await stop(chrome);
  web?.close();
  await stop(agent);
  await stop(relay);
  bridge.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
