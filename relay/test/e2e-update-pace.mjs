// 端到端：成员电脑每天最多自动更新一次、等没活再重启（relay/src/updatepace.ts、agent/src/selfupdate.ts 的 hold）。
// 真 relay + 真的安装包版电脑端（agent/scripts/build-package.mjs 打的包，由桌面 App 的守护 AgentHost 启动、真下载真换版），HOME / 数据目录都是临时的，
// Claude 命令行是假的（不花额度），跑没跑、跑了几次按它自己记的进程起止算。
// 1. 老电脑端（12-24 线上最后一版）连新服务器：有活时不发更新；没活了自动换新
// 2. 当天又出新版：没活也不再换
// 3. 第二天、一直有活：过了原来的强制重启时限也不重启；这期间服务器重启也不打断；等的时候又出新版，没活后直接换到最新的
// 4. 第二天、有活、用户点了更新：改成有时限的等，到点重启，活自动接上、只多跑一次
// 5. 第二天、能交接的活也等到结束后再换版
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-update-pace.mjs [旧版提交]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeRuns, writeFakeClaude } from './fake-claude.mjs';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { AgentHost } = createRequire(import.meta.url)('../../desktop-app/src/agenthost.js');
const OLD = process.argv[2] && process.argv[2] !== 'relay' ? process.argv[2] : '9ec16de6';
// 会话服务用 unix socket，路径不能太长：放 /tmp 下
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ap-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const home = path.join(TMP, 'home'), data = path.join(TMP, 'data'), rel = path.join(TMP, 'rel'), proj = path.join(TMP, 'demo'), hostHome = path.join(TMP, 'app');
for (const d of [home, data, path.join(rel, 'agent'), proj, hostHome, path.join(home, '.claude')]) fs.mkdirSync(d, { recursive: true });
for (const g of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', proj, ...g]);
const key = `${process.platform}-${process.arch}`;

// ---- 打包：旧版一个（从 git 取那个提交的代码），新版四个 ----
const oldSrc = path.join(TMP, 'old');
fs.mkdirSync(oldSrc);
execFileSync('/bin/sh', ['-c', `git archive ${OLD} agent shared desktop-app/src | tar -x -C "${oldSrc}"`], { cwd: ROOT });
execFileSync('cp', ['-c', '-R', path.join(ROOT, 'agent', 'node_modules'), path.join(oldSrc, 'agent', 'node_modules')]);
const pack = (dir, version, commit) => new Promise((resolve, reject) => {
  const out = path.join(TMP, 'pkg-' + version);
  const p = spawn(process.execPath, ['scripts/build-package.mjs', out], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ERRAND_AGENT_VERSION: version, ERRAND_COMMIT: commit } });
  p.on('exit', (c) => (c ? reject(new Error('打包失败 ' + version)) : resolve(out)));
});
const V = ['2026.1224.28', '2026.1225.1', '2026.1225.2', '2026.1225.3', '2026.1225.4', '2026.1225.5'];
const pk = await Promise.all(V.map((v, i) => pack(i ? path.join(ROOT, 'agent') : path.join(oldSrc, 'agent'), v, String(i).repeat(40))));
const publish = (i) => {
  for (const f of fs.readdirSync(pk[i]).filter((n) => n.endsWith('.tgz'))) fs.copyFileSync(path.join(pk[i], f), path.join(rel, 'agent', f));
  fs.copyFileSync(path.join(pk[i], 'latest.json'), path.join(rel, 'agent', 'latest.json'));
};

const claude = writeFakeClaude(TMP, home);
const { live, count, go } = fakeRuns(TMP);

