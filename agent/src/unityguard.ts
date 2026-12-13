// Unity 资源管理：不限个数、不设固定内存门槛，资源由系统自动管理。挂在 runner.ts 的 PreToolUse 钩子上（和分支保护一样）：
// - Bash 命令要启动 Unity 编辑器（含 -batchmode 命令行）时：只有整机内存真的快耗尽（低于 shared/resfloor.ts 的兜底线）才让命令先等着，
//   等之前先自动关掉空闲的 Unity 腾内存；内存回来就放行。不超时、不拒绝。
// - 同一个项目已经被工人开着的 Unity 占着（上次测完留着的）：同一个工人的、或者那个工人已经空闲，就先自动关掉旧的再启动（Unity 不能同时开同一个项目两次）；
//   别的工人正在用的，排队等它用完；用户自己开的不动，说明原因。
// - 工人测完的 Unity 不用马上关，留着给同一事项后面复用；工人这一轮结束后空闲超过 idleCloseMs（默认 15 分钟）没人用就自动关（sweep），
//   内存快耗尽时空闲的立刻关（reclaimIdle，memguard.ts 也会调）。只关 Awen 工人开的，从不关用户自己开的。
// 空闲时长可以在 config.json 的 "unity": { "idleCloseMinutes": 15 } 或环境变量 ERRAND_UNITY_IDLE_MIN 里改（环境变量优先）。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memFloorBytes } from '../../shared/resfloor';
import { awenHome } from './datahome';

const GB = 1024 ** 3;

/** config.json 里的 "unity"（可以不写）。以前的 maxConcurrent / minFreeMemGB / maxWaitMinutes 已经不用了 */
export interface UnityConfig {
  /** 工人开的 Unity 空闲多久（分钟，默认 15）没人用自动关 */
  idleCloseMinutes?: number;
}

export interface UnitySettings {
  idleCloseMs: number;
}

/** 合并默认值、config.json、环境变量（环境变量优先）；不合法的值（负数、非数字、0）忽略 */
export function unitySettings(cfg: UnityConfig | undefined, env: NodeJS.ProcessEnv = process.env): UnitySettings {
  for (const raw of [env.ERRAND_UNITY_IDLE_MIN, cfg?.idleCloseMinutes]) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return { idleCloseMs: n * 60_000 };
  }
  return { idleCloseMs: 15 * 60_000 };
}

export const fmtMem = (bytes: number) => `${(bytes / GB).toFixed(1)}GB`;

// ---------- 识别“要启动 Unity”的命令 ----------

/** 只是查看 / 结束进程、读文件的命令，不算启动 Unity */
const PASSIVE = new Set([
  'ps', 'pgrep', 'pkill', 'kill', 'killall', 'taskkill', 'grep', 'egrep', 'rg', 'ls', 'cat', 'head', 'tail', 'less',
  'echo', 'printf', 'find', 'which', 'where', 'file', 'stat', 'du', 'wc', 'sed', 'awk', 'tasklist', 'lsof', 'test', '[',
]);
/** 写在命令前面、本身不决定命令是什么的前缀 */
const PREFIX = new Set(['nohup', 'time', 'exec', 'sudo', 'env', 'command', 'caffeinate', 'stdbuf', 'nice']);

/** 命令第一个词是 Unity 编辑器本身 */
const UNITY_BIN = /(^|[\\/])(Unity\.app[\\/]Contents[\\/]MacOS[\\/]Unity|Editor[\\/]Unity(\.exe)?|Unity(\.exe)?|unity-editor)$/i;
const UNITY_FLAGS = /(^|\s)-(batchmode|projectPath|createProject)(\s|=|$)/i;

/** 这条 Bash 命令会不会启动 Unity 编辑器（含命令行 -batchmode）；看不出来的（脚本里间接调用）不拦。
 *  只看每段命令的第一个词（和 open 的参数）；引号里的字、heredoc 的内容不算（git commit -m "…Unity…"、写脚本文件不拦） */
