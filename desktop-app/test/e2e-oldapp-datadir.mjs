// 端到端（不用 Electron）：旧版桌面 App（不认识 datadir_switched、不回应）下迁移数据目录也能成功，重启后还在新位置。
// 用 App 的守护 AgentHost 当“App”，起真接活程序（安装包模式：ERRAND_PACKAGED=1、ERRAND_HOME=agent-home，和 Windows 安装包一样；
// agent.mjs 是个用 tsx 加载 agent/src/index.ts 的小壳），守护的 onMessage 吃掉 datadir_switched（= 0e72fba 之前的 App）。
//   1. zifufu 的情况：数据目录是默认的 agent-home（App 没传 ERRAND_DATA_DIR），带一个真 git worktree 迁到新目录 → 成功、结果里提醒 App 旧；
//      agent-home 只剩 App 自己的文件 + 重定向标记；
//   2. 守护重启接活程序（= App 重启 / 电脑重启，环境变量和以前一样）→ 数据目录还是新目录、worktree 还认得；agent-home 里没长出 wt；
//   3. 换成新版 App（回应 datadir_switched）再启动：接活程序把新目录告诉 App，App 记下、标记删掉；之后按 App 传的 ERRAND_DATA_DIR 照样在新目录；
//   4. 旧版 App 下再搬回 agent-home：标记删掉，重启后回到 agent-home。
// 用法（仓库根目录，agent 装好依赖）：node desktop-app/test/e2e-oldapp-datadir.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AgentHost } = require('../src/agenthost.js');
const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(DESK, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : (x ?? '')); };

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-oldapp-')));
const userHome = path.join(tmp, 'user'); const proj = path.join(tmp, 'proj');
const appHome = path.join(tmp, 'Application Support', 'Errand', 'agent-home'); const target = path.join(tmp, 'E', 'Awen');
const bundled = path.join(tmp, 'bundled');
for (const d of [userHome, proj, appHome, bundled]) fs.mkdirSync(d, { recursive: true });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
git(proj, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(proj, 'a.txt'), 'x\n'); git(proj, 'add', '.'); git(proj, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');
// agent-home 里已有的东西：配对配置（App 的）、一个工人的 worktree、secrets
fs.writeFileSync(path.join(appHome, 'config.json'), JSON.stringify({ relayUrl: 'ws://127.0.0.1:9/ws', agentToken: 'x', machineId: 'oldapp', machineName: 'oldapp', claudeAccounts: [], projects: [{ id: 'proj', name: 'Proj', path: proj }] }));
const wt = path.join(appHome, 'wt', 'proj', 's1');
git(proj, 'worktree', 'add', '-q', '-b', 'errand/s1', wt);
fs.mkdirSync(path.join(appHome, 'secrets'), { recursive: true }); fs.writeFileSync(path.join(appHome, 'secrets', 'k'), 'secret');
// App 自带的接活程序：tsx 加载源码
const tsxEsm = require.resolve('tsx/esm/api', { paths: [path.join(ROOT, 'agent')] });
const tsxCjs = require.resolve('tsx/cjs/api', { paths: [path.join(ROOT, 'agent')] });
fs.writeFileSync(path.join(bundled, 'agent.mjs'), [
  `import { createRequire } from 'node:module';`,
  `createRequire(import.meta.url)(${JSON.stringify(tsxCjs)}).register();`, // shared/ 是 CommonJS
  `const { register } = await import(${JSON.stringify(pathToFileURL(tsxEsm).href)}); register();`,
  `await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'agent/src/index.ts')).href)});`,
].join('\n'));
fs.writeFileSync(path.join(bundled, 'build.json'), JSON.stringify({ version: '2026.1214.4', commit: 'x' }));

const baseEnv = { HOME: userHome, USERPROFILE: userHome, AGY_BIN: path.join(userHome, 'no-agy'), CLAUDE_CONFIG_DIR: '', ERRAND_DATA_DIR: undefined, ERRAND_PKG_HOME: undefined, ERRAND_PREV_DATA_DIRS: undefined, ERRAND_APP_ASK_MS: '1500', ERRAND_ADOPT_DELAY_MS: '300', ERRAND_DATADIR_WAIT_MIN: '0.05' };
/** old=true：旧版 App（吃掉 datadir_switched，不回应）；否则新版 App（记下目录、回 app_reply） */
function makeHost(old, env = {}) {
  const switched = [];
  const h = new AgentHost({
    home: appHome, bundledDir: bundled, execPath: process.execPath, env: { ...baseEnv, ...env },
    onDataDirSwitched: (dir) => { switched.push(dir); return { ERRAND_DATA_DIR: dir, ERRAND_PREV_DATA_DIRS: null }; },
    timing: { crashWindow: 60_000, healthy: 60_000, connectTimeout: 600_000, restartDelay: 200, quit: 3000 },
  });
  if (old) { const on = h.onMessage.bind(h); h.onMessage = (m) => { if (m && m.t === 'datadir_switched') return; on(m); }; }
  h.switched = switched;
  return h;
}
const logTail = () => { try { return fs.readFileSync(path.join(appHome, 'logs', 'agent.log'), 'utf8').slice(-2500); } catch { return ''; } };
async function status(h) {
  for (let i = 0; i < 120; i++) { try { return await h.request({ t: 'datadir_status', sizes: false }, 5000); } catch { await sleep(500); } }
  throw new Error('接活程序一直没回 datadir_status\n' + logTail());
}
async function restart(h) {
  const pid = h.child && h.child.pid;
  h.restart();
  for (let i = 0; i < 100 && (!h.child || h.child.pid === pid); i++) await sleep(100);
}
const redirectFile = path.join(appHome, 'datadir-redirect.json');
const KEEP = new Set(['config.json', 'agent', 'logs', 'guard.json', 'local.json', 'datadir-redirect.json']);

let h;
try {
  // ---- 1. 旧版 App 下迁移 ----
  h = makeHost(true);
  h.start();
  const st0 = await status(h);
  check(st0.dataDir === appHome && st0.canMigrate, '起点：数据目录是 agent-home、可以迁移', JSON.stringify(st0).slice(0, 300));
  const res = await h.request({ t: 'datadir_migrate', target, scope: 'all' }, 180_000);
  check(res && res.ok && res.dataDir === target, '旧版 App 不回应 datadir_switched：迁移照样成功（不再在“切换配置”回滚）', JSON.stringify(res));
  check(res && (res.warnings || []).some((w) => /桌面 App.*旧版/.test(w)), '结果里提醒桌面 App 是旧版、建议下载新安装包', JSON.stringify(res && res.warnings));
  const rd = JSON.parse(fs.readFileSync(redirectFile, 'utf8'));
  check(rd.dir === target && rd.appDir === '', 'agent-home 里写了重定向标记 { dir: 新目录, appDir: "" }', JSON.stringify(rd));
  check(fs.readdirSync(appHome).every((n) => KEEP.has(n)), 'agent-home 里只剩 App 自己的文件（wt、secrets 都搬走了）', fs.readdirSync(appHome).join(','));
  check(fs.existsSync(path.join(target, 'wt', 'proj', 's1', 'a.txt')) && fs.readFileSync(path.join(target, 'secrets', 'k'), 'utf8') === 'secret', '新目录里有 worktree 和 secrets');
  const st1 = await status(h);
  check(st1.dataDir === target, '迁移后（没重启）状态是新目录');
  check(!!st1.appOutdated, '状态里带 appOutdated（设置页提示下载新安装包）', JSON.stringify(st1.appOutdated));

  // ---- 2. 旧版 App 重启接活程序（环境变量和以前一样） ----
  await restart(h);
  const st2 = await status(h);
  check(st2.dataDir === target, '重启后（旧版 App、环境变量没变）还是新目录', st2.dataDir);
  check(git(path.join(target, 'wt', 'proj', 's1'), 'rev-parse', '--show-toplevel') === path.join(target, 'wt', 'proj', 's1'), '新位置的 worktree git 认得');
  await sleep(1500);
  check(!fs.existsSync(path.join(appHome, 'wt')) && !fs.existsSync(path.join(appHome, 'secrets')), '重启后 agent-home 里没有又长出 wt / secrets（不会两个位置都在用）', fs.readdirSync(appHome).join(','));
  check(fs.existsSync(redirectFile), '旧版 App 下标记一直留着');
  await h.stop();

  // ---- 3. 换成新版 App：接活程序启动后让 App 记下，标记删掉 ----
  h = makeHost(false);
  h.start();
  const st3 = await status(h);
  check(st3.dataDir === target, '新版 App 第一次启动（local.json 里还没记）：按标记用新目录');
  for (let i = 0; i < 50 && fs.existsSync(redirectFile); i++) await sleep(200);
  check(h.switched.length === 1 && h.switched[0] === target && !fs.existsSync(redirectFile), '接活程序把新目录告诉新版 App，App 记下后标记删掉', JSON.stringify(h.switched));
  check(h.o.env.ERRAND_DATA_DIR === target, '之后 App 传 ERRAND_DATA_DIR=新目录');
  await restart(h);
  const st4 = await status(h);
  check(st4.dataDir === target && !st4.appOutdated, '新版 App 再重启：照 App 传的还在新目录，不提示 App 旧', JSON.stringify({ d: st4.dataDir, o: st4.appOutdated }));
  await h.stop();

  // ---- 4. 旧版 App（local.json 里记着新目录 = 1214 版那种传 ERRAND_DATA_DIR 的）下再搬回 agent-home ----
  h = makeHost(true, { ERRAND_DATA_DIR: target });
  h.start();
  const st5 = await status(h);
  check(st5.dataDir === target, '旧版 App 传 ERRAND_DATA_DIR=新目录：用它');
  const back = await h.request({ t: 'datadir_migrate', target: appHome, scope: 'all' }, 180_000);
  check(back && back.ok && back.dataDir === appHome, '旧版 App 下搬回 agent-home 成功', JSON.stringify(back));
  const rd2 = JSON.parse(fs.readFileSync(redirectFile, 'utf8'));
  check(rd2.dir === appHome && rd2.appDir === target, '标记记下：App 传的是新目录，但实际用 agent-home', JSON.stringify(rd2));
  await restart(h);
  const st6 = await status(h);
  check(st6.dataDir === appHome && fs.existsSync(path.join(appHome, 'wt', 'proj', 's1', 'a.txt')), '重启后回到 agent-home，worktree 在', st6.dataDir);
  await h.stop();
} catch (err) { bad++; console.log('✘ 异常', err.message, '\n', logTail()); }
try { if (h) await h.stop(); } catch {}
console.log(`${ok} 通过，${bad} 失败`);
if (!bad) fs.rmSync(tmp, { recursive: true, force: true });
else console.log('留着现场：', tmp);
process.exit(bad ? 1 : 0);
