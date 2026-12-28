import { testRoot, launchDesktop } from './isolated.mjs';
// 端到端（Windows）：真的 Awen 桌面 App（Electron 开发版）接管“单独跑着的源码版接活程序”。
// 全在临时目录：假的 agent 源码目录（真 start.ps1 + 假接活程序）、假“启动”文件夹（里面放旧的 Remote Claude Agent.lnk）、
// App 数据目录（ERRAND_USER_DATA）、测试专用互斥锁名（ERRAND_LOOP_MUTEX）；ERRAND_GIT_AGENT_DIR 让 App 只认这个假目录，
// 不会发现、更不会接管这台电脑上真的接活程序。不连服务器（网页加载失败显示离线页，不影响接活）。
// 1. 先像以前一样单独跑 start.ps1 循环（拿着锁，里面的接活程序看到 handover-request 就收尾退出）；
// 2. 打开 App → 自动接管：循环被结束、原来的接活程序自己收尾退出、启动文件夹快捷方式挪到备份、开机自启打开、mode = git，
//    App 用系统 node 起接活程序（ERRAND_APP_HOST=1，有本地通道），并拿着锁（单独再跑 start.ps1 起不来）；
// 3. App 退出（ERRAND_QUIT_AFTER）→ 请接活程序收尾（收到 quit）→ 进程没了、锁放开。
// 用法（在仓库根目录，desktop-app 装好依赖）：node desktop-app/test/e2e-git-host.mjs
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { holdMutex } = require('../src/gitagent.js');

if (process.platform !== 'win32') { console.log('跳过：只在 Windows 上跑'); process.exit(0); }
const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(DESK, '..');
const T = testRoot();
const AGENT = path.join(T, 'repo', 'agent');
const STARTUP = path.join(T, 'Startup');
const USER_DATA = path.join(T, 'userdata');
const MUTEX = `Local\\ErrandE2EGitHost-${process.pid}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? '✓' : '✗'} ${what}`); if (!cond) fails++; };
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(250); }
  console.log(`  （等不到：${what}）`);
  return false;
}

// 假 agent 源码目录
for (const d of [path.join(AGENT, 'src'), path.join(AGENT, 'node_modules', 'tsx', 'dist'), STARTUP, USER_DATA]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(AGENT, 'package.json'), JSON.stringify({ name: 'errand-agent', type: 'module' }));
fs.copyFileSync(path.join(ROOT, 'agent', 'start.ps1'), path.join(AGENT, 'start.ps1'));
fs.copyFileSync(path.join(ROOT, 'agent', 'start-hidden.vbs'), path.join(AGENT, 'start-hidden.vbs'));
fs.writeFileSync(path.join(AGENT, 'node_modules', 'tsx', 'dist', 'loader.mjs'), '// 假 tsx loader\n');
// start.ps1 跑的（单独运行的旧方式）：看到 handover-request 就像真接活程序那样写 handed-over、收尾退出
fs.writeFileSync(path.join(AGENT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), `import fs from 'node:fs';
fs.writeFileSync('standalone.pid', String(process.pid));
setInterval(() => { if (fs.existsSync('.local/handover-request')) { fs.rmSync('.local/handover-request'); fs.writeFileSync('.local/handed-over', 'x'); fs.writeFileSync('handover-done', 'x'); process.exit(0); } }, 200);
`);
// App 跑的（node --import <tsx loader> src/index.ts）：报状态、收到 quit 收尾退出
fs.writeFileSync(path.join(AGENT, 'src', 'index.ts'), `import fs from 'node:fs';
fs.writeFileSync('hosted.json', JSON.stringify({ pid: process.pid, ppid: process.ppid, appHost: process.env.ERRAND_APP_HOST, managed: process.env.ERRAND_MANAGED }));
process.send({ t: 'status', online: true, running: 1, machineId: 'e2e', machineName: 'E2E 电脑', relayUrl: 'x', projects: [], claude: {} });
process.on('message', (m) => { if (m && m.t === 'quit') { fs.writeFileSync('quit-received', String(m.why)); process.send({ t: 'reply', id: m.id, ok: true }); setTimeout(() => process.exit(0), 100); } });
setInterval(() => {}, 1000);
`);
// 旧的隐藏自启：启动文件夹里的快捷方式
const LNK = path.join(STARTUP, 'Remote Claude Agent.lnk');
execFileSync('powershell.exe', ['-NoProfile', '-Command', `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${LNK}'); $s.TargetPath="$env:WINDIR\\System32\\wscript.exe"; $s.Arguments='"${path.join(AGENT, 'start-hidden.vbs')}"'; $s.Save()`], { windowsHide: true });