export function isUnityLaunch(command: string): boolean {
  // heredoc 的内容去掉（cat > build.sh <<EOF … EOF）
  let cmd = command.replace(/<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?(\n\s*\2\s*(\n|$)|$)/g, '\n');
  // 引号里的字换成占位符，分段时不会被里面的 ; | && 切开；第一个词需要时再还原
  const quoted: string[] = [];
  cmd = cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (q) => `\u0000${quoted.push(q.slice(1, -1)) - 1}\u0000`);
  const restore = (w: string) => w.replace(/\u0000(\d+)\u0000/g, (_, i) => quoted[Number(i)]);
  for (const raw of cmd.split(/&&|\|\||[;|\n&()]/)) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    // 跳过环境变量赋值和 nohup / timeout 30 之类的前缀
    while (words.length) {
      const w = words[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || PREFIX.has(w) || w.startsWith('-')) words.shift();
      else if (w === 'timeout' || w === 'gtimeout') words.splice(0, 2);
      else break;
    }
    if (!words.length) continue;
    const first = restore(words[0]).replace(/\/+$/, '');
    const head = path.basename(first);
    if (PASSIVE.has(head)) continue;
    const rest = words.slice(1);
    if (head === 'open') {
      const args = rest.map(restore);
      const app = args.findIndex((a, i) => args[i - 1] === '-a' && /^Unity$/i.test(a));
      if (app >= 0 || args.some((a) => /Unity\.app$/i.test(a.replace(/\/+$/, '')))) return true;
      continue;
    }
    if (UNITY_BIN.test(first)) return true;
    // $UNITY -batchmode …：第一个词是变量时看参数（引号里的不算）
    if (/^\$\{?\w+\}?$/.test(first) && UNITY_FLAGS.test(rest.join(' '))) return true;
  }
  return false;
}

// ---------- 电脑上在跑的 Unity、可用内存 ----------

export interface UnityProc {
  pid: number;
  /** 命令行带 -batchmode（一次性命令，跑完自己退出：空闲回收不关它，免得关掉还在后台跑的构建） */
  batch?: boolean;
  /** -projectPath 后面的项目目录（没写就是 undefined） */
  projectPath?: string;
}

/** 从 `ps -axo pid=,command=` 的输出里挑出 Unity 编辑器主进程（不算 Hub、着色器编译器、AssetImportWorker 这些子进程） */
export function parseUnityProcs(psOut: string): UnityProc[] {
  const out: UnityProc[] = [];
  for (const line of psOut.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[2];
    if (!/Unity\.app\/Contents\/MacOS\/Unity(\s|$)|[\\/]Editor[\\/]Unity(\s|$)|Unity\.exe\b/i.test(cmd)) continue;
    if (/-name\s+AssetImportWorker|UnityShaderCompiler|Unity Hub|UnityPackageManager|UnityCrashHandler/i.test(cmd)) continue;
    // ps 里看不到引号：不带引号的路径取到下一个 -参数 为止（路径里可以有空格）
    const p = /-projectPath(?:\s+|=)("([^"]+)"|'([^']+)'|(.+?)(?=\s+-\w|$))/i.exec(cmd);
    out.push({ pid: Number(m[1]), projectPath: p ? (p[2] ?? p[3] ?? p[4]).trim() : undefined, ...(/(^|\s)-batchmode(\s|$)/i.test(cmd) ? { batch: true } : {}) });
  }
  return out;
}

/** 进程的当前目录（相对的 -projectPath 要按它算）；读不到返回 undefined */
function procCwd(pid: number): Promise<string | undefined> {
  if (process.platform === 'linux') {
    try {
      return Promise.resolve(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch {
      return Promise.resolve(undefined);
    }
  }
  return new Promise((resolve) => {
    execFile('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], { timeout: 5000 }, (err, stdout) =>
      resolve(err ? undefined : /^n(.+)$/m.exec(String(stdout))?.[1]),
    );
  });
}

/** 相对的 -projectPath 按进程当前目录换成绝对路径（读不到当前目录就当不知道是哪个项目） */
export async function resolveProjectPaths(procs: UnityProc[], cwdOf: (pid: number) => Promise<string | undefined> = procCwd): Promise<UnityProc[]> {
  return Promise.all(
    procs.map(async (p) => {
      if (!p.projectPath || path.isAbsolute(p.projectPath)) return p;
      const base = await cwdOf(p.pid);
      return { ...p, projectPath: base ? path.resolve(base, p.projectPath) : undefined };
    }),
  );
}

/** 电脑上在跑的 Unity 编辑器（读不到时返回空） */
export function listUnityProcs(): Promise<UnityProc[]> {
  return listRaw().then((procs) => resolveProjectPaths(procs));
}

function listRaw(): Promise<UnityProc[]> {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile(
        'powershell',
        ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='Unity.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"],
        { timeout: 15_000, windowsHide: true },
        (err, stdout) => resolve(err ? [] : parseUnityProcs(String(stdout))),
      );
    });
  }
  return new Promise((resolve) => {
    execFile('ps', ['-axww', '-o', 'pid=,command='], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? [] : parseUnityProcs(String(stdout))),
    );
  });
}

