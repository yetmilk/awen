// 源码版（git）接活程序由桌面 App 管（src/gitagent.js）：发现、接管单独跑着的、托管运行（本地通道、npm ci、退回）。
// 只用临时目录里的假 agent：假的 tsx loader（空文件）+ 能被 node 直接跑的 src/index.ts；互斥锁名换成测试专用的（ERRAND_LOOP_MUTEX），
// 不会碰到这台电脑上真的接活程序。用法：cd desktop-app && node --test test/gitagent.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { GitAgentHost, discover, stopStandalone, holdMutex, agentDirFrom, specFromPlist, classify, isAgentDir } = require('../src/gitagent.js');

const IS_WIN = process.platform === 'win32';
const START_PS1 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent', 'start.ps1');
process.env.ERRAND_LOOP_MUTEX = `Local\\ErrandGitAgentTest-${process.pid}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20_000, what = '条件') {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  throw new Error(`等不到：${what}`);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 假接活程序：报一次状态、记下环境变量；收到 quit 就回复、写 quit-received 后退出
const AGENT = `import fs from 'node:fs';
fs.writeFileSync('env.json', JSON.stringify({ APP_HOST: process.env.ERRAND_APP_HOST, LOOP: process.env.ERRAND_LOOP, MANAGED: process.env.ERRAND_MANAGED, EXTRA: process.env.EXTRA_FROM_SPEC || null }));
if (process.env.CRASH_ONCE && !fs.existsSync('crashed')) { fs.writeFileSync('crashed', '1'); console.error("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from node_modules/y"); process.exit(1); }
process.send({ t: 'status', online: true, running: 2, machineId: 'm', machineName: '测试机', relayUrl: 'x', projects: [], claude: {} });
process.on('message', (m) => {
  if (m && m.t === 'quit') { fs.writeFileSync('quit-received', String(m.why)); process.send({ t: 'reply', id: m.id, ok: true }); setTimeout(() => process.exit(0), 50); }
});
setInterval(() => {}, 1000);
`;

function makeAgent(name, { git = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `gitagent-${name}-`));
  const dir = path.join(root, 'agent');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', 'tsx', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'errand-agent', type: 'module' }));
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), AGENT);
  fs.writeFileSync(path.join(dir, 'node_modules', 'tsx', 'dist', 'loader.mjs'), '// 假 tsx loader\n');
  if (git) {
    const g = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
    fs.writeFileSync(path.join(root, 'v.txt'), '1'); g('add', '-A'); g('commit', '-qm', 'one');
    fs.writeFileSync(path.join(root, 'v.txt'), '2'); g('commit', '-qam', 'two');
  }
  return { root, dir };
}

/** 假 npm：记一次调用；fail 文件存在时失败一次（删掉 fail） */
function fakeNpm(root) {
  const calls = path.join(root, 'npm-calls.txt');
  if (IS_WIN) {
    const f = path.join(root, 'fake npm.cmd');
    fs.writeFileSync(f, ['@echo off', `echo %* >> "${calls}"`, `if exist "${path.join(root, 'fail')}" ( del "${path.join(root, 'fail')}" & exit /b 1 )`, 'exit /b 0', ''].join('\r\n'));
    return { cmd: f, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split(/\r?\n/).length : 0) };
  }
  const f = path.join(root, 'fake-npm.sh');
  fs.writeFileSync(f, `#!/bin/sh\necho "$@" >> "${calls}"\nif [ -f "${path.join(root, 'fail')}" ]; then rm "${path.join(root, 'fail')}"; exit 1; fi\nexit 0\n`, { mode: 0o755 });
  return { cmd: f, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0) };
}

function newHost(dir, extra = {}) {
  const events = [];
  const statuses = [];
  const h = new GitAgentHost({
    dir,
    node: process.execPath,
    env: { EXTRA_FROM_SPEC: 'yes' },
    onStatus: (s) => statuses.push(s),
    onEvent: (e) => events.push(e),
    timing: { restartDelay: 100, quit: 5000, lockRetry: 500 },
    ...extra,
  });
  return { h, events, statuses };
}

