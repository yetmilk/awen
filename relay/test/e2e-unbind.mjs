// 端到端：一台电脑从账号 A 断开、接到账号 B（relay/src/unbind.ts + agent/src/binding.ts、unbound.ts、bindcli.ts）。
// 真 relay + 真源码版电脑端进程（agent/src/index.ts，外面套一个“退出就拉起”的循环，和 launchd 一样），全在临时目录、随机端口，HOME 也换掉；
// 不跑模型、不碰这台电脑上真的电脑端。
// - 旧版共享令牌接入的电脑（以前没有断开入口）：A 在网页断开 → 拿到 6 位数 → B 填数接上 → A 里没有了、B 里在线
// - 断开时在跑的事项：停下、事项暂停、不留运行中；共享令牌不能再把它连回来
// - 电脑本机断开（npm run unbind）→ npm run bind -- 安装码 接回 A：还是原来那台（id 不变）
// - B 里另有一台同名电脑：不顶掉它；离线、旧版电脑端也能断；重复断开 404；别的账号断不了
// 用法（在仓库根目录，先在 agent、relay 里 npm ci）：node relay/test/e2e-unbind.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AGENT = path.join(ROOT, 'agent');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'e2e-unbind-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : x ?? ''); };
const until = async (fn, what, ms = 30_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error('等不到：' + what); };
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const B = `http://127.0.0.1:${port}`;

let rlog = '';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), DESKTOP_RELEASE_DIR: path.join(tmp, 'desktop'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', PUBLIC_URL: '', AUTO_RESUME_RESTART_MS: '100', AUTO_RESUME_TICK_MS: '100', MACHINE_DROP_GRACE_MS: '500' },
});
relay.stdout.on('data', (d) => (rlog += d)); relay.stderr.on('data', (d) => (rlog += d));

const post = async (p, body, token) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };

// 真电脑端：独立的 HOME、数据目录、配置；不传任何真实的 ERRAND_* / 令牌
const home = path.join(tmp, 'home');
const proj = path.join(tmp, 'proj');
const work = path.join(tmp, 'agent'); // config.json 所在（cwd）
for (const d of [home, proj, work]) fs.mkdirSync(d, { recursive: true });
const cfgFile = path.join(work, 'config.json');
const cfg = () => JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'macbook-pro', machineName: '测试笔记本', dataDir: path.join(tmp, 'data'), projects: [{ id: 'p1', name: 'proj', path: proj }], claude: false, terminal: false }));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND|RELAY|AWEN|CLAUDE|ANTHROPIC|OPENAI|CODEX|GEMINI)/i.test(k)));
const agentEnv = { ...clean, HOME: home, USERPROFILE: home, AGY_BIN: path.join(home, 'no-agy'), ERRAND_HOME: path.join(tmp, 'data'), ERRAND_UNBOUND_POLL_MS: '300', ERRAND_MANAGED: 'launchd', ERRAND_SESSION_HOST: '0', ERRAND_LOOP: '2' };
const tsx = path.join(AGENT, 'node_modules', 'tsx', 'dist', 'loader.mjs');
let alog = '', keep = true, child, starts = 0;
function startAgent() {
  starts++;
  child = spawn(process.execPath, ['--import', `file://${tsx}`, path.join(AGENT, 'src', 'index.ts'), cfgFile], { cwd: work, env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => (alog += d)); child.stderr.on('data', (d) => (alog += d));
  child.on('exit', () => { if (keep) setTimeout(startAgent, 300); });
}
const cli = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--import', `file://${tsx}`, path.join(AGENT, 'src', 'bindcli.ts'), ...args], { cwd: work, env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('exit', (code) => resolve({ code, out }));
});