/** macOS 的 vm_stat：可用 = 空闲 + 非活跃 + 推测 + 可清除页（和“活动监视器”的可用内存接近） */
export function parseVmStat(out: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(out)?.[1]);
  if (!page) return undefined;
  const pages = (name: string) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
  return (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page;
}

/** Linux 的 /proc/meminfo：MemAvailable */
export function parseMemInfo(out: string): number | undefined {
  const kb = /MemAvailable:\s+(\d+)\s*kB/.exec(out)?.[1];
  return kb ? Number(kb) * 1024 : undefined;
}

/** 可用内存（字节）。os.freemem() 在 macOS 上只算完全空闲的页，偏小很多，所以 macOS / Linux 各自读系统数据 */
export function availableMemory(): Promise<number> {
  if (process.platform === 'darwin') {
    return new Promise((resolve) => {
      execFile('vm_stat', { timeout: 5000 }, (err, stdout) => resolve((!err && parseVmStat(String(stdout))) || os.freemem()));
    });
  }
  if (process.platform === 'linux') {
    try {
      return Promise.resolve(parseMemInfo(fs.readFileSync('/proc/meminfo', 'utf8')) ?? os.freemem());
    } catch {}
  }
  return Promise.resolve(os.freemem());
}


/** 启动命令里 -projectPath 指的项目（相对路径按 cwd 算；写成变量、看不出来的返回 undefined） */
export function launchProjectPath(command: string, cwd: string): string | undefined {
  const m = /-projectPath(?:\s+|=)(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/i.exec(command);
  const raw = m ? (m[1] ?? m[2] ?? m[3]) : undefined;
  if (!raw || raw.includes('$')) return undefined;
  const p = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
  return path.resolve(cwd, p);
}

// ---------- 启动前检查、空闲回收 ----------

const CASE_INSENSITIVE = process.platform === 'darwin' || process.platform === 'win32';
const norm = (p: string) => {
  const r = path.resolve(p).replace(/[\\/]+$/, '');
  return CASE_INSENSITIVE ? r.toLowerCase() : r;
};
const samePath = (a: string, b: string) => norm(a) === norm(b);
const isInside = (p: string, dir: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** 放行过的一次启动：按 -projectPath 在不在 cwd 里认进程是谁开的 */
interface Lease {
  /** 会话 id；电脑端重启后按 worktree 目录认回来的写成 `wt:<worktree 目录名>`（见 adopt） */
  sessionId: string;
  cwd: string;
  label: string;
  toolUseId?: string;
  at: number;
  /** 命令跑完的时间（还在跑就是 undefined） */
  doneAt?: number;
  /** 认出来是这次启动开的 Unity 进程 */
  pids: Set<number>;
  /** 放行时已经在跑的 Unity（肯定不是这次开的） */
  before: Set<number>;
  /** 电脑端重启后按 worktree 目录认回来的（不知道确切是哪个会话，按目录对） */
  adopted?: boolean;
}

export interface UnityDeps {
  listProcs: () => Promise<UnityProc[]>;
  availMem: () => Promise<number>;
  totalMem: () => number;
  settings: () => UnitySettings;
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** 关掉一个 Unity 进程（force：先礼后兵，过了一阵还没退出就强制结束） */
  kill: (pid: number, force?: boolean) => void;
  /** 这个会话现在在跑吗（没在跑的会话开着的 Unity 算空闲）；没接上时一律当在跑，不会误关。
   *  电脑端重启后认回来的进程按 `wt:<worktree 目录名>` 问 */
  isRunning: (sessionId: string) => boolean;
  /** 工人 worktree 的根目录（~/.errand/wt）：电脑端重启后，开在这里面的 Unity 认回成工人开的 */
  workerRoot: () => string | undefined;
}

export interface AcquireArgs {
  sessionId: string;
  cwd: string;
  /** 给人看的名字（worktree 分支名或目录名） */
  label: string;
  /** 要启动的 Unity 打开哪个项目（launchProjectPath 算出来的；看不出来就不写） */
  projectPath?: string;
  toolUseId?: string;
  signal?: AbortSignal;
  /** 排队状态变化时发给会话的提示 */
  notify: (text: string) => void;
}

/** 刚放行、进程还没出现的启动，多久内还认它开的进程（open -a 这种要过一会儿才有进程） */
const START_GRACE_MS = 90_000;
/** 命令一直没结束时，最多认多久 */
const RUNNING_LEASE_MAX_MS = 6 * 3600_000;
/** 发了退出信号多久还没退出就强制结束（编辑器可能弹“保存吗”卡住） */
const KILL_GRACE_MS = 30_000;
const POLL_MS = 5000;

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

function killProc(pid: number, force = false) {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true, timeout: 15_000 }, () => {});
    return;
  }
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch {}
}

