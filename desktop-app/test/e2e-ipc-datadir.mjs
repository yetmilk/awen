// 端到端（不用 Electron）：桌面 App 的数据目录接口能调通真接活程序。
// 1. 静态核对：本机窗口用的 window.errandLocal 方法（local-datamove.js）→ 预加载（local-preload.js）的通道名 → 主进程（local.js）注册的 handle 一一对得上；
// 2. 用 App 的 AgentHost（和 local.js 的 agentReq 一样走 host.request）带本地通道起真接活程序（agent/src/index.ts，临时 HOME / 数据目录 / git 仓库），
//    调 datadir_status → datadir_migrate（收到 datadir_progress，经 onDataDirProgress 转给设置页）→ worktree_cleanup。
// 用法（仓库根目录，agent 装好依赖）：node desktop-app/test/e2e-ipc-datadir.mjs
import { execFileSync, fork } from 'node:child_process';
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

// ---- 1. 通道名对得上 ----
const ui = fs.readFileSync(path.join(DESK, 'src/local-datamove.js'), 'utf8');
const pre = fs.readFileSync(path.join(DESK, 'src/local-preload.js'), 'utf8');
const main = fs.readFileSync(path.join(DESK, 'src/local.js'), 'utf8');
for (const fn of ['dataDirStatus', 'dataDirMigrate', 'worktreeCleanup']) {
  const ch = new RegExp(`${fn}: call\\('([^']+)'\\)`).exec(pre)?.[1];
  check(ui.includes(`L.${fn}(`) && ch && main.includes(`handle('${ch}'`), `界面 L.${fn} → 预加载 ${ch} → 主进程 handle 注册了`);
}
check(ui.includes("on('local:dataDirProgress'") && pre.includes("'local:dataDirProgress'") && main.includes("send('local:dataDirProgress'"), '进度通道 local:dataDirProgress：主进程发、预加载放行、界面在听');

// ---- 2. 真接活程序 ----
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-ipc-')));
const home = path.join(tmp, 'home'); const proj = path.join(tmp, 'proj'); const data1 = path.join(tmp, 'data1'); const data2 = path.join(tmp, 'data2');
for (const d of [home, proj, data1]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: proj, stdio: 'pipe' });
git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(proj, 'a.txt'), 'x\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');
const cfgFile = path.join(tmp, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: 'ws://127.0.0.1:9/ws', agentToken: 'x', machineId: 'ipc', machineName: 'ipc', claudeAccounts: [], dataDir: data1, projects: [{ id: 'proj', name: 'Proj', path: proj }] }));
const progress = [];
const host = new AgentHost({ home: path.join(tmp, 'apphome'), bundledDir: tmp, onDataDirProgress: (p) => progress.push(p) });
const loader = require.resolve('tsx', { paths: [path.join(ROOT, 'agent')] });
const child = fork(path.join(ROOT, 'agent/src/index.ts'), [cfgFile], {
  execArgv: ['--import', pathToFileURL(loader).href], cwd: path.join(ROOT, 'agent'),
  env: { ...process.env, HOME: home, USERPROFILE: home, ERRAND_HOME: '', ERRAND_PACKAGED: '', ERRAND_DATA_DIR: '', ERRAND_APP_HOST: '1' },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
host.child = child; host.stopped = false;
child.on('message', (m) => host.onMessage(m));
try {
  let st;
  for (let i = 0; i < 60 && !st; i++) { try { st = await host.request({ t: 'datadir_status', sizes: true }, 5000); } catch { await sleep(500); } }
  check(st && st.dataDir === data1 && st.worktreeDir === path.join(data1, 'wt') && Array.isArray(st.volumes) && st.volumes.length > 0, 'local:dataDirStatus → 真接活程序回状态（data1、各卷）', JSON.stringify(st)?.slice(0, 300));
  check(st?.canMigrate === true, '可以迁移', st?.why);
  const res = await host.request({ t: 'datadir_migrate', target: data2, scope: 'all' }, 120_000);
  check(res?.ok && res.dataDir === data2, 'local:dataDirMigrate → 迁移成功，回最终结果', JSON.stringify(res));
  check(progress.some((p) => p.t === 'datadir_progress' && (p.phase === 'copy' || p.phase === 'switch')) && progress.at(-1)?.phase === 'done', '进度经 onDataDirProgress 转给设置页，最后一条 done', JSON.stringify(progress.map((p) => p.phase)));
  const st2 = await host.request({ t: 'datadir_status', sizes: false }, 10_000);
  check(st2.dataDir === data2, '迁移后状态是 data2');
  const half = path.join(data2, 'wt', 'proj', 'halfdone');
  fs.mkdirSync(half, { recursive: true }); fs.writeFileSync(path.join(half, 'f.bin'), Buffer.alloc(1024 * 1024));
  const cl = await host.request({ t: 'worktree_cleanup' }, 60_000);
  check(cl?.removed === 1 && !fs.existsSync(half), 'local:worktreeCleanup → 清掉 1 个半成品', JSON.stringify(cl));
} catch (err) { bad++; console.log('✘ 异常', err.message, '\n', log.slice(-2000)); }
console.log(`${ok} 通过，${bad} 失败`);
try { child.kill('SIGKILL'); } catch {}
process.exit(bad ? 1 : 0);