test('发现：从命令行 / 参数里找出 agent 源码目录；launchd plist 里的 node、环境变量', () => {
  const { root, dir } = makeAgent('find');
  assert.equal(isAgentDir(dir), true);
  assert.equal(isAgentDir(root), false);
  assert.equal(agentDirFrom([`powershell.exe -File "${path.join(dir, 'start.ps1')}"`]), dir);
  if (!IS_WIN) assert.equal(agentDirFrom([`/bin/sh -c cd ${root} && npm start`]), dir);
  assert.equal(agentDirFrom(['C:\\nowhere\\x.ps1']), null);
  if (!IS_WIN) {
    const spec = specFromPlist({ Label: 'com.errand.agent', ProgramArguments: ['/opt/homebrew/bin/node', `${dir}/node_modules/.bin/tsx`, 'src/index.ts'], WorkingDirectory: dir, EnvironmentVariables: { ERRAND_HOME: '/data/.errand', N: 1 } }, '/x.plist');
    assert.equal(spec.dir, dir);
    assert.equal(spec.node, '/opt/homebrew/bin/node');
    assert.deepEqual(spec.env, { ERRAND_HOME: '/data/.errand' });
    assert.equal(spec.label, 'com.errand.agent');
  }
  assert.equal(specFromPlist({ ProgramArguments: ['/usr/bin/true'] }, '/x.plist'), null);
});

test('进程表：只认这个目录的 start.ps1 循环和接活程序，别的目录 / 自己排除', () => {
  const dir = IS_WIN ? 'D:\\Projects\\awen\\agent' : '/Users/u/errand/agent';
  const procs = [
    { pid: 11, ppid: 1, name: 'powershell.exe', cmd: `powershell.exe -NoProfile -File "${dir}\\start.ps1"`.replace(/\\/g, IS_WIN ? '\\' : '/') },
    { pid: 12, ppid: 11, name: IS_WIN ? 'node.exe' : 'node', cmd: `"node" "${dir}/node_modules/tsx/dist/cli.mjs" src/index.ts` },
    { pid: 13, ppid: 12, name: IS_WIN ? 'node.exe' : 'node', cmd: `node --import file:///${dir.replace(/\\/g, '/')}/node_modules/tsx/dist/loader.mjs src/index.ts` },
    { pid: 14, ppid: 1, name: IS_WIN ? 'node.exe' : 'node', cmd: `node ${dir}2/node_modules/tsx/dist/cli.mjs src/index.ts` },
    { pid: 15, ppid: 1, name: IS_WIN ? 'node.exe' : 'node', cmd: `node ${dir}/node_modules/tsx/dist/cli.mjs src/index.ts` },
  ];
  const r = classify(procs, [dir], { exclude: [15] });
  assert.deepEqual(r.loops.map((p) => p.pid), [11]);
  assert.deepEqual(r.agents.map((p) => p.pid), [12, 13]);
});

test('发现（Windows）：正在跑的循环优先，其次启动项，最后以前记下的 start-hidden.vbs', { skip: !IS_WIN }, async () => {
  const a = makeAgent('disc-a');
  const b = makeAgent('disc-b');
  for (const x of [a, b]) {
    fs.writeFileSync(path.join(x.dir, 'start.ps1'), "$taskMutexName = 'Local\\RemoteClaudeAgent'\n");
    fs.writeFileSync(path.join(x.dir, 'start-hidden.vbs'), "' x\n");
  }
  const running = [{ pid: 9, name: 'powershell.exe', cmd: `powershell.exe -File "${path.join(b.dir, 'start.ps1')}"` }];
  const legacy = [{ kind: 'startup', path: 'Errand Agent.lnk', script: path.join(a.dir, 'start-hidden.vbs') }];
  assert.equal((await discover({ procs: running, legacy })).dir, b.dir);
  assert.equal((await discover({ procs: [], legacy })).dir, a.dir);
  assert.equal((await discover({ procs: [], legacy: [], gitStarter: path.join(a.dir, 'start-hidden.vbs') })).from, 'gitStarter');
  assert.equal(await discover({ procs: [], legacy: [] }), null);
});

test('托管运行：系统 node + tsx 跑 src/index.ts，带本地通道；退出时请它自己收尾', async () => {
  const { dir } = makeAgent('run');
  const { h, events, statuses } = newHost(dir);
  h.start();
  await until(() => statuses.some((s) => s && s.online), 20_000, '状态');
  assert.equal(statuses.find((s) => s).running, 2);
  const env = JSON.parse(fs.readFileSync(path.join(dir, 'env.json'), 'utf8'));
  assert.deepEqual(env, { APP_HOST: '1', LOOP: '2', MANAGED: IS_WIN ? 'windows' : 'launchd', EXTRA: 'yes' });
  assert.equal(fs.readFileSync(path.join(dir, '.local', 'agent.pid'), 'utf8'), String(h.child.pid));
  const pid = h.child.pid;
  if (IS_WIN) {
    // 拿着 start.ps1 的互斥锁：单独的 start.ps1 / 第二个 App 都起不来
    const other = await holdMutex();
    assert.equal(other.held, false, 'App 托管时锁应该被拿着');
  }
  await h.stop();
  assert.equal(alive(pid), false);
  assert.match(fs.readFileSync(path.join(dir, 'quit-received'), 'utf8'), /桌面 App 退出/);
  assert.ok(events.some((e) => e.t === 'started' && e.version === 'git'));
  assert.match(fs.readFileSync(path.join(dir, '.local', 'agent-exits.log'), 'utf8'), /exit pid=\d+ code=0 ran=\d+s app/);
  if (IS_WIN) {
    const again = await holdMutex();
    assert.equal(again.held, true, '停了以后锁应该放开');
    again.release();
  }
});

