import { testRoot, launchDesktop } from './isolated.mjs';
// 端到端（macOS，打包好的 App）：一行命令安装 → 安装码自动配对 → App 外壳自更新 → 新版本打不开时自动换回旧版。
// 全部在临时目录：安装位置（ERRAND_APP_DIR）、App 数据目录（ERRAND_USER_DATA）、HOME、relay 数据和发布目录、随机端口；
// 不碰 ~/Applications、/Applications、真实的 Awen 设置目录和开机启动项（ERRAND_FAKE_LOGIN_ITEM=1）。
// 1. 手机生成安装码 → 下载 /i/<码>.sh 用 bash 跑（ERRAND_NO_OPEN=1 只装不打开）→ 校验、装好；装好的 App 没有隔离标记、签名完整
// 2. 未签名的系统拦截：给一份拷贝加上“从网上下载”的隔离标记，spctl 判定会被拦（浏览器下载的用户会看到“无法验证开发者”，网页上写了怎么放行）；
//    一行命令装的（没有隔离标记）直接能运行
// 3. 用 --pair-code 打开（和脚本里 open 的参数一样）→ 兑换安装码 → 接活程序连上 relay（安装包版、专属令牌）
// 4. 服务器发布外壳 1.0.1 → App 下载、校验、等空闲 → 退出、换掉 .app、重开 → 新版本起来（ok 文件），旧版本删掉，接活程序重新连上
// 5. 服务器发布 1.0.2（一启动就退出）→ 换上后起不来 → 更新脚本换回 1.0.1 并重开，记下坏版本，之后不再装 1.0.2
// 用法：node desktop-app/test/e2e-install-update.mjs <1.0.0 发布目录> <1.0.1 发布目录>
//   发布目录是 desktop-app/scripts/release.mjs 的输出（里面有 app/latest.json 和 zip），例如：
//   node desktop-app/scripts/release.mjs /tmp/r/v100 --version 1.0.0 --agent --app; node desktop-app/scripts/release.mjs /tmp/r/v101 --version 1.0.1 --app
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') { console.log('只在 macOS 上跑'); process.exit(0); }
const [R100, R101] = process.argv.slice(2).map((p) => path.resolve(p));
if (!R100 || !R101) { console.error('用法：e2e-install-update.mjs <1.0.0 发布目录> <1.0.1 发布目录>'); process.exit(2); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESK = path.join(ROOT, 'desktop-app');
// 版本号从发布目录里读：可以拿真实的旧版外壳（在旧提交上打的包）升到现在的版本
const verOf = (d) => JSON.parse(fs.readFileSync(path.join(d, 'app', 'latest.json'), 'utf8')).version;
const [V0, V1] = [verOf(R100), verOf(R101)];
const V2 = V1.replace(/\d+$/, (n) => Number(n) + 1);
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const waitFor = async (fn, what, ms = 30_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(500); } throw new Error('等不到：' + what); };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sh = (cmd, args, opts) => { try { return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }) }; } catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || '') }; } };

const tmp = testRoot();
const APPS = path.join(tmp, 'Applications');
const APP = path.join(APPS, 'Errand.app');
const USER_DATA = path.join(tmp, 'userdata');
const HOME = path.join(tmp, 'home');
const rel = path.join(tmp, 'desktop');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(path.join(tmp, 't'));
fs.mkdirSync(path.join(rel, 'app'), { recursive: true });
fs.mkdirSync(path.join(rel, 'agent'), { recursive: true });
const publishApp = (dir) => {
  const latest = JSON.parse(fs.readFileSync(path.join(dir, 'app', 'latest.json'), 'utf8'));
  for (const f of Object.values(latest.files)) if (f.file.endsWith('.zip')) fs.copyFileSync(path.join(dir, 'app', f.file), path.join(rel, 'app', f.file));
  fs.writeFileSync(path.join(rel, 'app', 'latest.json'), JSON.stringify(latest));
};

// 真实环境快照：测试前后不能变
const REAL = path.join(os.homedir(), 'Library', 'Application Support', 'Errand');
const realSnap = () => ['local.json', 'agent-home', 'updates', 'config.json'].map((f) => `${f}:${fs.existsSync(path.join(REAL, f)) ? fs.statSync(path.join(REAL, f)).mtimeMs : '-'}`).join(',');
const realBefore = realSnap();
const appsBefore = ['/Applications/Errand.app', path.join(os.homedir(), 'Applications', 'Errand.app')].map((p) => fs.existsSync(p)).join(',');

