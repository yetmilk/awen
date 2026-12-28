import { testRoot, launchDesktop } from './isolated.mjs';
// 端到端（打包好的 App，真装真换）：服务器一发布新外壳，推到电脑上马上换，不等 App 自己 6 小时一次的检查；网页看得到外壳版本。
// 1.（Windows，给了老版目录时）装一份不会自己更新的老外壳 → 接活程序先自己更新到新版 → 由它代下、代装、打开新外壳，配对和设置都在
// 2. 新外壳在跑，服务器换上更新的外壳 → 马上推过来，自己换好、重新连上
// 1b.（Mac，给了老版目录时）老外壳不认识推送、手上一直有活 → 接活程序交接出去、替它换包，正在跑的执行不断
// 3.（Mac）手上一直有活：到点交接着换外壳，正在跑的执行不断（还是同一个进程）
// 全部在临时目录、随机端口。Windows 会写当前用户的卸载信息，只在一次性的机器（CI=true）上跑。
// 用法：node desktop-app/test/e2e-shell-push.mjs <v1 发布目录> <v2 发布目录> [老版发布目录]（release.mjs 的输出，v1 / v2 要带 --agent --app）
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WIN = process.platform === 'win32';
if (WIN && process.env.CI !== 'true') { console.error('Windows 上只在一次性机器（CI=true）跑'); process.exit(2); }
const [R1, R2, OLD] = process.argv.slice(2).map((p) => path.resolve(p));
if (!R1 || !R2) { console.error('用法：e2e-shell-push.mjs <v1> <v2> [老版]'); process.exit(2); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const latestOf = (d, k = 'app') => JSON.parse(fs.readFileSync(path.join(d, k, 'latest.json'), 'utf8'));
const KEY = `${process.platform}-${process.arch}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
const ok = (s) => console.log(`✔ [${Math.round((Date.now() - T0) / 1000)}s] ${s}`);
const assert = (c, s) => { if (!c) throw new Error(s); };
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const B = `http://127.0.0.1:${port}`;

const tmp = testRoot();
const rel = path.join(tmp, 'desktop'), inst = path.join(tmp, 'Applications'), userData = path.join(tmp, 'userdata'), temp = path.join(tmp, 't');
for (const d of [path.join(rel, 'app'), path.join(rel, 'agent'), inst, temp]) fs.mkdirSync(d, { recursive: true });
const EXE = WIN ? path.join(inst, 'Errand.exe') : path.join(inst, 'Errand.app', 'Contents', 'MacOS', 'Errand');
const publish = (dir, kind) => {
  const l = latestOf(dir, kind);
  for (const f of Object.values(l.files)) if (fs.existsSync(path.join(dir, kind, f.file))) fs.copyFileSync(path.join(dir, kind, f.file), path.join(rel, kind, f.file));
  fs.writeFileSync(path.join(rel, kind, 'latest.json'), JSON.stringify(l)); // 最后换，和部署一样
};
const run = (cmd, args, o) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], ...o }).trim(); } catch { return ''; } };
const installed = () => (WIN ? run('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${EXE}').VersionInfo.ProductVersion`]).replace(/\.0$/, '') : run('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', path.join(inst, 'Errand.app', 'Contents', 'Info.plist')]));
const install = (dir) => {
  const f = path.join(dir, 'app', latestOf(dir).files[KEY].file);
  if (WIN) execFileSync(f, [`/S /D=${inst}`], { windowsVerbatimArguments: true, timeout: 300_000 });
  else execFileSync('ditto', ['-x', '-k', f, inst]);
};

let rlog = '';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay-data'), DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', AUTO_UPDATE_TICK_MS: '2000', SHELL_TICK_MS: '2000' },
});
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (rlog += d));
const until = async (fn, what, ms = 60_000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(500); } throw new Error(`等不到：${what}\n最后看到的电脑：${JSON.stringify(mine())}`); };

const machines = new Map(), sessions = new Map(), seen = new Set();
let client, rq = 0;
const waits = new Map();
const mine = () => { const m = [...machines.values()][0]; return m && { id: m.id, online: m.online, app: m.appVersion, latest: m.appLatest, note: m.appNote, agent: m.version?.pkg }; };
const request = async (m) => { const reqId = `r${++rq}`; const p = new Promise((r) => waits.set(reqId, r)); client.send(JSON.stringify({ ...m, reqId })); const r = await Promise.race([p, sleep(20_000).then(() => ({ ok: false, error: '超时' }))]); assert(r.ok, `${m.t}: ${r.error}`); return r.data; };
const pgrep = (pat) => run('pgrep', ['-f', pat]).split('\n').filter(Boolean).map(Number);
let failed = false;
try {
  await until(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay');
  const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();
  const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).token;
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${admin}`);
  client.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return waits.get(m.reqId)?.(m);
    if (m.t === 'state') for (const x of m.machines ?? []) machines.set(x.id, x);
    if (m.t === 'machine') machines.set(m.machine.id, m.machine);
    if (m.t === 'session') sessions.set(m.session.id, m.session);
    const n = mine();
    if (n?.note && !seen.has(n.note)) { seen.add(n.note); console.log(`   网页看到：${n.app} → ${n.latest}，${n.note}`); }
  };
  await new Promise((r, j) => { client.onopen = r; client.onerror = j; });

  const legacy = WIN && OLD, macOld = !WIN && OLD;
  const [V1, V2] = [latestOf(R1).version, latestOf(R2).version];
  publish(R1, 'agent');
  if (!macOld) publish(R1, 'app');
  install(legacy || macOld ? OLD : R1);
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'local.json'), JSON.stringify({ dataDirChosen: true })); // Windows 有几个盘时会先问数据目录放哪，这里没人点
  const V0 = installed();
  ok(`装好 ${V0}`);
  const { code } = await post('/api/pair/invite', {}, admin);
  // 自己的定时检查保持正式的间隔（6 小时），能换上就是推送的功劳；第一次检查也推后，免得沾它的光
  const env = { ...process.env, ERRAND_URL: `${B}/`, TMPDIR: temp + '/', ...(WIN ? { TEMP: temp, TMP: temp } : {}), ERRAND_APP_UPDATE_DELAY_MS: String(3600_000), ERRAND_APP_UPDATE_BUSY_MS: '15000', ERRAND_APP_UPDATE_RETRY_MS: '3000' };
  // NODE_ENV=test 时会话服务的 socket 放在 App 包里（路径过长，换外壳时还会跟着搬走），和正式环境不一样；隔离靠独立的 userData / HOME，这里用正式的值
  const open = (args) => (WIN ? launchDesktop(tmp, EXE, args, { env, stdio: 'ignore', detached: true }) : launchDesktop(tmp, '/usr/bin/env', ['NODE_ENV=production', EXE, ...args], { env, stdio: 'ignore', detached: true })).unref();
  open([`--pair-code=${code}`]);
  const m = await until(() => { const x = mine(); return x?.online && x; }, '配对上线', 180_000);
  const id = m.id;
  ok(`配对上线：外壳 ${m.app ?? '（没报）'}，接活程序 ${m.agent}`);
  const config = () => JSON.parse(fs.readFileSync(path.join(userData, 'agent-home', 'config.json'), 'utf8'));
  const token = config().agentToken;

  if (legacy) {
    await until(() => mine().online && mine().app === V0 && mine().agent === V1, '老外壳的接活程序自己更新到新版，报出外壳版本', 300_000);
    ok(`接活程序更新到 ${V1}，看得到外壳还是 ${V0}`);
    await until(() => mine().online && mine().app === V1, `代老外壳换成 ${V1}`, 600_000);
    assert(installed() === V1, `磁盘上是 ${installed()}`);
    assert(config().agentToken === token && mine().id === id, '配对变了');
    ok(`老外壳 ${V0} 没有自更新能力，由接活程序代装成 ${V1}，配对还在`);
  }

  // 还没人看窗口时才自动装：测试机没人动键盘鼠标，Windows 上直接满足；Mac 开发机上有人在用，重开成 --hidden
  if (!WIN) {
    const claude = path.join(tmp, 'claude'), beat = path.join(tmp, 'beat.log');
    fs.writeFileSync(claude, `#!${process.execPath}
const fs=require('fs');if(process.argv.includes('--version')){console.log('2.9.0 (Claude Code)');process.exit(0)}
if(process.argv[2]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'demo@example.com'}));process.exit(0)}
require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}
if(m.type==='user')setInterval(()=>fs.appendFileSync(${JSON.stringify(beat)},process.pid+' '+Date.now()+'\\n'),500);
if(m.type==='control_request')process.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[],models:[],account:{},output_style:'default',available_output_styles:[]}}})+'\\n')});
`, { mode: 0o755 });
    const proj = path.join(tmp, 'demo');
    fs.mkdirSync(proj);
    if (macOld) await until(() => mine().online && mine().agent === V1, '接活程序更新到新版', 300_000);
    // 关掉重开：先好好退，退不净的（被打断的子进程）直接结束
    for (const sig of ['SIGTERM', 'SIGKILL']) { for (const p of pgrep(`${inst}/`)) try { process.kill(p, sig); } catch {} await until(() => !pgrep(`${inst}/`).length, 'App 退出', 15_000).catch((e) => { if (sig === 'SIGKILL') throw e; }); }
    fs.writeFileSync(path.join(userData, 'agent-home', 'config.json'), JSON.stringify({ ...config(), claudePath: claude, projects: [{ id: 'demo', name: '订单系统', path: proj }] }));
    await until(() => !mine().online, '离线');
    open(['--hidden']);
    await until(() => mine().online && mine().app === V0, '重开上线');
    await sleep(3000);
    await request({ t: 'task_create', projectId: `${id}/demo`, title: '一直干着', text: '一直干着' });
    const beats = () => (fs.existsSync(beat) ? fs.readFileSync(beat, 'utf8').trim().split('\n') : []);
    await until(() => beats().length > 2, '执行跑起来');
    const pid = Number(beats()[0].split(' ')[0]);
    ok(`有一个执行在跑（pid ${pid}）`);
    if (macOld) {
      const at = Date.now();
      publish(R1, 'app');
      await until(() => mine().online && mine().app === V1, `替老外壳换成 ${V1}`, 240_000);
      await sleep(3000);
      const [p, t] = beats().at(-1).split(' ').map(Number);
      assert(p === pid && Date.now() - t < 2000, `执行断了：${beats().at(-1)}，现在 ${Date.now()}`);
      assert(installed() === V1 && config().agentToken === token && mine().id === id, `磁盘上是 ${installed()} / 配对变了`);
      ok(`老外壳 ${V0} 发布后 ${Math.round((Date.now() - at) / 1000 - 3)} 秒由接活程序换成 ${V1}，在跑的执行（pid ${pid}）没断`);
    }
    publish(R2, 'agent'); publish(R2, 'app');
    const at = Date.now();
    await until(() => mine().online && mine().app === V2, `推送后换成 ${V2}`, 240_000);
    ok(`发布后 ${Math.round((Date.now() - at) / 1000)} 秒换成 ${V2}（手上一直有活，等够 15 秒交接着换）`);
    await sleep(3000);
    const [p, t] = beats().at(-1).split(' ').map(Number);
    assert(p === pid && Date.now() - t < 2000 && new Set(beats().map((x) => x.split(' ')[0])).size === 1, `执行断了：${beats().at(-1)}，现在 ${Date.now()}`);
    const gap = Math.max(...beats().slice(1).map((x, i) => Number(x.split(' ')[1]) - Number(beats()[i].split(' ')[1])));
    const s = [...sessions.values()].at(-1);
    assert(s?.state === 'running', `会话状态 ${s?.state}`);
    ok(`换外壳前后是同一个执行进程，最长停顿 ${gap}ms，服务器上还是“在跑”`);
  } else {
    publish(R2, 'agent'); publish(R2, 'app');
    const at = Date.now();
    await until(() => mine().online && mine().app === V2, `推送后换成 ${V2}`, 600_000);
    ok(`发布后 ${Math.round((Date.now() - at) / 1000)} 秒换成 ${V2}`);
  }
  assert(installed() === V2, `磁盘上是 ${installed()}`);
  assert(config().agentToken === token && mine().id === id, '配对变了');
  await sleep(15_000);
  assert(mine().online && !mine().note, `换完还显示：${mine().note}`);
  ok('换完稳定在线，配对还在，网页不再提示要更新');
} catch (err) {
  failed = true;
  console.log('✘', err.stack);
  console.log('--- relay\n' + rlog.slice(-3000));
  for (const f of ['updates/update.log', 'updates/win-result.json', 'agent-home/logs/agent.log', 'agent-home/logs/supervisor.log']) try { console.log(`--- ${f}\n` + fs.readFileSync(path.join(userData, f), 'utf8').slice(-4000)); } catch {}
}
relay.kill('SIGKILL');
client?.close();
if (WIN) run('taskkill', ['/F', '/IM', 'Errand.exe', '/T']);
else for (const pat of [`${tmp}/`, `${temp}/`]) for (const p of pgrep(pat)) if (p !== process.pid) try { process.kill(p, 'SIGKILL'); } catch {}
await sleep(1500);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch {}
console.log(failed ? '\n没通过' : '\n全部通过');
process.exit(failed ? 1 : 0);
