// 源码方式（git）接活程序由桌面 App 管：以前它单独开机自启、隐藏运行（Windows：启动文件夹快捷方式 → start-hidden.vbs → start.ps1 循环；
// Mac：launchd），用户不知道有个程序在跑。现在统一由 App 启动、看着、退出时停掉，托盘里看得见。
//
// 这里三件事（只用 Node 自带模块，不依赖 Electron，方便单独测试）：
// 1. 发现：这台电脑的 git 接活程序在哪（agent 源码目录、用哪个 node、launchd 里配的环境变量）；
// 2. 接管：已经有单独跑着的（start.ps1 循环 / launchd）就先让它收尾退出（在跑的工人报成被打断，App 起的新进程连上后 relay 自动接着做），
//    Windows 上并拿住 start.ps1 的互斥锁（Local\RemoteClaudeAgent），保证只跑一份：旧快捷方式、手动双击 start-hidden.vbs 都起不来第二个；
// 3. 托管运行（GitAgentHost）：和 start.ps1 循环做的一样——依赖变了先 npm ci（装不上按 update-from 退回）、退出就拉起、崩溃退避；
//    用系统的 node + tsx 跑 src/index.ts（不能用 Electron 自带的 node：node_modules 里的原生模块是按系统 node 编译的），
//    带本地通道（ERRAND_APP_HOST=1，见 agent/src/localipc.ts）：托盘显示在线 / 在干几件事，退出时请它自己收尾。
// 数据目录不动：agent 照旧读源码目录里的 config.json（dataDir，台式机是 D:\Data\.errand）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile, fork, spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { AgentHost } = require('./agenthost');
const { killTree } = require('./proctree');
const { scriptRef, isAwenScript } = require('./autostart');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const DEFAULT_MUTEX = 'Local\\RemoteClaudeAgent';
const mutexName = () => process.env.ERRAND_LOOP_MUTEX || DEFAULT_MUTEX;

// ---------------- 发现 ----------------

const isAgentDir = (dir) => isAgentDirReal(dir);

/** 是不是 Awen 的 agent 源码目录 */
function isAgentDirReal(dir) {
  if (!dir) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg.name === 'errand-agent' && fs.existsSync(path.join(dir, 'src', 'index.ts'));
  } catch {
    return false;
  }
}