export class UnityGate {
  private leases: Lease[] = [];
  /** 最近一次看到的 Unity 进程 */
  private seen = new Set<number>();
  /** 工人开的 Unity：从什么时候开始空闲（它的会话没在跑） */
  private idleSince = new Map<number, number>();
  /** 正在关的 Unity：pid → 发退出信号的时间（还没退出前照样算工人的，等它退出；太久就强制结束） */
  private closing = new Map<number, { at: number; forced?: boolean }>();
  private deps: UnityDeps;

  constructor(deps: Partial<UnityDeps> = {}) {
    this.deps = {
      listProcs: listUnityProcs,
      availMem: availableMemory,
      totalMem: () => os.totalmem(),
      settings: () => unitySettings(undefined),
      now: Date.now,
      sleep: defaultSleep,
      kill: killProc,
      isRunning: () => true,
      workerRoot: () => path.join(awenHome(), 'wt'),
      ...deps,
    };
  }

  /** 电脑端启动后第一次看到的 Unity 进程：只有它们可能是重启前工人开的（之后新出现、又没有放行记录认领的，都算用户的） */
  private startup?: Set<number>;

  private async list(): Promise<UnityProc[]> {
    const procs = await this.deps.listProcs();
    this.startup ??= new Set(procs.map((p) => p.pid));
    return procs;
  }

  /** main.ts 接上“会话在不在跑” */
  bindRunning(fn: (sessionId: string) => boolean) {
    this.deps.isRunning = fn;
  }

  /** 进程是哪次启动开的：认过的按 pid；没认过的，只认给还在启动期 / 命令还在跑的放行记录（projectPath 在它的 cwd 里，多个取最近的），
   *  免得早就跑完的记录把用户后来自己开的 Unity 认成工人的；都对不上但开在工人 worktree 里的，认回成那个 worktree 的（电脑端重启过） */
  private ownerOf(p: UnityProc, now: number): Lease | undefined {
    const known = this.leases.find((l) => l.pids.has(p.pid));
    if (known || !p.projectPath) return known;
    let best: Lease | undefined;
    for (const l of this.leases) {
      if (this.pending(l, now) && !l.before.has(p.pid) && isInside(p.projectPath, l.cwd) && (!best || l.at > best.at)) best = l;
    }
    best ??= this.adopt(p, now);
    best?.pids.add(p.pid);
    return best;
  }