test('缺包崩溃 → 下一次启动前 npm ci 再起；依赖目录（tsx）没了也先装', async () => {
  const { root, dir } = makeAgent('ci');
  const npm = fakeNpm(root);
  process.env.ERRAND_NPM = npm.cmd;
  try {
    const { h, statuses } = newHost(dir, { env: { CRASH_ONCE: '1' } });
    h.start();
    await until(() => statuses.some((s) => s && s.online), 30_000, '崩溃后重新起来');
    assert.equal(npm.calls(), 1, '缺包崩溃后装了一次');
    assert.equal(fs.existsSync(path.join(dir, '.local', 'npm-ci-pending')), false);
    assert.match(fs.readFileSync(path.join(dir, '.local', 'agent-exits.log'), 'utf8'), /code=1 .*missing-package[\s\S]*npm-ci why=missing-package ok=True/);
    await h.stop();
  } finally {
    delete process.env.ERRAND_NPM;
  }
});

test('npm ci 失败：按 update-from 退回更新前的提交再装（和 start.ps1 一样）', async () => {
  const { root, dir } = makeAgent('revert', { git: true });
  const npm = fakeNpm(root);
  const rev = (r) => execFileSync('git', ['rev-parse', r], { cwd: root, encoding: 'utf8' }).trim();
  const [from, to] = [rev('HEAD~1'), rev('HEAD')];
  fs.mkdirSync(path.join(dir, '.local'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.local', 'update-from'), JSON.stringify({ from, to, at: Date.now(), starts: [] }));
  fs.writeFileSync(path.join(dir, '.local', 'npm-ci-pending'), 'lock-changed');
  fs.writeFileSync(path.join(root, 'fail'), '1');
  process.env.ERRAND_NPM = npm.cmd;
  try {
    const { h, statuses } = newHost(dir);
    h.start();
    await until(() => statuses.some((s) => s && s.online), 30_000, '退回后起来');
    assert.equal(rev('HEAD'), from, '退回了更新前的提交');
    assert.equal(npm.calls(), 2);
    const r = JSON.parse(fs.readFileSync(path.join(dir, '.local', 'update-reverted'), 'utf8'));
    assert.deepEqual([r.from, r.to, r.reason], [from, to, 'npm_ci']);
    assert.equal(fs.existsSync(path.join(dir, '.local', 'update-from')), false);
    assert.equal(fs.existsSync(path.join(dir, '.local', 'npm-ci-pending')), false);
    await h.stop();
  } finally {
    delete process.env.ERRAND_NPM;
  }
});

// 单独跑着的 start.ps1 循环（真的 start.ps1、测试专用锁名）里的假接活程序：看到 handover-request 就收尾退出
const LOOP_CLI = `import fs from 'node:fs';
setInterval(() => {
  if (fs.existsSync('.local/handover-request')) { fs.rmSync('.local/handover-request'); fs.writeFileSync('.local/handed-over', 'x'); fs.writeFileSync('handover-done', 'x'); process.exit(0); }
}, 200);
`;

test('接管（Windows）：已有单独的 start.ps1 循环在跑 → 结束循环、请接活程序收尾退出 → App 拿锁、自己起', { skip: !IS_WIN, timeout: 120_000 }, async () => {
  const { dir } = makeAgent('takeover');
  fs.copyFileSync(START_PS1, path.join(dir, 'start.ps1'));
  fs.writeFileSync(path.join(dir, 'node_modules', 'tsx', 'dist', 'cli.mjs'), LOOP_CLI);
  const loop = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'start.ps1')], { cwd: dir, env: { ...process.env, ERRAND_LOOP_SLEEP_S: '1' }, stdio: 'ignore', windowsHide: true });
  await until(() => fs.existsSync(path.join(dir, '.local', 'agent.pid')), 30_000, 'start.ps1 循环起来');
  const oldPid = Number(fs.readFileSync(path.join(dir, '.local', 'agent.pid'), 'utf8').replace(/^\uFEFF/, '').trim());
  assert.ok(alive(oldPid));
  assert.equal((await holdMutex()).held, false, '循环拿着锁');
  const logs = [];
  const { h, events, statuses } = newHost(dir, { takeover: () => stopStandalone({ policy: { git: dir }, dirs: [dir], waitMs: 15_000, log: (...a) => logs.push(a.join(' ')) }) });
  h.start();
  await until(() => statuses.some((s) => s && s.online), 60_000, '接管后 App 起的接活程序报状态');
  assert.equal(alive(loop.pid), false, 'start.ps1 循环被结束了');
  assert.equal(alive(oldPid), false, '原来的接活程序退出了');
  assert.ok(fs.existsSync(path.join(dir, 'handover-done')), '原来的接活程序是自己收尾退出的（不是被强制结束）');
  const done = events.find((e) => e.t === 'takeover' && e.phase === 'done');
  assert.ok(done, JSON.stringify(events));
  assert.deepEqual([done.loops, done.agents, done.forced], [1, 1, 0]);
  assert.equal(fs.existsSync(path.join(dir, '.local', 'handed-over')), false);
  assert.equal(fs.existsSync(path.join(dir, '.local', 'handover-request')), false);
  await h.stop();
});

