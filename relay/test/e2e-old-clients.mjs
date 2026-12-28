import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 旧版客户端照常能连（服务器兼容没及时更新的电脑端）：用新的 relay（这个分支的代码）+ 真的旧版接活程序（分支开出来之前 main 上的代码，
// 也就是用户两台电脑现在跑的 git 版），旧共享令牌（RELAY_AGENT_TOKEN）接入。全部在临时目录：独立的 HOME、relay 数据目录、随机端口。
// 测：
//   1. 旧版接活程序（hello 里没有 version.pkg、managed 没有 'app'）用旧共享令牌连上、在线、项目看得到
//   2. 不被当成安装包版：不会收到安装包版的更新（version.pkg 为空），服务器上发布了安装包版的接活程序也一样
//   3. 新的公开接口（配对、下载）不影响旧接口：旧的 /api/login、/api/version、首页照常
//   4. 安装包版电脑和它同时在线，互不影响
// 用法（仓库根目录）：node relay/test/e2e-old-clients.mjs [旧版本的提交，默认 git merge-base HEAD origin/main]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const waitFor = async (fn, what, ms = 30_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(300); } throw new Error('等不到：' + what); };

const base = process.argv[2] || execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: ROOT, encoding: 'utf8' }).trim();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-old-clients-'));
const procs = [];
// 整个进程组一起杀（npx / tsx 外面那层退了，里面的 node 还会留着）
const killAll = () => { for (const p of procs) try { process.kill(-p.pid, 'SIGKILL'); } catch {} };
process.on('exit', killAll);

// ---------- 旧版接活程序：从 git 取出那个提交的 agent/ 和 shared/，依赖用 APFS 克隆拷一份（不用链接，不占额外空间） ----------
const old = path.join(tmp, 'old');
fs.mkdirSync(old);
execFileSync('/bin/sh', ['-c', `git archive ${base} agent shared | tar -x -C "${old}"`], { cwd: ROOT });
execFileSync('cp', ['-c', '-R', path.join(ROOT, 'agent', 'node_modules'), path.join(old, 'agent', 'node_modules')]);
check(!fs.readFileSync(path.join(old, 'shared', 'protocol.ts'), 'utf8').includes('pkg?: string'), `取到的是旧版代码（${base.slice(0, 7)}，协议里还没有 version.pkg）`);

// ---------- relay（新代码） ----------
const port = await freePort();
const B = `http://127.0.0.1:${port}`;
const rel = path.join(tmp, 'desktop');
fs.mkdirSync(path.join(rel, 'agent'), { recursive: true });
const LEGACY = 'legacy-shared-token-123456';
const relay = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'data'), DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: LEGACY, AUTO_UPDATE_TICK_MS: '500' },
  stdio: ['ignore', 'pipe', 'pipe'], detached: true,
});
procs.push(relay);
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
await waitFor(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动');
const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const login = await post('/api/login', { username: 'admin', password: 'pw123456' });
check(typeof login.token === 'string', '旧接口 /api/login 照常');
check((await fetch(`${B}/`)).status === 200, '首页照常');
const admin = login.token;
async function state() {
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${admin}`);
  const msgs = [];
  c.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (c.onopen = r));
  for (let i = 0; i < 40 && !msgs.some((m) => m.t === 'state'); i++) await sleep(50);
  c.close();
  return msgs.find((m) => m.t === 'state') ?? {};
}

// ---------- 启动旧版接活程序 ----------
const home = path.join(tmp, 'home');
const proj = path.join(tmp, 'proj');
fs.mkdirSync(home);
fs.mkdirSync(proj);
fs.writeFileSync(path.join(old, 'agent', 'config.json'), JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: LEGACY, machineId: 'old-git', machineName: '旧版 git 电脑', claudeAccounts: [],
  projects: [{ id: 'oldproj', name: 'OldProj', path: proj }],
}, null, 2));
const agent = spawn(path.join(old, 'agent', 'node_modules', '.bin', 'tsx'), ['src/index.ts'], {
  cwd: path.join(old, 'agent'),
  env: { ...testAgentEnv(home, path.join(old, 'agent', 'config.json')) },
  stdio: ['ignore', 'pipe', 'pipe'], detached: true,
});
procs.push(agent);
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

try {
  const m = await waitFor(async () => (await state()).machines?.find((x) => x.id === 'old-git' && x.online), '旧版电脑在线', 60_000);
  check(!!m, '旧版接活程序用旧共享令牌连上、在线');
  check(!m.version?.pkg && m.managed !== 'app', '不被当成安装包版（没有 version.pkg、managed 不是 app）', JSON.stringify({ managed: m.managed, v: m.version }));
  const st = await state();
  check((st.projects ?? []).some((p) => p.id === 'old-git/oldproj' && p.machineId === 'old-git'), '旧版电脑的项目看得到', JSON.stringify(st.projects));

  // 服务器发布安装包版的接活程序 9.9.9：旧版 git 电脑不会因此收到更新、也不会被判落后
  fs.writeFileSync(path.join(rel, 'agent', 'latest.json'), JSON.stringify({ version: '9.9.9', commit: 'f'.repeat(40), files: {} }));
  await sleep(3000);
  const m2 = (await state()).machines.find((x) => x.id === 'old-git');
  check(m2.online && !m2.version?.pkg, '发布安装包版更新后：旧版电脑照常在线', JSON.stringify(m2.version));
  check(!/self_update[^\n]*old-git|old-git[^\n]*self_update/.test(rlog) && !/收到更新|self_update/.test(alog), '旧版电脑没收到安装包版的更新', alog.split('\n').filter((l) => /update/i.test(l)).join(' | '));

  // 同时有一台安装包版电脑（新协议，专属令牌）接入，互不影响
  const pc = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${LEGACY}`);
  await new Promise((r) => (pc.onopen = r));
  pc.send(JSON.stringify({ t: 'hello', machine: { id: 'pkg-pc', name: '安装包版' }, projects: [], running: [], managed: 'app', version: { commit: 'a'.repeat(40), dirty: false, pkg: '1.0.0', latest: '9.9.9', behind: 1, ahead: 0, originMain: 'b'.repeat(40) } }));
  const both = await waitFor(async () => { const ms = (await state()).machines ?? []; const a = ms.find((x) => x.id === 'old-git'); const b = ms.find((x) => x.id === 'pkg-pc'); return a?.online && b?.online ? { a, b } : null; }, '两台都在线');
  check(both.b.version?.pkg === '1.0.0' && !both.a.version?.pkg, '安装包版和旧版 git 电脑同时在线，各自识别对');
  pc.close();
  await sleep(500);
  check((await state()).machines.find((x) => x.id === 'old-git')?.online, '安装包版断开后旧版电脑照常在线');
} catch (err) {
  check(false, err.message);
  console.log('--- agent log ---\n' + alog.slice(-3000));
  console.log('--- relay log ---\n' + rlog.slice(-2000));
}

console.log(`通过 ${ok}，失败 ${bad}`);
killAll();
await sleep(1000);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch (e) { console.log('临时目录没删干净：', tmp, e.message); }
process.exit(bad ? 1 : 0);