  /** 电脑端启动时就开在 ~/.errand/wt/<项目>/<会话目录> 里的 Unity：重启前工人开的（只认 worktree 里的，用户自己的项目目录不算） */
  private adopt(p: UnityProc, now: number): Lease | undefined {
    const root = this.deps.workerRoot();
    // 只认电脑端启动时就已经开着的（重启前工人留下的）；之后用户自己在 worktree 里打开的不认，免得被当成空闲的关掉
    if (!root || !p.projectPath || !this.startup?.has(p.pid) || !isInside(p.projectPath, root)) return undefined;
    const [proj, dir] = path.relative(root, p.projectPath).split(/[\\/]/);
    if (!proj || !dir) return undefined;
    const cwd = path.join(root, proj, dir);
    const hit = this.leases.find((l) => samePath(l.cwd, cwd) && !this.pending(l, now));
    if (hit) return hit;
    const l: Lease = { sessionId: `wt:${dir}`, cwd, label: dir, at: now - START_GRACE_MS, doneAt: now, pids: new Set(), before: new Set(), adopted: true };
    this.leases.push(l);
    return l;
  }

  /** 这次启动还在认进程吗（进程还没认出来的情况下） */
  private pending(l: Lease, now: number): boolean {
    if (now - l.at < START_GRACE_MS) return true;
    return l.doneAt === undefined && now - l.at < RUNNING_LEASE_MAX_MS;
  }

  /** 已经没了的进程从记录里去掉（免得 pid 被系统复用后，把用户新开的 Unity 认成工人的） */
  private syncAlive(procs: UnityProc[]) {
    const alive = new Set(procs.map((p) => p.pid));
    for (const l of this.leases) for (const pid of l.pids) if (!alive.has(pid)) l.pids.delete(pid);
    for (const pid of this.closing.keys()) if (!alive.has(pid)) this.closing.delete(pid);
    for (const pid of this.idleSince.keys()) if (!alive.has(pid)) this.idleSince.delete(pid);
  }

  /** 过期的放行记录清掉（进程也没了的） */
  private prune(now: number, procs: UnityProc[]) {
    this.syncAlive(procs);
    const alive = new Set(procs.map((p) => this.ownerOf(p, now)).filter(Boolean));
    this.leases = this.leases.filter((l) => alive.has(l) || this.pending(l, now));
  }

  /** 这个放行记录是不是这个会话的（重启后认回来的按 worktree 目录对，对上了就认领） */
  private mine(l: Lease, a: AcquireArgs): boolean {
    if (l.sessionId === a.sessionId) return true;
    if (l.adopted && samePath(l.cwd, a.cwd)) {
      Object.assign(l, { sessionId: a.sessionId, label: a.label, adopted: false });
      return true;
    }
    return false;
  }

  private describe(p: UnityProc, l: Lease) {
    return `工人「${l.label}」的 Unity（${p.projectPath ? `${path.basename(p.projectPath)}，` : ''}pid ${p.pid}）`;
  }

  /** 发退出信号；还没退出前照样算这个工人的（见 closing） */
  private close(p: UnityProc) {
    if (this.closing.has(p.pid)) return;
    this.deps.kill(p.pid);
    this.closing.set(p.pid, { at: this.deps.now() });
    this.idleSince.delete(p.pid);
  }

  /** 发了退出信号太久还没退出的（编辑器弹窗卡住），强制结束 */
  private escalate(now: number) {
    for (const [pid, c] of this.closing) {
      if (c.forced || now - c.at < KILL_GRACE_MS) continue;
      this.deps.kill(pid, true);
      c.forced = true;
    }
  }

  /** 工人开的、会话已经没在跑的 Unity（按空闲时间从早到晚），顺带更新空闲起点。-batchmode 的一次性命令、正在关的不算 */
  private idle(procs: UnityProc[], now: number): { p: UnityProc; l: Lease; since: number }[] {
    const out: { p: UnityProc; l: Lease; since: number }[] = [];
    for (const p of procs) {
      const l = this.ownerOf(p, now);
      if (!l || p.batch || this.closing.has(p.pid)) continue;
      if (this.deps.isRunning(l.sessionId)) {
        this.idleSince.delete(p.pid);
        continue;
      }
      const since = this.idleSince.get(p.pid) ?? now;
      this.idleSince.set(p.pid, since);
      out.push({ p, l, since });
    }
    return out.sort((a, b) => a.since - b.since);
  }