const baseEnv = { ...process.env, ERRAND_LOOP_MUTEX: MUTEX };
console.log(`临时目录 ${T}`);
// 1. 单独跑的 start.ps1 循环
const loop = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(AGENT, 'start.ps1')], { cwd: AGENT, env: { ...baseEnv, ERRAND_LOOP_SLEEP_S: '1' }, stdio: 'ignore', windowsHide: true });
await until(() => fs.existsSync(path.join(AGENT, 'standalone.pid')), 30_000, 'start.ps1 循环起来');
const standalonePid = Number(fs.readFileSync(path.join(AGENT, 'standalone.pid'), 'utf8'));
ok(alive(standalonePid) && !(await holdMutex(MUTEX)).held, '单独跑的 start.ps1 循环在跑、拿着锁');

// 2. 打开 App
const exe = path.join(DESK, 'node_modules', 'electron', 'dist', fs.readFileSync(path.join(DESK, 'node_modules', 'electron', 'path.txt'), 'utf8').trim());
const appEnv = {
  ...baseEnv,
  ERRAND_USER_DATA: USER_DATA, ERRAND_FAKE_LOGIN_ITEM: '1', ERRAND_GIT_HOST_TEST: '1', ERRAND_GIT_AGENT_DIR: AGENT,
  ERRAND_STARTUP_DIR: STARTUP, ERRAND_SKIP_TASKS: '1', ERRAND_URL: 'http://127.0.0.1:9/', ERRAND_NO_APP_UPDATE: '1',
  ERRAND_DEBUG: '1', ERRAND_QUIT_AFTER: '45000',
};
const app = launchDesktop(T, exe, [DESK], { env: appEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
app.stderr.on('data', (d) => (appLog += d));
const appExit = new Promise((r) => app.on('exit', r));

const hostedFile = path.join(AGENT, 'hosted.json');
await until(() => fs.existsSync(hostedFile), 60_000, 'App 起接活程序');
ok(fs.existsSync(path.join(AGENT, 'handover-done')), '原来的接活程序是自己收尾退出的（收到 handover-request）');
ok(!alive(standalonePid), '原来的接活程序已经退出');
ok(await until(() => !alive(loop.pid), 10_000, '循环退出'), 'start.ps1 循环被结束');
const hosted = fs.existsSync(hostedFile) ? JSON.parse(fs.readFileSync(hostedFile, 'utf8')) : {};
ok(hosted.appHost === '1' && hosted.managed === 'windows', `App 起的接活程序带本地通道（ERRAND_APP_HOST=${hosted.appHost}, ERRAND_MANAGED=${hosted.managed}）`);
ok(hosted.pid && alive(hosted.pid), 'App 起的接活程序在跑');
ok(!(await holdMutex(MUTEX)).held, 'App 拿着 start.ps1 的锁：单独再跑 start.ps1 起不来');
await until(() => !fs.existsSync(LNK), 15_000, '快捷方式挪走');
ok(!fs.existsSync(LNK), '启动文件夹里的旧快捷方式被停用');
const backup = path.join(USER_DATA, 'autostart-backup');
ok(fs.existsSync(backup) && fs.readdirSync(backup).some((f) => /Remote Claude Agent\.lnk$/.test(f)), '快捷方式挪到了备份目录');
const local = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'local.json'), 'utf8'));
ok(local.mode === 'git' && path.resolve(local.gitAgent?.dir || '') === path.resolve(AGENT), `模式切成 git（${local.mode}）`);
ok(local.fakeLoginItem === true, '开机自启由 App 负责、默认打开');
const exitsLog = () => { try { return fs.readFileSync(path.join(AGENT, '.local', 'agent-exits.log'), 'utf8'); } catch { return ''; } };
ok(!fs.existsSync(path.join(AGENT, '.local', 'handed-over')) && !fs.existsSync(path.join(AGENT, '.local', 'handover-request')), '交接用的标记文件清掉了');

// 3. App 退出
const code = await Promise.race([appExit, sleep(90_000).then(() => 'timeout')]);
ok(code !== 'timeout', `App 退出了（${code}）`);
ok(fs.existsSync(path.join(AGENT, 'quit-received')), 'App 退出前请接活程序自己收尾（收到 quit）');
ok(await until(() => !alive(hosted.pid), 10_000, '接活程序退出'), '接活程序跟着退出，没有孤儿');
const h = await holdMutex(MUTEX);
ok(h.held, 'App 退出后锁放开了');
ok(/exit pid=\d+ code=0 .*app/.test(exitsLog()), 'agent-exits.log 记了 App 起的接活程序正常退出');
if (h.held) h.release();

if (fails) {
  console.log('\n--- App 日志（最后 3000 字）---\n' + appLog.slice(-3000));
  console.log('--- agent-exits.log ---\n' + exitsLog());
}
for (const p of [loop.pid, app.pid, hosted.pid]) { if (p && alive(p)) { try { process.kill(p); } catch {} } }
console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
process.exit(fails ? 1 : 0);