// ---------- relay ----------
const port = await freePort();
const B = `http://127.0.0.1:${port}`;
const relay = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay-data'), DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', AUTO_UPDATE_TICK_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'], detached: true,
});
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
await waitFor(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动');
const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).token;
async function machines() {
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${admin}`);
  const msgs = [];
  c.onmessage = (e) => msgs.push(JSON.parse(e.data));
  // 建连失败、被关闭也要能退出等待，由外层 waitFor 限时重试。
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    c.onopen = c.onerror = c.onclose = () => { clearTimeout(timer); resolve(); };
  });
  for (let i = 0; i < 40 && !msgs.some((m) => m.t === 'state'); i++) await sleep(50);
  c.close();
  return msgs.find((m) => m.t === 'state')?.machines ?? [];
}

const procs = [];
const appPids = () => sh('pgrep', ['-f', `${APPS}/`]).out.split('\n').filter(Boolean);
const scriptPids = () => sh('pgrep', ['-f', `${tmp}/t/`]).out.split('\n').filter(Boolean);
const killApps = (all = false) => { for (const p of [...(all ? scriptPids() : []), ...appPids()]) try { process.kill(Number(p), 'SIGKILL'); } catch {} };
const appEnv = {
  ERRAND_USER_DATA: USER_DATA, ERRAND_FAKE_LOGIN_ITEM: '1', HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ERRAND_URL: `${B}/`, LANG: 'zh_CN.UTF-8', TMPDIR: path.join(tmp, 't') + '/', // 更新脚本也写在这里，清理时一起杀掉
  ERRAND_VERSION_FETCH_MS: '3000', ERRAND_APP_UPDATE_DELAY_MS: '2000', ERRAND_APP_UPDATE_EVERY_MS: '5000', ERRAND_APP_UPDATE_RETRY_MS: '2000', ERRAND_APP_OK_DELAY_MS: '3000', ERRAND_APP_OK_WAIT_S: '25',
};
const launch = (...args) => { const p = launchDesktop(tmp, path.join(APP, 'Contents', 'MacOS', 'Errand'), args, { env: appEnv, stdio: 'ignore', detached: true }); p.unref(); procs.push(p); return p; };
const infoVersion = () => sh('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', path.join(APP, 'Contents', 'Info.plist')]).out.trim();
const asarHash = () => sha(path.join(APP, 'Contents', 'Resources', 'app.asar'));

try {
  // ---------- 1. 一行命令安装 ----------
  publishApp(R100);
  const inv = await post('/api/pair/invite', {}, admin);
  check(/^[A-Z2-9]{10}$/.test(inv.code) && inv.mac === `curl -fsSL ${B}/i/${inv.code}.sh | bash`, '手机生成安装码和 Mac 命令', inv.mac);
  const script = await (await fetch(`${B}/i/${inv.code}.sh`)).text();
  if (!script.includes('ERRAND_NO_OPEN') || !script.includes('ERRAND_APP_DIR') || !script.includes(B)) throw Error('安装脚本缺少隔离参数 ' + script.length);
  const r = sh('/bin/bash', ['-c', script], { env: { ...process.env, LC_ALL: 'C', ERRAND_APP_DIR: APPS, ERRAND_NO_OPEN: '1', HOME } });
  check(r.ok && /已安装到/.test(r.out), '一行命令：下载、校验、装好', r.out.slice(-300));
  if (!r.ok || !fs.existsSync(APP)) throw Error('临时安装失败');
  check(infoVersion() === V0, `装的是服务器上的 ${V0}`);
  const q = sh('xattr', ['-p', 'com.apple.quarantine', APP]);
  check(!q.ok, '一行命令装的 App 没有“来自网络”的隔离标记（打开不会被拦）', q.out);
  check(sh('codesign', ['--verify', '--deep', APP]).ok, '签名完整（ad-hoc 签名，没被破坏）');

  // ---------- 2. 未签名的系统拦截 ----------
  const copy = path.join(tmp, 'quarantined', 'Errand.app');
  fs.mkdirSync(path.dirname(copy));
  sh('ditto', [APP, copy]);
  sh('xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, copy]);
  const sp = sh('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', copy]);
  check(!sp.ok && /rejected/.test(sp.out), '浏览器下载的（带隔离标记）：系统判定拦截（rejected），要按网页上的说明在“隐私与安全性”里点“仍要打开”', sp.out.trim().replace(/\n/g, ' '));
  fs.rmSync(path.dirname(copy), { recursive: true, force: true });

  // ---------- 3. 打开并用安装码配对 ----------
  launch(`--pair-code=${inv.code}`);
  const m1 = await waitFor(async () => (await machines()).find((m) => m.online && m.managed === 'app'), '配对后接活程序上线', 60_000);
  check(m1.version?.pkg === V0, `安装码自动配对，接活程序（安装包版 ${V0}）连上 relay`, JSON.stringify(m1.version));
  const cfg = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'agent-home', 'config.json'), 'utf8'));
  check(cfg.agentToken.startsWith('et_'), '拿到的是专属令牌');
  // 开机自启的样子：关掉，带 --hidden 重开（没有窗口在前台，空闲时会自动装外壳更新）
  killApps();
  await sleep(1500);
  launch('--hidden');
  await waitFor(async () => (await machines()).find((m) => m.id === m1.id && m.online), '重开后在线', 60_000);
  check(true, '关掉重开（--hidden）：照常连上');

  // ---------- 4. 外壳自更新 1.0.0 → 1.0.1 ----------
  const okFile = (v) => path.join(USER_DATA, 'updates', `ok-${v}`);
  publishApp(R101);
  await waitFor(() => infoVersion() === V1, `换成 ${V1}`, 90_000);
  check(true, `服务器发布 ${V1}：App 自己下载、换掉 .app`);
  await waitFor(() => fs.existsSync(okFile(V1)) && !fs.existsSync(APP + '.old'), `${V1} 起来、旧版删掉`, 60_000);
  check(true, `${V1} 起来了（写了 ok 文件），旧版本删掉`);
  check(appPids().length > 0, `${V1} 在运行`);
  check(!sh('xattr', ['-p', 'com.apple.quarantine', APP]).ok, '换上的新版本也没有隔离标记');
  const m2 = await waitFor(async () => (await machines()).find((m) => m.id === m1.id && m.online), `${V1} 的接活程序重新连上`, 60_000);
  check(!!m2, '换版本后接活程序重新连上（配对和设置都保留）');
  const goodAsar = asarHash();

  // ---------- 5. 坏版本 1.0.2：起不来 → 换回 1.0.1 ----------
  const work = path.join(tmp, 'bad');
  fs.mkdirSync(path.join(work, 'src'), { recursive: true });
  sh('ditto', ['-x', '-k', path.join(R101, 'app', JSON.parse(fs.readFileSync(path.join(R101, 'app', 'latest.json'), 'utf8')).files['darwin-arm64'].file), work]);
  fs.writeFileSync(path.join(work, 'src', 'package.json'), JSON.stringify({ name: 'errand-desktop', productName: 'Errand', version: V2, main: 'main.js' }));
  fs.writeFileSync(path.join(work, 'src', 'main.js'), "require('electron').app.exit(3);\n");
  const asar = path.join(work, 'Errand.app', 'Contents', 'Resources', 'app.asar');
  execFileSync(process.execPath, [path.join(DESK, 'node_modules', '@electron', 'asar', 'bin', 'asar.js'), 'pack', path.join(work, 'src'), asar]);
  const zip = path.join(rel, 'app', `Awen-${V2}-arm64-mac.zip`);
  execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(work, 'Errand.app'), zip]);
  fs.writeFileSync(path.join(rel, 'app', 'latest.json'), JSON.stringify({ version: V2, files: { 'darwin-arm64': { file: path.basename(zip), sha256: sha(zip), size: fs.statSync(zip).size } } }));
  await waitFor(() => fs.existsSync(APP + '.old'), `开始换 ${V2}`, 60_000);
  check(true, `服务器发布 ${V2}：App 开始换版本（旧版本先留着）`);
  await waitFor(() => !fs.existsSync(APP + '.old') && asarHash() === goodAsar, `换回 ${V1}`, 90_000);
  check(true, `${V2} 起不来：自动换回 ${V1}`);
  const badJson = path.join(USER_DATA, 'updates', 'bad.json');
  await waitFor(() => fs.existsSync(badJson) && JSON.parse(fs.readFileSync(badJson, 'utf8')).includes(V2), '记下坏版本', 30_000);
  check(true, `记下 ${V2} 是坏版本`);
  check(!fs.existsSync(okFile(V2)), `${V2} 没写 ok 文件`);
  await waitFor(async () => (await machines()).find((m) => m.id === m1.id && m.online), '换回后重新连上', 60_000);
  check(appPids().length > 0, `换回的 ${V1} 在运行、接活程序重新连上`);
  await sleep(12_000);
  check(asarHash() === goodAsar && !fs.existsSync(APP + '.old'), `之后不再自动装 ${V2}`);
} catch (err) {
  check(false, err.message);
  console.log('--- relay log ---\n' + rlog.slice(-2000));
  try { console.log('--- agent log ---\n' + fs.readFileSync(path.join(USER_DATA, 'agent-home', 'logs', 'agent.log'), 'utf8').slice(-2000)); } catch {}
}

// ---------- 清理：只删这次建的东西 ----------
killApps(true);
try { process.kill(-relay.pid, 'SIGKILL'); } catch {} // 整个进程组（npx 里面的 node 也杀掉）
await sleep(1500);
check(realSnap() === realBefore, '没碰真实的 Awen 设置目录', `${realBefore} → ${realSnap()}`);
check(['/Applications/Errand.app', path.join(os.homedir(), 'Applications', 'Errand.app')].map((p) => fs.existsSync(p)).join(',') === appsBefore, '没往 /Applications、~/Applications 装东西');
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