/** 从一堆字符串（命令行、启动项参数、plist 里的参数）里找出 agent 源码目录：每个绝对路径和它往上三层 */
function agentDirFrom(strings) {
  for (const s of strings || []) {
    const text = String(s || '');
    const paths = text.match(/[A-Za-z]:\\[^"'\r\n]*|\/[^\s"';&|]+/g) || [];
    for (let p of paths) {
      p = p.replace(/[\\/]+$/, '');
      for (let i = 0, d = p; i < 4 && d && d !== path.dirname(d); i++, d = path.dirname(d)) {
        if (isAgentDir(d)) return d;
        if (isAgentDir(path.join(d, 'agent'))) return path.join(d, 'agent');
      }
    }
  }
  return null;
}

/** launchd plist（plutil 转成的 JSON）→ { dir, node, env, label, plist } */
function specFromPlist(j, plist) {
  if (!j || typeof j !== 'object') return null;
  const args = Array.isArray(j.ProgramArguments) ? j.ProgramArguments.map(String) : j.Program ? [String(j.Program)] : [];
  const dir = (isAgentDir(j.WorkingDirectory) && j.WorkingDirectory) || agentDirFrom([j.WorkingDirectory, ...args]);
  if (!dir) return null;
  const node = args.find((a) => /(^|\/)node$/.test(a) && path.isAbsolute(a)) || null;
  const env = {};
  for (const [k, v] of Object.entries(j.EnvironmentVariables || {})) if (typeof v === 'string') env[k] = v;
  return { dir, node, env, label: typeof j.Label === 'string' ? j.Label : null, plist };
}

/** 找 node：spec 里记的 > Windows 的 Program Files\nodejs > PATH */
function findNode(spec, envPath = process.env.PATH) {
  if (spec && spec.node && fs.existsSync(spec.node)) return spec.node;
  const exe = IS_WIN ? 'node.exe' : 'node';
  const dirs = [];
  if (IS_WIN && process.env.ProgramFiles) dirs.push(path.join(process.env.ProgramFiles, 'nodejs'));
  dirs.push(...String(envPath || '').split(path.delimiter).filter(Boolean));
  if (!IS_WIN) dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  for (const d of dirs) {
    const f = path.join(d, exe);
    try { if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return null;
}

const norm = (s) => String(s || '').replace(/\\/g, '/').toLowerCase();

/** 进程表里属于 dirs 的东西：start.ps1 循环（PowerShell）和接活程序（node，命令行里有 <dir>/node_modules/） */
function classify(procs, dirs, { exclude = [], keepHosts = false } = {}) {
  const ds = dirs.filter(Boolean).map((d) => norm(d).replace(/\/+$/, ''));
  const skip = new Set(exclude);
  const loops = [];
  const agents = [];
  // 交接时会话进程和它下面的东西（在跑的执行）都不算；电脑端本身只认跑 src/index.ts 的
  const kept = new Set();
  if (keepHosts) {
    for (const p of procs || []) if (p && /--session-host/.test(String(p.cmd))) kept.add(p.pid);
    for (let n = -1; n !== kept.size;) { n = kept.size; for (const p of procs || []) if (p && kept.has(p.ppid)) kept.add(p.pid); }
  }
  for (const p of procs || []) {
    if (!p || skip.has(p.pid) || p.pid === process.pid) continue;
    const cmd = norm(p.cmd).replace(/file:\/\/\//g, '');
    const name = String(p.name || '').toLowerCase();
    const mine = ds.find((d) => cmd.includes(d + '/'));
    if (!mine) continue;
    if (/powershell|pwsh/.test(name) && cmd.includes('/start.ps1')) loops.push(p);
    else if (/node/.test(name) && cmd.includes(mine + '/node_modules/') && (!keepHosts || (!kept.has(p.pid) && /[\s/"]src\/index\.ts(?=[\s"]|$)/.test(cmd)))) agents.push(p);
  }
  return { loops, agents };
}

const WIN_PROCS = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe' OR Name='node.exe'" | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; cmd = [string]$_.CommandLine } })
ConvertTo-Json -InputObject $out -Compress
`;

/** 列出可能相关的进程（Windows：PowerShell / node；Mac：全部）：[{ pid, ppid, name, cmd }] */
function listProcs() {
  return new Promise((resolve) => {
    if (IS_WIN) {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_PROCS], { windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (_e, out) => {
        try { const v = JSON.parse(String(out || '').trim() || '[]'); resolve(Array.isArray(v) ? v : [v]); } catch { resolve([]); }
      });
    } else {
      execFile('ps', ['-axww', '-o', 'pid=,ppid=,command='], { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (_e, out) => {
        const rows = [];
        for (const line of String(out || '').split('\n')) {
          // 不用 comm：macOS 只给前 16 个字，nvm / Homebrew 的 node 路径会被截断，认不出来
          const m = /^\s*(\d+)\s+(\d+)\s+((\S+).*)$/.exec(line);
          if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(m[4]), cmd: m[3] });
        }
        resolve(rows);
      });
    }
  });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) => new Promise((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 30_000, ...opts }, (err, out, e) => resolve({ ok: !err, out: String(out || ''), err: String(e || (err && err.message) || '') })));

/**
 * 发现这台电脑的 git 接活程序。
 * @param {object} o
 * @param {Array} [o.legacy]       autostart.legacy() 的结果（Windows 启动项 / 计划任务里引用的 Awen 脚本；Mac 的 launchd plist）
 * @param {string} [o.gitStarter]  以前只看网页模式记下的 start-hidden.vbs
 * @param {Array} [o.procs]        进程表（测试用；不给就现查）
 * @returns {Promise<null | { dir, node, env, label?, plist?, from }>}
 */
async function discover(o = {}) {
  // 测试用：ERRAND_GIT_AGENT_DIR 只认这个目录（端到端测试跑真 App 时，绝不能找到、接管这台电脑上真的接活程序）
  const only = process.env.ERRAND_GIT_AGENT_DIR ? path.resolve(process.env.ERRAND_GIT_AGENT_DIR).toLowerCase() : null;
  const isAgentDir = (d) => isAgentDirReal(d) && (!only || path.resolve(d).toLowerCase() === only);
  const legacy = o.legacy || [];
  if (IS_MAC || o.platform === 'darwin') {
    for (const it of legacy) {
      if (it.kind !== 'launchd') continue;
      let j = it.json;
      if (!j) {
        const r = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', it.path]);
        try { j = JSON.parse(r.out); } catch { j = null; }
      }
      const spec = specFromPlist(j, it.path);
      if (spec) return { ...spec, from: 'launchd' };
    }
    return null;
  }
  // Windows：正在跑的 start.ps1 循环优先（它就是现在干活的那个），再看启动项 / 计划任务，最后是以前记下的 start-hidden.vbs
  const procs = o.procs || (await listProcs());
  for (const p of procs) {
    if (!/powershell|pwsh/i.test(p.name || '')) continue;
    const ref = scriptRef(p.cmd);
    if (ref && isAwenScript(ref) && isAgentDir(path.dirname(ref))) return { dir: path.dirname(ref), node: null, env: {}, from: 'running' };
  }
  for (const it of legacy) {
    if (it.script && isAgentDir(path.dirname(it.script))) return { dir: path.dirname(it.script), node: null, env: {}, from: it.kind };
  }
  if (o.gitStarter && isAgentDir(path.dirname(o.gitStarter))) return { dir: path.dirname(o.gitStarter), node: null, env: {}, from: 'gitStarter' };
  return null;
}

// ---------------- 接管 ----------------

/**
 * Windows：拿住 start.ps1 的互斥锁，App 活着就一直拿着（一个隐藏的 PowerShell 拿锁后等 stdin 关；App 没了 stdin 就关，锁自动放开）。
 * 返回 { held: true, release() } 或 { held: false }（别人拿着：有单独跑的 start.ps1 循环）
 */
function holdMutex(name = mutexName()) {
  if (!IS_WIN) return Promise.resolve({ held: true, release() {} });
  const n = name.replace(/'/g, "''");
  const ps = `$m = [Threading.Mutex]::new($false, '${n}'); $ok = $false; try { $ok = $m.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ok = $true }; if (-not $ok) { [Console]::Out.WriteLine('busy'); exit 3 }; [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); [void][Console]::In.ReadToEnd(); try { $m.ReleaseMutex() } catch {}`;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve({ held: false });
    }
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish({ held: false }); }, 20_000);
    child.stdout.on('data', (d) => {
      buf += String(d);
      if (/held/.test(buf)) finish({ held: true, pid: child.pid, release: () => { try { child.stdin.end(); } catch {} } });
      else if (/busy/.test(buf)) finish({ held: false });
    });
    child.on('error', () => finish({ held: false }));
    child.on('exit', () => finish({ held: false }));
  });
}

/**
 * 让单独跑着的接活程序收尾退出（App 接管前）：
 * - Windows：先结束 start.ps1 循环（只结束 PowerShell，不连带 node，免得它再拉起来），再在 agent/.local 放 handover-request，
 *   请接活程序自己收尾（在跑的工人报成被打断、结束子进程树、告诉服务器）；waitMs 还没退（旧版不认这个文件）就整棵树强制结束。
 * - Mac：launchctl bootout launchd 的任务（发 SIGTERM，接活程序照常收尾），等进程退出；还没退就整棵树结束。
 * 只碰 dirs 里的（测试不会误伤真的接活程序）；用默认互斥锁名时（正式环境）Windows 上别的目录的 Awen 循环也一并停（它们拿着同一把锁）。
 * @returns {Promise<{ loops: number, agents: number, forced: number }>}
 */
async function stopStandalone({ policy, dirs, plists = [], waitMs = 30_000, exclude = [], handoff = false, log = () => {} }) {
  // 最后一层防护。未传授权时连进程表都不查，测试夹具只允许一个临时目录，不能扩展到其他启动脚本。
  if (!policy?.system && !(IS_WIN && policy?.git && dirs.length === 1 && dirs[0] === policy.git &&
      !plists.length && mutexName() !== DEFAULT_MUTEX && fs.realpathSync(policy.git) === policy.git)) {
    throw Error('禁止停止独立运行的电脑端');
  }
  const res = { loops: 0, agents: 0, forced: 0 };
  // handoff：在跑的执行留在各自的会话进程里不停，新起的电脑端接回去（agent/src/sessionlink.ts）；旧版源码不认，照旧打断后自动续上
  const ask = (ds) => {
    for (const d of ds) {
      try {
        fs.mkdirSync(path.join(d, '.local'), { recursive: true });
        fs.writeFileSync(path.join(d, '.local', 'handover-request'), JSON.stringify({ why: '桌面 App 接管电脑端', at: Date.now(), ...(handoff ? { handoff } : {}) }));
      } catch {}
    }
  };
  if (IS_MAC && handoff) ask(dirs.map((d) => path.resolve(d))); // 要赶在 bootout 的 SIGTERM 前面
  if (IS_MAC) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    for (const p of plists) {
      if (process.env.ERRAND_LAUNCH_AGENTS_DIR) continue; // 测试：不碰真的 launchd
      const r = await run('launchctl', ['bootout', `gui/${uid}`, p], { timeout: 60_000 });
      log('gitagent: launchctl bootout', p, r.ok ? 'ok' : r.err.trim());
    }
  }
  let procs = await listProcs();
  const all = [...dirs];
  if (policy.system && IS_WIN && mutexName() === DEFAULT_MUTEX) {
    for (const p of procs) {
      const ref = /powershell|pwsh/i.test(p.name || '') && scriptRef(p.cmd);
      if (ref && /start\.ps1$/i.test(ref) && isAwenScript(ref)) all.push(path.dirname(ref));
    }
  }
  const ds = [...new Set(all.map((d) => path.resolve(d)))];
  const { loops } = classify(procs, ds, { exclude, keepHosts: handoff });
  for (const l of loops) {
    await run('taskkill.exe', ['/F', '/PID', String(l.pid)]);
    res.loops++;
  }
  if (loops.length) log('gitagent: 结束了 start.ps1 循环', loops.map((l) => l.pid).join(','));
  procs = await listProcs();
  let agents = classify(procs, ds, { exclude, keepHosts: handoff }).agents;
  res.agents = agents.length;
  const clean = () => { for (const d of ds) for (const f of ['handover-request', 'handed-over']) { try { fs.rmSync(path.join(d, '.local', f), { force: true }); } catch {} } };
  if (!agents.length) { clean(); return res; }
  ask(ds);
  const until = Date.now() + waitMs;
  while (Date.now() < until && agents.some((a) => alive(a.pid))) await sleep(500);
  const left = agents.filter((a) => alive(a.pid));
  // 只结束最上层的（子进程跟着整棵树一起结束）
  const pids = new Set(left.map((a) => a.pid));
  for (const a of left.filter((x) => !pids.has(x.ppid))) {
    log('gitagent: Awen 电脑端没自己退出，整棵树强制结束', a.pid);
    // 交接时会话进程就挂在它下面：只结束它自己
    if (handoff) { for (const x of left) { try { process.kill(x.pid, 'SIGKILL'); } catch {} } }
    else await killTree(a.pid).catch(() => {});
    res.forced++;
  }
  if (left.length) await sleep(500);
  res.left = left.filter((a) => alive(a.pid)).length;
  clean();
  return res;
}

// ---------------- 托管运行 ----------------

class GitAgentHost extends AgentHost {
  /**
   * @param {object} o  AgentHost 的参数，另外：
   * @param {string} o.dir       agent 源码目录
   * @param {string} o.node      系统 node
   * @param {() => Promise<object>} [o.takeover]  有单独跑着的接活程序时调用（stopStandalone）
   * @param {object} [o.timing]  另加 lockRetry（拿不到锁多久后再试）、ciRetry
   */
  constructor(o) {
    super({ ...o, home: path.join(o.dir, '.local', 'app-host'), bundledDir: o.dir });
    this.dir = o.dir;
    this.localDir = path.join(o.dir, '.local');
    this.logFile = path.join(this.localDir, 'agent.log');
    this.t = { lockRetry: 60_000, ciRetry: 30 * 60_000, ...this.t };
    this.lock = null;
    this.tookOver = false;
    this.preparing = false;
    this.ciFails = 0;
    this.ciNextAt = 0;
    this.errTail = '';
    this.startedAt = 0;
  }

  configured() { return isAgentDir(this.dir); }
  choose() { return { dir: this.dir, version: 'git' }; }
  state() { return { current: null, previous: null, bad: [], trial: null }; }
  saveState() {}

  start() {
    if (!this.configured()) throw new Error(`${this.dir} 不是 Awen 电脑端的源码目录`);
    this.stopped = false;
    this.spawn();
  }

  exitsLine(line) {
    try {
      fs.mkdirSync(this.localDir, { recursive: true });
      const f = path.join(this.localDir, 'agent-exits.log');
      try { if (fs.statSync(f).size > 1024 * 1024) fs.renameSync(f, f + '.1'); } catch {}
      fs.appendFileSync(f, `${stamp()} ${line}\r\n`);
    } catch {}
  }

  spawn() {
    clearTimeout(this.timers.restart);
    if (this.preparing || this.child || this.stopped) return;
    this.preparing = true;
    this.prepare().then(
      (ok) => {
        this.preparing = false;
        if (this.stopped || this.child) return;
        if (ok) this.forkAgent();
        else this.timers.restart = setTimeout(() => this.spawn(), this.t.lockRetry);
      },
      (err) => {
        this.preparing = false;
        this.log(`\n===== ${new Date().toISOString()} 启动前准备失败：${err.message} =====\n`);
        if (!this.stopped) this.timers.restart = setTimeout(() => this.spawn(), this.t.lockRetry);
      },
    );
  }

  /** 拿锁 / 接管、需要时 npm ci。返回 false：这次起不了（稍后再试） */
  async prepare() {
    if (IS_WIN && !this.lock) {
      let h = await holdMutex();
      if (!h.held && !this.stopped) {
        this.emit({ t: 'takeover', phase: 'start' });
        const r = this.o.takeover ? await this.o.takeover() : null;
        h = await holdMutex();
        this.emit({ t: 'takeover', phase: h.held ? 'done' : 'failed', ...(r || {}) });
      }
      if (!h.held) return false;
      if (this.stopped) { h.release(); return false; }
      this.lock = h;
      this.tookOver = true;
    } else if (!IS_WIN && !this.tookOver) {
      this.tookOver = true;
      if (this.o.takeover) {
        this.emit({ t: 'takeover', phase: 'start' });
        const r = await this.o.takeover();
        this.emit({ t: 'takeover', phase: 'done', ...(r || {}) });
      }
    }
    await this.npmCiIfNeeded();
    return true;
  }

  marker() { return path.join(this.localDir, 'npm-ci-pending'); }
  loader() { return path.join(this.dir, 'node_modules', 'tsx', 'dist', 'loader.mjs'); }

  npmCmd() {
    if (process.env.ERRAND_NPM) return process.env.ERRAND_NPM;
    const n = path.join(path.dirname(this.o.node || ''), IS_WIN ? 'npm.cmd' : 'npm');
    return fs.existsSync(n) ? n : IS_WIN ? 'npm.cmd' : 'npm';
  }

  npmCi(why) {
    const logf = path.join(this.localDir, 'npm-ci.log');
    try { if (fs.statSync(logf).size > 1024 * 1024) fs.renameSync(logf, logf + '.1'); } catch {}
    try { fs.appendFileSync(logf, `=== ${stamp()} npm ci (${why})\r\n`); } catch {}
    const cmd = this.npmCmd();
    return new Promise((resolve) => {
      const opts = { cwd: this.dir, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...(this.o.env || {}) } };
      const cb = (err, out, e) => {
        try { fs.appendFileSync(logf, String(out || '') + String(e || '')); } catch {}
        resolve(!err);
      };
      // .cmd 要经 cmd.exe 跑；路径里可能有空格（C:\Program Files\nodejs\npm.cmd）
      if (IS_WIN && /\.(cmd|bat)$/i.test(cmd)) execFile('cmd.exe', ['/d', '/s', '/c', `""${cmd}" ci --no-audit --no-fund"`], { ...opts, windowsVerbatimArguments: true }, cb);
      else execFile(cmd, ['ci', '--no-audit', '--no-fund'], opts, cb);
    });
  }

  /** 和 start.ps1 一样：依赖目录没了 / 有 npm-ci-pending 就先 npm ci；装不上按 update-from 退回更新前的版本再装；连续失败 3 次后 30 分钟才再试 */
  async npmCiIfNeeded() {
    const marker = this.marker();
    if (!fs.existsSync(this.loader()) && !fs.existsSync(marker)) {
      fs.mkdirSync(this.localDir, { recursive: true });
      fs.writeFileSync(marker, 'tsx-missing');
    }
    if (!fs.existsSync(marker) || Date.now() < this.ciNextAt) return;
    let why = 'marker';
    try { why = fs.readFileSync(marker, 'utf8').trim() || why; } catch {}
    let ok = await this.npmCi(why);
    if (!ok) {
      const from = (() => { try { return JSON.parse(fs.readFileSync(path.join(this.localDir, 'update-from'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } })();
      if (from && /^[0-9a-f]{40}$/.test(from.from || '')) {
        const r = await run('git', ['reset', '-q', '--keep', from.from], { cwd: path.dirname(this.dir), timeout: 120_000 });
        if (r.ok) {
          fs.writeFileSync(path.join(this.localDir, 'update-reverted'), JSON.stringify({ from: from.from, to: from.to, at: Date.now(), reason: 'npm_ci' }));
          try { fs.rmSync(path.join(this.localDir, 'update-from'), { force: true }); } catch {}
          ok = await this.npmCi(`${why}-revert`);
        }
      }
    }
    this.exitsLine(`npm-ci why=${why} ok=${ok ? 'True' : 'False'} (app)`);
    if (ok) {
      try { fs.rmSync(marker, { force: true }); } catch {}
      this.ciFails = 0;
      this.ciNextAt = 0;
    } else if (++this.ciFails >= 3) {
      this.ciNextAt = Date.now() + this.t.ciRetry;
    }
  }

  forkAgent() {
    const env = {
      ...process.env,
      ...(this.o.env || {}),
      ERRAND_APP_HOST: '1',
      // 和新版 start.ps1 循环同样的约定：一键更新依赖变了在 Windows 上留 npm-ci-pending，退出后由这里装
      ERRAND_LOOP: '2',
      ERRAND_MANAGED: IS_WIN ? 'windows' : 'launchd',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ERRAND_PACKAGED;
    this.log(`\n===== ${new Date().toISOString()} 桌面 App 启动 Awen 电脑端（源码 ${this.dir}，${this.o.node}）=====\n`);
    let child;
    try {
      child = fork(path.join(this.dir, 'src', 'index.ts'), [], {
        execPath: this.o.node,
        execArgv: ['--import', pathToFileURL(this.loader()).href],
        cwd: this.dir,
        env,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });
    } catch (err) {
      this.log(`启动失败：${err.message}\n`);
      this.timers.restart = setTimeout(() => this.spawn(), this.t.lockRetry);
      return;
    }
    this.child = child;
    this.running = { version: 'git', dir: this.dir };
    this.status = null;
    this.errTail = '';
    this.startedAt = Date.now();
    try { fs.writeFileSync(path.join(this.localDir, 'agent.pid'), String(child.pid)); } catch {}
    child.stdout.on('data', (d) => this.log(String(d)));
    child.stderr.on('data', (d) => { const s = String(d); this.errTail = (this.errTail + s).slice(-64 * 1024); this.log(s); });
    child.on('message', (m) => this.onMessage(m));
    child.on('exit', (code, sig) => this.onExit(child, code, sig));
    child.on('error', (err) => this.log(`Awen 电脑端出错：${err.message}\n`));
    this.emit({ t: 'started', version: 'git', pid: child.pid });
  }

  onExit(child, code, sig) {
    if (this.child === child) {
      const secs = Math.round((Date.now() - this.startedAt) / 1000);
      // 缺包崩溃（依赖被删、没装全）：下一圈启动前 npm ci
      const t = this.errTail;
      const missing = code !== 0 && (/Cannot find package/.test(t) || (/ERR_MODULE_NOT_FOUND|Cannot find module/.test(t) && /node_modules/.test(t)));
      if (missing && !fs.existsSync(this.marker())) { try { fs.writeFileSync(this.marker(), 'missing-package'); } catch {} }
      this.exitsLine(`exit pid=${child.pid} code=${code} ran=${secs}s app${sig ? ` sig=${sig}` : ''}${missing ? ' missing-package' : ''}`);
      try { fs.rmSync(path.join(this.localDir, 'handed-over'), { force: true }); } catch {}
    }
    super.onExit(child, code, sig);
  }

  stop(options) {
    return super.stop(options).finally(() => {
      if (this.lock) { this.lock.release(); this.lock = null; }
    });
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

module.exports = { GitAgentHost, discover, stopStandalone, holdMutex, findNode, isAgentDir, agentDirFrom, specFromPlist, classify, listProcs };