let relay, log = '';
const startRelay = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: TMP, PORT: String(port), DATA_DIR: data, DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-123456',
      AUTO_UPDATE_TICK_MS: '500', AUTO_RESUME_TICK_MS: '300', AUTO_RESUME_RESTART_MS: '300', MACHINE_DROP_GRACE_MS: '500', CLAUDE_CAP_TICK_MS: '1000' } });
  relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {} await sleep(150); }
  throw new Error('relay 没起来\n' + log);
};
const stopRelay = () => new Promise((r) => { const p = relay; if (!p || p.exitCode !== null || p.signalCode) return r(); p.once('exit', r); p.kill(); setTimeout(() => p.kill('SIGKILL'), 8000).unref(); });
const post = async (p, body, token) => { const r = await fetch(`http://127.0.0.1:${port}/api/${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, 200, p + JSON.stringify(j)); return j.token; };

let client, member, machine, sessions = new Map(), phases = [], rq = 0; const waits = new Map();
const connect = async () => {
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${member}`);
  const see = (m) => { machine = m; const k = m.update && `${m.update.phase}:${m.update.text}`; if (k && phases.at(-1) !== k) phases.push(k); };
  client.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return waits.get(m.reqId)?.(m);
    if (m.t === 'state') { for (const s of m.sessions ?? []) sessions.set(s.id, s); if (m.machines?.[0]) see(m.machines[0]); }
    if (m.t === 'machine') see(m.machine);
    if (m.t === 'session') sessions.set(m.session.id, m.session);
  };
  await new Promise((r) => (client.onopen = r));
};
const request = async (m) => { const reqId = `r${++rq}`; const p = new Promise((r) => waits.set(reqId, r)); client.send(JSON.stringify({ ...m, reqId })); const r = await Promise.race([p, sleep(20_000).then(() => ({ ok: false, error: '超时' }))]); assert.ok(r.ok, `${m.t}: ${r.error}`); return r.data; };