  /** 定期调（main.ts 每分钟）：工人开的 Unity 空闲超过 idleCloseMs 就关掉。返回关掉的说明 */
  async sweep(): Promise<string[]> {
    const now = this.deps.now();
    const procs = await this.list();
    this.syncAlive(procs);
    this.escalate(now);
    const limit = this.deps.settings().idleCloseMs;
    const closed: string[] = [];
    for (const x of this.idle(procs, now)) {
      if (now - x.since < limit) continue;
      closed.push(this.describe(x.p, x.l));
      this.close(x.p);
    }
    this.prune(now, procs);
    if (closed.length) console.log(`[unity] 空闲超过 ${Math.round(limit / 60_000)} 分钟，自动关掉：${closed.join('、')}`);
    return closed;
  }

  /** 内存快耗尽：工人开的空闲 Unity 立刻全关（不等空闲时长）。返回关掉的说明 */
  async reclaimIdle(why = '内存快耗尽'): Promise<string[]> {
    const now = this.deps.now();
    const procs = await this.list();
    this.syncAlive(procs);
    this.escalate(now);
    const closed: string[] = [];
    for (const x of this.idle(procs, now)) {
      closed.push(this.describe(x.p, x.l));
      this.close(x.p);
    }
    if (closed.length) console.log(`[unity] ${why}，自动关掉空闲的：${closed.join('、')}`);
    return closed;
  }

  /**
   * 启动 Unity 前检查。返回 undefined 表示可以启动；返回字符串是不能启动的原因（会话停了、同一个项目被用户自己开着）。
   * 内存快耗尽 / 同一个项目被别的工人正用着 / 旧的还在退出时排队等，不超时。
   */
  async acquire(a: AcquireArgs): Promise<string | undefined> {
    let lastMsg = '';
    let waited = false;
    for (;;) {
      if (a.signal?.aborted) return '会话已停止，没有启动 Unity';
      const now = this.deps.now();
      const procs = await this.list();
      this.seen = new Set(procs.map((p) => p.pid));
      this.syncAlive(procs);
      this.escalate(now);
      let msg = '';
      // 1. 同一个项目已经开着 Unity：自己的 / 空闲的先关掉（测完留着复用的那个），别的工人在用就等，用户开的不动
      if (a.projectPath) {
        let closing = false;
        for (const p of procs) {
          if (!p.projectPath || !samePath(p.projectPath, a.projectPath)) continue;
          const l = this.ownerOf(p, now);
          if (!l) {
            return (
              `这个项目（${a.projectPath}）的 Unity 是用户自己开着的（pid ${p.pid}），同一个项目不能同时开两个 Unity，系统不会关用户开的。` +
              `换个方式验证（比如在你自己的 worktree 里跑），或者用 report_status 的 waiting 说明在等用户关掉它`
            );
          }
          if (this.closing.has(p.pid)) closing = true; // 已经在关：等它退出
          else if (this.mine(l, a) || !this.deps.isRunning(l.sessionId)) {
            a.notify(`${this.describe(p, l)}还开着（上次用完留着的），同一个项目不能同时开两个，系统先关掉它再启动`);
            this.close(p);
            closing = true;
          } else msg = `Unity 排队中：项目 ${path.basename(a.projectPath)} 正被${this.describe(p, l)}用着，它用完后自动启动`;
        }
        if (closing && !msg) {
          waited = true;
          await this.deps.sleep(POLL_MS, a.signal); // 等旧进程退出（太久会强制结束）
          continue;
        }
      }
      // 2. 内存真的快耗尽：先关空闲的 Unity，还不够就等
      if (!msg) {
        const floor = memFloorBytes(this.deps.totalMem());
        const mem = await this.deps.availMem();
        if (mem < floor) {
          const freed = await this.reclaimIdle('要启动 Unity 但内存快耗尽');
          if (freed.length) {
            a.notify(`内存快耗尽，系统自动关掉了空闲的 ${freed.join('、')}`);
            waited = true;
            await this.deps.sleep(POLL_MS, a.signal);
            continue;
          }
          msg = `Unity 排队中：这台电脑可用内存只剩 ${fmtMem(mem)}（快耗尽了，兜底线 ${fmtMem(floor)}），内存回来后自动启动，不用处理`;
        }
      }
      if (!msg) {
        if (waited) a.notify('Unity 可以启动了，开始启动');
        return this.grant(a);
      }
      // 只在排队原因变了的时候提示（不刷屏）
      const key = msg.replace(/\d+(\.\d+)?GB/g, '');
      if (key !== lastMsg) {
        a.notify(msg);
        lastMsg = key;
      }
      waited = true;
      await this.deps.sleep(POLL_MS, a.signal);
    }
  }