test('接管：原来的接活程序不认 handover-request（旧版）就整棵树强制结束', { skip: !IS_WIN, timeout: 120_000 }, async () => {
  const { dir } = makeAgent('force');
  fs.copyFileSync(START_PS1, path.join(dir, 'start.ps1'));
  fs.writeFileSync(path.join(dir, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'setInterval(() => {}, 1000);\n');
  const loop = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'start.ps1')], { cwd: dir, env: { ...process.env, ERRAND_LOOP_SLEEP_S: '1' }, stdio: 'ignore', windowsHide: true });
  await until(() => fs.existsSync(path.join(dir, '.local', 'agent.pid')), 30_000, 'start.ps1 循环起来');
  const oldPid = Number(fs.readFileSync(path.join(dir, '.local', 'agent.pid'), 'utf8').replace(/^\uFEFF/, '').trim());
  const r = await stopStandalone({ policy: { git: dir }, dirs: [dir], waitMs: 2000 });
  assert.deepEqual([r.loops, r.agents, r.forced], [1, 1, 1]);
  await until(() => !alive(oldPid), 10_000, '旧接活程序被结束');
  assert.equal(alive(loop.pid), false);
  const h = await holdMutex();
  assert.equal(h.held, true, '锁放开了（被结束的循环留下的废弃锁也算拿到）');
  h.release();
});

test('git 模式：旧的隐藏自启不管 App 开关开没开都停掉（快捷方式挪到备份），再迁一次不出错；不再替它开机启动', { skip: !IS_WIN }, async () => {
  const { create } = require('../src/autostart.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitagent-auto-'));
  const userData = path.join(root, 'userData'); const startup = path.join(root, 'Startup'); const agent = path.join(root, 'agent');
  for (const d of [userData, startup, agent]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(agent, 'start.ps1'), "$taskMutexName = 'Local\\RemoteClaudeAgent'\n");
  fs.writeFileSync(path.join(agent, 'start-hidden.vbs'), "' x\n");
  const lnk = path.join(startup, 'Remote Claude Agent.lnk');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}'); $s.TargetPath='C:\\Windows\\System32\\wscript.exe'; $s.Arguments='"${path.join(agent, 'start-hidden.vbs')}"'; $s.Save()`], { windowsHide: true });
  let local = { gitStarter: path.join(agent, 'start-hidden.vbs') };
  Object.assign(process.env, { ERRAND_FAKE_LOGIN_ITEM: '1', ERRAND_STARTUP_DIR: startup, ERRAND_SKIP_TASKS: '1' });
  try {
    const a = create({ app: {}, readLocal: () => local, writeLocal: (p) => (local = { ...local, ...p }), userData: () => userData });
    assert.equal(a.enabled(), false);
    assert.deepEqual((await a.migrate('git')).moved, [], '不带 force、开关关着：不动');
    const r = await a.migrate('git', { force: true });
    assert.equal(r.moved.length, 1);
    assert.equal(fs.existsSync(lnk), false);
    assert.equal(fs.readdirSync(path.join(userData, 'autostart-backup')).length, 1);
    assert.deepEqual(await a.migrate('git', { force: true }), { moved: [], left: [] }, '幂等');
    await a.set(true, 'git');
    assert.equal(a.launchGitAgent('git'), false, 'App 管着时不再替 start-hidden.vbs 开机启动');
  } finally {
    for (const k of ['ERRAND_FAKE_LOGIN_ITEM', 'ERRAND_STARTUP_DIR', 'ERRAND_SKIP_TASKS']) delete process.env[k];
  }
});