let host, starts = [];
const startHost = (extra = {}) => {
  host = new AgentHost({ home: hostHome, bundledDir: path.join(pk[0], key), execPath: process.execPath,
    env: { ...testAgentEnv(home, path.join(hostHome, 'config.json')), TMPDIR: TMP, NODE_OPTIONS: `--import ${path.join(TMP, 'nofetch.mjs')}`, AGY_WARM: '0', ERRAND_VERSION_FETCH_MS: '1000', ERRAND_RESTART_IDLE_MAX_MS: '4000', ERRAND_HOLD_REFRESH_MS: '1000', ERRAND_RESTART_SUP_GRACE_MS: '0', ERRAND_SESSION_HOST: '0', ...extra },
    timing: { restartDelay: 200, healthy: 1000 },
    onEvent: (e) => { if (e.t === 'started') starts.push(e.version); } });
  host.start();
};
const agentLog = () => { try { return fs.readFileSync(host.logFile, 'utf8').slice(-3000); } catch { return ''; } };
const until = async (f, what, ms = 30_000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(100); } throw new Error(`等不到：${what}\nstarts=${starts}\nphases=${phases.slice(-6).join('\n')}\n${JSON.stringify([...sessions.values()].map((s) => [s.title, s.state, s.pending?.text]))}\n--relay--\n${log.slice(-2000)}\n--agent--\n${agentLog()}`); };
const sids = {};
const hold = async (n) => { const { task } = await request({ t: 'task_create', projectId: `${machine.id}/demo`, title: `HOLD-${n}`, text: `HOLD-${n}`, model: 'claude-opus-5-6' }); sids[n] = task.sessionIds[0]; await until(() => live(n), n + ' 真的跑起来'); await until(() => sessions.get(sids[n])?.state === 'running', n + ' 显示在跑'); };
const on = (i, ms) => until(() => machine?.online && machine.version?.pkg === V[i] && !(machine.version.behind && machine.version.latest === V[i]), `换到 ${V[i]}`, ms);
const seesNew = (i) => until(() => machine?.version?.latest === V[i], `电脑端看到新版 ${V[i]}`);
/** 过一天：停服务器，把“今天更新过”往前挪 24 小时，再起来 */
const nextDay = async () => {
  await sleep(300); client.close(); await stopRelay();
  const f = path.join(data, 'machines.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const m of j) if (m.autoUpdate?.restartedAt) m.autoUpdate.restartedAt -= 24 * 3600_000;
  fs.writeFileSync(f, JSON.stringify(j));
  await startRelay(); await connect(); await until(() => machine?.online, '电脑连回来');
};
const ok = (s) => console.log('✔', s);

let failed = false;
try {
  await startRelay();
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  member = await post('signup', { invite: await post('admin/invites', {}, admin), username: 'xiaolin', password: 'friend-pw-1' });
  const agentToken = await post('machines', { machineId: 'demo-mac', machineName: '示例电脑' }, member);
  fs.writeFileSync(path.join(hostHome, 'config.json'), JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken, machineId: 'demo-mac', machineName: '示例电脑', claudePath: claude, projects: [{ id: 'demo', name: '订单系统', path: proj }] }));
  // 老账号：没有存过更新时机
  await stopRelay();
  fs.rmSync(path.join(data, 'auto-update-when.json'), { force: true });
  await startRelay(); await connect();
  publish(0); startHost();
  await until(() => machine?.online && machine.version?.pkg === V[0], '老电脑端连上新服务器'); await sleep(1500);

  await hold('a1');
  publish(1); await seesNew(1); await sleep(6000);
  assert.deepEqual(starts, [V[0]]); assert.equal(count('a1'), 1); assert.ok(live('a1'));
  assert.ok(!phases.some((p) => /强制重启/.test(p)), '有活时没发更新');
  ok('老电脑端连新服务器、没设过更新时机：有活时不发更新，活没断');
  go('a1'); await on(1, 60_000);
  assert.deepEqual(starts, V.slice(0, 2));
  ok('没活了自动从老版本换到新版本');

  publish(2); await seesNew(2); await sleep(5000);
  assert.deepEqual(starts, V.slice(0, 2));
  ok('当天又出新版：没活也不再更新');

  const [owner] = JSON.parse(fs.readFileSync(path.join(data, 'machines.json'), 'utf8'));
  fs.writeFileSync(path.join(data, 'auto-update-when.json'), JSON.stringify({ [owner.accountId]: 'now' }));
  await hold('a2'); await nextDay();
  await until(() => phases.some((p) => /等手上没活时再重启/.test(p)), '新电脑端说在等没活');
  await sleep(6000);
  assert.deepEqual(starts, V.slice(0, 2)); assert.equal(count('a2'), 1); assert.ok(live('a2'));
  client.close(); await stopRelay(); await startRelay(); await connect(); await until(() => machine?.online, '电脑连回来');
  publish(3); await until(() => phases.some((p) => p.includes(`新版本 ${V[3]} 已下载`)), '等的时候换成更新的版本');
  assert.deepEqual(starts, V.slice(0, 2)); assert.equal(count('a2'), 1);
  ok('第二天一直有活：过了 4 秒的强制时限也没重启；等的时候服务器重启、又出新版，活都没断');
  go('a2'); await on(3, 60_000);
  assert.deepEqual(starts, [V[0], V[1], V[3]]);
  ok('没活后直接换到最新的，跳过中间那版');

  await hold('a3'); publish(4); await nextDay();
  await until(() => /等手上没活时再重启/.test(phases.at(-1)), '又在等');
  await sleep(1500); assert.equal(count('a3'), 1);
  const r = await request({ t: 'update_agents', machineIds: ['demo-mac'] });
  assert.ok(r.results[0].ok, JSON.stringify(r));
  await on(4, 40_000);
  assert.ok(phases.some((p) => /按你的要求更新/.test(p)));
  await until(() => count('a3') === 2 && live('a3'), '打断的活自动接上'); await sleep(2000);
  assert.equal(count('a3'), 2);
  ok('用户点了更新：改成有时限的等，到点换好；活自动接上，只重跑一次');
  go('a3'); await until(() => !live('a3'), 'a3 做完'); await sleep(1000);

  await host.stop(); starts = [];
  startHost({ ERRAND_SESSION_HOST: '1' });
  await until(() => starts.length && machine?.online, '带会话服务的电脑端起来'); await sleep(3000);
  await hold('a4'); const pid = live('a4');
  publish(5); await nextDay(); await seesNew(5);
  await until(() => /等手上没活时再重启/.test(phases.at(-1)), '先等着'); assert.deepEqual(starts, [V[4]]);
  await sleep(7500);
  assert.deepEqual(starts, [V[4]]); assert.equal(count('a4'), 1); assert.equal(live('a4'), pid);
  go('a4'); await until(() => sessions.get(sids.a4)?.state !== 'running', '这件活正常做完');
  assert.equal(count('a4'), 1);
  await on(5, 60_000); assert.deepEqual(starts, [V[4], V[5]]);
  ok('能交接的活也等到结束后再换版');
  console.log('E2E PASS');
} catch (err) { failed = true; console.log('✘', err.stack ?? err); }
client?.close();
try { await host?.stop(); } catch {}
await stopRelay(); await sleep(500);
if (process.env.KEEP) console.log(TMP);
else fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