  private grant(a: AcquireArgs): undefined {
    this.leases.push({ sessionId: a.sessionId, cwd: path.resolve(a.cwd), label: a.label, toolUseId: a.toolUseId, at: this.deps.now(), pids: new Set(), before: new Set(this.seen) });
    return undefined;
  }

  /** 启动 Unity 的那条命令跑完了（PostToolUse） */
  toolDone(toolUseId: string | undefined) {
    if (!toolUseId) return;
    const now = this.deps.now();
    for (const l of this.leases) if (l.toolUseId === toolUseId && l.doneAt === undefined) l.doneAt = now;
  }

  /** 认出来是工人开的 Unity 进程：pid → 会话（整机内存保护统计各工人占用用，见 memguard.ts） */
  owners(): Map<number, { sessionId: string; label: string }> {
    const out = new Map<number, { sessionId: string; label: string }>();
    for (const l of this.leases) for (const pid of l.pids) out.set(pid, { sessionId: l.sessionId, label: l.label });
    return out;
  }

  /** 这一轮结束：命令都算跑完；返回这个会话开着没关的 Unity（从现在起算空闲，到时自动关） */
  async sessionEnded(sessionId: string): Promise<UnityProc[]> {
    const now = this.deps.now();
    const mine = this.leases.filter((l) => l.sessionId === sessionId);
    if (!mine.length) return [];
    const procs = await this.list();
    this.syncAlive(procs);
    const left = procs.filter((p) => this.ownerOf(p, now)?.sessionId === sessionId && !this.closing.has(p.pid));
    for (const l of mine) {
      l.doneAt ??= now;
      l.at = Math.min(l.at, now - START_GRACE_MS); // 一轮结束了，不再按“刚启动”认新进程
    }
    for (const p of left) this.idleSince.set(p.pid, now);
    this.prune(now, procs);
    return left;
  }
}

let settings: UnitySettings = unitySettings(undefined);
export function setUnitySettings(s: UnitySettings) {
  settings = s;
}
export const getUnitySettings = () => settings;

/** 这台电脑上所有工人共用的一个 */
export const unityGate = new UnityGate({ settings: getUnitySettings });

/** 写进工人系统提示的规矩 */
export const UNITY_NOTE = `- 用 Unity（编辑器或 -batchmode 命令行）时：资源由系统自动管理，不用自己数开了几个 Unity、查内存 / 磁盘，也不用反复重试——内存真的快耗尽时启动命令会自动排队，内存回来自动启动。
  测完的 Unity 可以留着，同一事项后面接着用；同一个项目再启动时系统会先自动关掉你留着的那个。空闲一段时间没人用、或者内存紧时系统自动关。一次性的 -batchmode 命令照常加 -quit，-projectPath 写绝对路径。不要关别人（其他工人、用户）开的 Unity。
`;

/** 这个工作目录是不是 Unity 项目：自己或下一层子目录里有 ProjectSettings/ProjectVersion.txt（仓库里 Unity 工程常放在 Client/ 之类的子目录） */
export function isUnityProject(cwd: string): boolean {
  const has = (d: string) => fs.existsSync(path.join(d, 'ProjectSettings', 'ProjectVersion.txt'));
  try {
    if (has(cwd)) return true;
    return fs
      .readdirSync(cwd, { withFileTypes: true })
      .some((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && has(path.join(cwd, e.name)));
  } catch {
    return false;
  }
}

/** 工人系统提示里的 Unity 规矩：只给 Unity 项目，别的项目不带这段（真正的启动检查在启动 Unity 时照常生效） */
export const unityNote = (cwd: string) => (isUnityProject(cwd) ? UNITY_NOTE : '');