function watchClient(token) {
  const c = { ws: new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`), msgs: [], state: null };
  c.ws.onmessage = (e) => { const m = JSON.parse(e.data); c.msgs.push(m); if (m.t === 'state') c.state = m; };
  c.on = (id) => c.state?.machines?.find((m) => m.id === id);
  let n = 0;
  c.ask = async (m) => { const reqId = `r${++n}`; c.ws.send(JSON.stringify({ ...m, reqId })); return until(() => c.msgs.find((x) => x.reqId === reqId), m.t); };
  return c;
}
async function fakeAgent(token, hello) {
  const a = { ws: new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${token}`), msgs: [] };
  a.ws.onmessage = (e) => { const m = JSON.parse(e.data); a.msgs.push(m); if (m.reqId) a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  a.closed = new Promise((r) => (a.ws.onclose = (e) => r(e.code)));
  await Promise.race([new Promise((r) => (a.ws.onopen = r)), a.closed]);
  if (a.ws.readyState === 1) a.ws.send(JSON.stringify({ t: 'hello', projects: [], running: [], features: [], ...hello }));
  await sleep(200);
  return a;
}

try {
  await until(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动', 40_000);
  const A = (await post('/api/login', { username: 'admin', password: 'pw123456' })).body.token;
  const invite = (await post('/api/admin/invites', {}, A)).body.token;
  const F = (await post('/api/signup', { invite, username: 'xiaolin', password: 'friend-pw-1' })).body.token;
  const ca = watchClient(A), cb = watchClient(F);
  await until(() => ca.state && cb.state, '两个账号的网页');

  // ---------- 1. A 在网页断开 → B 填 6 位数接上 ----------
  startAgent();
  await until(() => ca.on('macbook-pro')?.online, 'A 的电脑上线', 60_000);
  check(true, '真电脑端用旧版共享令牌接在 A 上');
  check((await post('/api/machines/disconnect', { machineId: 'macbook-pro' }, F)).status === 404 && ca.on('macbook-pro')?.online, '别的账号断不了 A 的电脑');
  const startsBefore = starts;
  const r = await post('/api/machines/disconnect', { machineId: 'macbook-pro' }, A);
  check(r.status === 200 && /^\d{6}$/.test(r.body.code ?? ''), 'A 断开：成功，拿到 6 位数', JSON.stringify(r.body));
  check(!JSON.stringify(r.body).includes('secret'), '返回里没有 secret');
  check(!cfg().agentToken && cfg().unbound && cfg().projects.length === 1, '电脑本机的令牌清掉了，项目设置还在', JSON.stringify(Object.keys(cfg())));
  await until(() => !ca.on('macbook-pro'), 'A 里没有这台电脑');
  check(true, 'A 的电脑列表里没有它了');
  await until(() => starts > startsBefore && /等着接上/.test(alog), '电脑端重启后等着接账号');
  const info = await fetch(`${B}/api/pair/info?code=${r.body.code}`, { headers: { authorization: `Bearer ${F}` } }).then((x) => x.json());
  check(info.machineName === '测试笔记本', 'B 填数能看到是哪台电脑', JSON.stringify(info));
  const cf = await post('/api/pair/confirm', { code: r.body.code, machineName: '' }, F);
  check(cf.status === 200, 'B 确认：没有报“接在别的账号上”', JSON.stringify(cf));
  await until(() => cb.on(cf.body.machineId)?.online, 'B 里在线', 40_000);
  check(!ca.on('macbook-pro') && cfg().username === 'xiaolin', 'B 里在线，A 里还是没有');
  const back = await fakeAgent('agtok-123456', { machine: { id: 'macbook-pro', name: '冒充' } });
  await sleep(1500);
  check(!ca.on('macbook-pro') && back.ws.readyState === 1 && !back.msgs.some((m) => m.t === 'unbind'), '断开过的电脑不能再凭共享令牌连回 A；旧版的先挂着，不会一秒一次地重连');
  back.ws.close();
  const back2 = await fakeAgent('agtok-123456', { machine: { id: 'macbook-pro', name: '离线时被断开的' }, features: ['unbind'] });
  await until(() => back2.msgs.some((m) => m.t === 'unbind' && m.machineId === 'macbook-pro' && m.username === 'admin'), '让新版清掉令牌');
  check(!ca.on('macbook-pro'), '离线时被断开的新版：一上线就让它清掉令牌、等着接新账号');
  back2.ws.close();

  // ---------- 2. 电脑本机断开，再接回 A ----------
  const u = await cli('unbind', '--yes');
  check(u.code === 0 && /已断开/.test(u.out) && /填 \d{6}/.test(u.out), '本机 npm run unbind：不用原账号在场就断开了，给出 6 位数', u.out);
  await until(() => !cb.on(cf.body.machineId), 'B 里没有了');
  check(!cfg().agentToken, '本机令牌清掉了');
  const inv = (await post('/api/pair/invite', {}, A)).body.code;
  const b2 = await cli('bind', inv);
  check(b2.code === 0 && /已接到账号「admin」/.test(b2.out), 'npm run bind -- 安装码：接到 A', b2.out);
  await until(() => ca.on('macbook-pro')?.online, 'A 里又在线', 40_000);
  check(cfg().machineId === 'macbook-pro', '接回 A 还是原来那台（id 没变）', cfg().machineId);
  keep = false;
  const gone = new Promise((x) => child.once('exit', x));
  child.kill('SIGTERM');
  await gone;
  await until(() => !ca.on('macbook-pro')?.online, '离线');

  // ---------- 3. 离线也能断；没有码 ----------
  const off = await post('/api/machines/disconnect', { machineId: 'macbook-pro' }, A);
  check(off.status === 200 && !off.body.code, '离线的电脑也能断开（没有 6 位数，到电脑上接）', JSON.stringify(off.body));
  check((await post('/api/machines/disconnect', { machineId: 'macbook-pro' }, A)).status === 404, '再断一次：说已经断开了');
  const ghost = await fakeAgent(cfg().agentToken, { machine: { id: 'macbook-pro', name: 'x' } });
  check(ghost.ws.readyState !== 1, '它手上的旧令牌作废了');

  // ---------- 4. 有事项在跑、旧版电脑端 ----------
  const FEAT = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'restart', 'auto_resume'];
  const old = await fakeAgent('agtok-123456', { machine: { id: 'old-pc', name: '旧电脑' }, projects: [{ id: 'p1', name: 'proj', path: proj, isGit: true }], features: FEAT, managed: 'launchd', bootAt: Date.now() });
  old.ws.send(JSON.stringify({ t: 'synced' }));
  await until(() => ca.on('old-pc')?.online, '旧电脑上线');
  const c = await ca.ask({ t: 'task_create', title: '导出报表', text: '导出报表', projectId: 'old-pc/p1', machineId: 'old-pc' });
  const task = c.data?.task ?? c.task;
  const W = task.sessionIds[0];
  await until(() => old.msgs.find((m) => m.t === 'run' && m.sessionId === W), '开始跑');
  old.ws.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  await sleep(200);
  const o = await post('/api/machines/disconnect', { machineId: 'old-pc' }, A);
  check(o.status === 200 && !o.body.code, '旧版电脑端也能断开', JSON.stringify(o.body));
  check(old.msgs.some((m) => m.t === 'stop' && m.sessionId === W), '断开前让它停下在跑的');
  await sleep(1500); // 过了掉线宽限和自动继续的时间
  const sess = [...ca.msgs].reverse().find((m) => m.t === 'session' && m.session?.id === W)?.session;
  check(sess?.state === 'stopped' && !sess.autoResume && !sess.waiting, '执行会话停了，不排自动继续', JSON.stringify({ s: sess?.state, a: sess?.autoResume }));
  const saved = JSON.stringify([...ca.msgs].reverse().find((m) => m.t === 'tasks')?.tasks?.find((x) => x.id === task.id) ?? {});
  check(saved.includes('"pauseState"') && saved.includes('和账号断开了，停在这里'), '事项暂停了，写明原因', saved.slice(0, 400));

  // ---------- 5. 同名电脑、同一个账号换令牌 ----------
  const mk = async (body, token) => { const s = (await post('/api/pair/start', body)).body; const x = (await post('/api/pair/confirm', { code: s.code }, token)).body; return { ...x, ...(await post('/api/pair/poll', { secret: s.secret })).body }; };
  const other = await mk({ hostname: 'MacBook-Pro.local' }, F);
  const mine = await mk({ hostname: 'MacBook-Pro.local', machineId: other.machineId, homes: { admin: other.machineId } }, F);
  check(mine.machineId !== other.machineId, 'B 里已有一台同名电脑：新接的另起 id，不顶掉它', JSON.stringify([other.machineId, mine.machineId]));
  const again = await mk({ hostname: 'x', machineId: mine.machineId, homes: { xiaolin: mine.machineId } }, F);
  check(again.machineId === mine.machineId, '同一台重新接：沿用原来的 id');
  const same = await post('/api/agent/unbind', { machineId: again.machineId, to: again.agentToken }, again.agentToken);
  check(same.status === 200 && (await fetch(`${B}/api/machines`, { headers: { authorization: `Bearer ${F}` } }).then((x) => x.json())).tokens.some((x) => x.machineId === again.machineId), '改接后收尾：还是同一账号同一台就不动');
  const moved = await mk({ hostname: 'x', machineId: again.machineId, homes: { xiaolin: again.machineId } }, A);
  await post('/api/agent/unbind', { machineId: again.machineId, to: moved.agentToken }, again.agentToken);
  check(!(await fetch(`${B}/api/machines`, { headers: { authorization: `Bearer ${F}` } }).then((x) => x.json())).tokens.some((x) => x.machineId === again.machineId), '直接改接到 A：B 里那份收掉了');
  const oldApp = await mk({ hostname: 'x', machineId: 'old-pc' }, A);
  check(oldApp.machineId === 'old-pc', '旧版 App（不报 homes）断开后接回同一个账号：还是原来那台', oldApp.machineId);
  // ---------- 6. 没填 machineId 的配置；晚到的断开不清新令牌 ----------
  const { unbindConfig } = await import('../../agent/src/binding.ts');
  const f = path.join(tmp, 'c.json');
  fs.writeFileSync(f, JSON.stringify({ relayUrl: 'ws://x/ws', agentToken: 'new', projects: [] }));
  unbindConfig(f, { token: 'old', username: 'admin', machineId: 'm' });
  check(JSON.parse(fs.readFileSync(f, 'utf8')).agentToken === 'new', '已经换成新账号的令牌：旧进程晚到的断开不会清掉它');
  unbindConfig(f, { token: 'new', username: 'admin' });
  const cj = JSON.parse(fs.readFileSync(f, 'utf8'));
  check(!cj.agentToken && !!cj.homes.admin, '配置里没填电脑 id 也记得住', JSON.stringify(cj));
  // ---------- 7. 猜码 ----------
  const real = (await post('/api/pair/start', { hostname: 'victim' })).body.code;
  let last; for (let i = 0; i < 11; i++) last = await post('/api/pair/confirm', { code: String((Number(real) + 1 + i) % 1e6).padStart(6, '0') }, F);
  check(last.status === 429 && (await post('/api/pair/confirm', { code: real }, F)).status === 429, '同一个账号试错 10 次就不让再试，猜不到别人的码', JSON.stringify(last));
  check((await post('/api/agent/unbind', { machineId: 'x' }, 'et_bad')).status === 401 && (await post('/api/agent/unbind', {})).status === 401, '没有令牌 / 假令牌不能断开');
} catch (err) {
  bad++;
  console.log('✘', err.message, '\n--- relay\n' + rlog.slice(-1500), '\n--- agent\n' + alog.slice(-2500));
}
keep = false;
child?.kill('SIGKILL');
relay.kill();
await sleep(500);
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
