// worktree 池：工人的工作目录不再每次从头 git worktree add（Unity 大工程要 1–6 分钟），而是复用按项目留着的空闲 worktree。
//
// - 池子在 <数据目录>/wtpool/<项目>/<id>，和 wt/ 同一块盘：领取 / 回收都是 git worktree move（改名，瞬间完成）。
//   不放进 wt/<项目>/：回收扫描（reclaim.ts）、磁盘计数（diskmonitor.ts）、Unity 按目录名认会话都只看 wt/。
// - 状态就是目录本身：<id>（可领取）、<id>.filling（正在准备 / 正在回收，不能领）、<id>.json（建立时间、上次用、占用大小）、
//   <id>.lock（领取 / 删除时的锁，open 'wx' 原子创建：两个人同时领只有一个拿得到）。
// - 池里的 worktree 一律是游离 HEAD、不占任何分支，也不对应会话；领到后一定 checkout -B 到会话分支，核对“在分支上、提交对、干净”才交出去。
// - 领取：prepareWorkspace 新建 / 重建 worktree 时先试池子，失败就退回老的 git worktree add（见 workspace.ts）。
//   领到的目录被 move 到会话固定的路径（worktreePath），Claude 的会话记录、电脑端重启后的接续都照旧按这个路径找。
// - 回收：归档清理（cleanupWorktree）和自动回收（reclaim.ts）在原有安全判断之后，干净、没有进程占着的目录放回池子，不删。
//   有没提交的改动的一律不回收（照旧存快照 / 保留）；分支处理照旧（回收前先 detach，把分支让出来）。
// - 清理：reset --hard + git clean -ffdx -e <保留的缓存目录>：未跟踪文件和被忽略文件都清掉，只留白名单（默认 Library、node_modules）。
// - 预热：只给“新建一次很慢”的项目（上次 worktree add ≥ slowSec 秒，或跟踪文件 ≥ slowFiles 个）在后台补到 prewarm 个；
//   Mac 上用 cp -c（APFS clonefile，写时复制，不额外占盘）从主目录克隆缓存目录（Library 等），主目录 Unity 开着时不克隆；
//   不支持写时复制的盘（Windows 等）不克隆，不会真复制 50GB。
// - 预热让着内存（wtpoolmem.ts）：可用内存不宽裕不建，途中快见底就停；整台电脑同一时间只预热一个（跨进程靠 wtpool/prewarm.lock），赶不上的不排队，等下次检查。
// - 上限：每个项目空闲条目 ≤ maxIdle、总占用 ≤ maxGB（按实占统计，见 wtsize.ts：和主目录共享的克隆块不算，克隆后改写变大的部分算）、闲置超过 maxIdleDays 删掉；
//   磁盘低于预警线时先清池子（diskmonitor.ts）。
// - 总开关 enabled=false（或环境变量 ERRAND_WT_POOL=0）：不领、不回收、不预热，行为和以前完全一样。
// 每次领取 / 回收 / 预热 / 删除都写进 <数据目录>/logs/worktree-pool.log。

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectConfig } from './config';
import { awenHome } from './datahome';
import { isMigrating } from './datamove';
import { worktreeSpaceProblem } from './diskguard';
import { worktreeFitProblem } from './wtspace';
import { gitRun, type GitRunOpts } from './git';
import { removeExternalLinks } from './worktreelinks';
import { measureDir } from './wtsize';
import { memPaused, pauseForMem, prewarmMemProblem, watchPrewarmMem } from './wtpoolmem';

// ---------------- 配置 ----------------

export interface PoolProjectConfig {
  enabled?: boolean;
  /** 预热几个空闲 worktree（默认 1；0 不预热，回收照常） */
  prewarm?: number;
  /** 空闲 worktree 最多留几个（默认 2） */
  maxIdle?: number;
  /** 闲置多少天删掉（默认 7） */
  maxIdleDays?: number;
  /** 池子总占用上限（GB，默认 150；按 du 实际占用算） */
  maxGB?: number;
  /** 清理时保留的被忽略缓存目录（git clean 的 -e 规则，默认 Library、node_modules） */
  keep?: string[];
  /** 预热时用写时复制从主目录克隆缓存目录（只在支持的 Mac 盘上；默认 true） */
  cloneCaches?: boolean;
  /** 新建一次超过几秒算慢项目（默认 20） */
  slowSec?: number;
  /** 没量过时：跟踪文件超过几个算慢项目（默认 20000） */
  slowFiles?: number;
}

/** config.json 里的 "worktreePool"：全局默认 + 按项目 id 覆盖 */
export interface PoolConfig extends PoolProjectConfig {
  projects?: Record<string, PoolProjectConfig>;
}

export interface PoolSettings {
  enabled: boolean;
  prewarm: number;
  maxIdle: number;
  maxIdleMs: number;
  maxBytes: number;
  keep: string[];
  cloneCaches: boolean;
  slowMs: number;
  slowFiles: number;
}

const DEFAULTS: PoolSettings = {
  enabled: true,
  prewarm: 1,
  maxIdle: 2,
  maxIdleMs: 7 * 86_400_000,
  maxBytes: 150 * 1024 ** 3,
  keep: ['Library', 'node_modules'],
  cloneCaches: true,
  slowMs: 20_000,
  slowFiles: 20_000,
};

const num = (v: unknown, min = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : undefined);

function merge(base: PoolSettings, c: PoolProjectConfig | undefined): PoolSettings {
  if (!c || typeof c !== 'object') return base;
  const keep = Array.isArray(c.keep) ? c.keep.map(String).filter(validKeep) : undefined;
  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : base.enabled,
    prewarm: Math.floor(num(c.prewarm) ?? base.prewarm),
    maxIdle: Math.floor(num(c.maxIdle) ?? base.maxIdle),
    maxIdleMs: num(c.maxIdleDays) != null ? c.maxIdleDays! * 86_400_000 : base.maxIdleMs,
    maxBytes: num(c.maxGB) != null ? c.maxGB! * 1024 ** 3 : base.maxBytes,
    keep: keep ?? base.keep,
    cloneCaches: typeof c.cloneCaches === 'boolean' ? c.cloneCaches : base.cloneCaches,
    slowMs: num(c.slowSec) != null ? c.slowSec! * 1000 : base.slowMs,
    slowFiles: Math.floor(num(c.slowFiles) ?? base.slowFiles),
  };
}

/** 保留目录规则：git clean -e 的一条，不能是空的、不能带 .. 或控制字符 */
export function validKeep(s: string): boolean {
  const t = s.trim();
  return !!t && t.length <= 100 && !/[\x00-\x1f]/.test(t) && !t.split(/[\\/]/).includes('..') && !t.startsWith('!');
}

let cfg: PoolConfig | undefined;
let envOff = false;

/** 合并默认值、config.json；环境变量 ERRAND_WT_POOL=0 关掉整个池子（优先） */
export function setPoolConfig(c: PoolConfig | undefined, env: NodeJS.ProcessEnv = process.env) {
  cfg = c;
  envOff = /^(0|false|off|no)$/i.test(String(env.ERRAND_WT_POOL ?? ''));
}

export function poolSettings(projectId: string): PoolSettings {
  const s = merge(merge(DEFAULTS, cfg), cfg?.projects?.[projectId]);
  return envOff ? { ...s, enabled: false } : s;
}

// ---------------- 目录与状态 ----------------

const safeSeg = (s: string, n: number) => s.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, n) || '_';
export const poolRoot = (project: ProjectConfig) => path.join(awenHome(), 'wtpool', safeSeg(project.id, 24));

const ID_RE = /^[0-9a-f]{8}$/;
const FILLING = '.filling';

interface EntryMeta {
  createdAt: number;
  lastUsedAt: number;
  /** 实占（字节，和主目录共享的克隆块不算，见 wtsize.ts）、共享部分和统计时间 */
  bytes?: number;
  shared?: number;
  sizedAt?: number;
  from?: string;
  /** 有没有克隆 / 带着缓存目录 */
  caches?: string[];
}

export interface PoolEntry {
  id: string;
  dir: string;
  meta: EntryMeta;
}

const metaFile = (root: string, id: string) => path.join(root, `${id}.json`);
const lockFile = (root: string, id: string) => path.join(root, `${id}.lock`);

function readMeta(root: string, id: string): EntryMeta {
  try {
    const m = JSON.parse(fs.readFileSync(metaFile(root, id), 'utf8'));
    if (m && typeof m.createdAt === 'number') return m;
  } catch {}
  let t = Date.now();
  try {
    const st = fs.statSync(path.join(root, id));
    t = Math.round(st.birthtimeMs || st.mtimeMs);
  } catch {}
  return { createdAt: t, lastUsedAt: t };
}

function writeMeta(root: string, id: string, m: EntryMeta) {
  try {
    fs.writeFileSync(metaFile(root, id), JSON.stringify(m));
  } catch {}
}

/** 可领取的条目（不含正在准备的 .filling），按上次用过从新到旧 */
export function listEntries(project: ProjectConfig): PoolEntry[] {
  const root = poolRoot(project);
  let names: string[] = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => d.name);
  } catch {}
  return names
    .map((id) => ({ id, dir: path.join(root, id), meta: readMeta(root, id) }))
    .sort((a, b) => b.meta.lastUsedAt - a.meta.lastUsedAt);
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** 原子拿锁（open 'wx'）；锁的主人进程没了或锁超过 2 小时算过期，清掉重拿。拿到返回释放函数 */
export function tryLock(root: string, id: string): (() => void) | undefined {
  const f = lockFile(root, id);
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(f, 'wx');
      fs.writeSync(fd, `${process.pid} ${Date.now()}\n`);
      fs.closeSync(fd);
      return () => fs.rmSync(f, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return undefined;
      let stale = false;
      try {
        const [pid, at] = fs.readFileSync(f, 'utf8').trim().split(/\s+/).map(Number);
        // 写到一半断电 / 磁盘满会留下空锁：没有有效的 pid 和时间，过了几秒还这样就算过期（别抢正在写的）
        stale = pid > 0 && at > 0 ? !pidAlive(pid) || Date.now() - at > 2 * 3600_000 : Date.now() - fs.statSync(f).mtimeMs > 10_000;
      } catch {
        stale = true;
      }
      if (!stale) return undefined;
      fs.rmSync(f, { force: true });
    }
  }
  return undefined;
}

// ---------------- 日志 ----------------

export const poolLogFile = () => path.join(awenHome(), 'logs', 'worktree-pool.log');
function log(entry: Record<string, unknown>) {
  try {
    fs.mkdirSync(path.dirname(poolLogFile()), { recursive: true });
    fs.appendFileSync(poolLogFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}

async function tryGit(cwd: string, args: string[], opts?: GitRunOpts): Promise<string | null> {
  try {
    return (await gitRun(cwd, args, undefined, opts)).trim();
  } catch {
    return null;
  }
}

// ---------------- 慢项目判断 ----------------

const statsFile = (project: ProjectConfig) => path.join(poolRoot(project), '.stats.json');
interface Stats {
  addMs?: number;
  files?: number;
  filesAt?: number;
}
function readStats(project: ProjectConfig): Stats {
  try {
    return JSON.parse(fs.readFileSync(statsFile(project), 'utf8')) ?? {};
  } catch {
    return {};
  }
}
function writeStats(project: ProjectConfig, s: Stats) {
  try {
    fs.mkdirSync(poolRoot(project), { recursive: true });
    fs.writeFileSync(statsFile(project), JSON.stringify(s));
  } catch {}
}

/** 记下这次完整新建 worktree 用了多久（workspace.ts 的老流程调） */
export function recordAddTime(project: ProjectConfig, ms: number) {
  writeStats(project, { ...readStats(project), addMs: Math.round(ms) });
}

/** 新建一次慢的项目才值得用池子：量过就按量的，没量过按跟踪文件数（一天数一次） */
export async function isSlowProject(project: ProjectConfig): Promise<boolean> {
  const s = poolSettings(project.id);
  const st = readStats(project);
  if (st.addMs != null) return st.addMs >= s.slowMs;
  let files = st.files;
  if (files == null || Date.now() - (st.filesAt ?? 0) > 86_400_000) {
    const out = await tryGit(project.path, ['ls-files', '-z'], { timeoutMs: 60_000 });
    if (out == null) return false;
    files = out ? out.split('\0').filter(Boolean).length : 0;
    writeStats(project, { ...st, files, filesAt: Date.now() });
  }
  return files >= s.slowFiles;
}

// ---------------- 清理与核对 ----------------

/** 清掉未提交的改动、未跟踪文件、被忽略文件，只留白名单里的缓存目录 */
export async function cleanTree(dir: string, keep: string[], opts?: GitRunOpts) {
  await gitRun(dir, ['reset', '-q', '--hard'], undefined, opts);
  const ex = keep.filter(validKeep).flatMap((k) => ['-e', k]);
  await gitRun(dir, ['clean', '-ffdxq', ...ex], undefined, opts);
}

/** 在会话分支上（不是游离 HEAD）、提交对、没有改动：三项都满足返回 undefined，否则返回原因 */
export async function verifyClaim(dir: string, branch: string, commit: string): Promise<string | undefined> {
  const cur = await tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (cur !== branch) return `不在分支 ${branch} 上（${cur || '游离 HEAD'}）`;
  const head = await tryGit(dir, ['rev-parse', 'HEAD']);
  if (head !== commit) return `提交不对（${head?.slice(0, 9)}，应该是 ${commit.slice(0, 9)}）`;
  const st = await tryGit(dir, ['status', '--porcelain', '--untracked-files=all']);
  if (st == null) return '读不到 git 状态';
  if (st) return `有 ${st.split('\n').length} 处残留改动`;
  return undefined;
}

/** 分支被哪个 worktree 检出着（没有返回 undefined） */
async function branchHolder(main: string, branch: string): Promise<string | undefined> {
  const list = await tryGit(main, ['worktree', 'list', '--porcelain']);
  let wt = '';
  for (const line of (list ?? '').split('\n')) {
    if (line.startsWith('worktree ')) wt = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return wt;
  }
  return undefined;
}

// ---------------- 领取 ----------------

/** 每个项目一把进程内的锁：领取、回收、预热收尾、清理互不打架（跨进程靠 .lock 文件和 move 的原子性） */
const mutex = new Map<string, Promise<unknown>>();
function withProject<T>(project: ProjectConfig, fn: () => Promise<T>): Promise<T> {
  const prev = mutex.get(project.id) ?? Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  mutex.set(project.id, p.catch(() => {}));
  return p;
}

export interface ClaimTarget {
  /** 会话分支 */
  branch: string;
  /** 分支要落在的提交（已解析成完整哈希） */
  commit: string;
  /** 分支本来就有（按分支重建）：直接检出分支，按检出时分支的最新提交核对，不改分支指向 */
  existing?: boolean;
}

/** 会话分支被池里的目录占着（回收到一半被中断的 .filling）：让它 detach，把分支让出来。池里的东西没有用户数据 */
export async function releasePoolBranch(project: ProjectConfig, branch: string): Promise<void> {
  const holder = await branchHolder(project.path, branch);
  if (!holder) return;
  const rel = path.relative(fs.realpathSync.native(poolRoot(project)), (() => { try { return fs.realpathSync.native(holder); } catch { return holder; } })());
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
  if ((await tryGit(holder, ['checkout', '-q', '--detach'])) != null) log({ action: 'released_branch', project: project.id, branch, holder });
}

export interface ClaimResult {
  /** 领到并切好了 */
  ok: boolean;
  /** 没领到的原因（池子空、分支被占……）；ok 为 false 且 moved 为 true 时，目录已经移到会话路径，调用方要清理 */
  reason?: string;
  moved?: boolean;
  ms?: number;
}

/** 池里有没有可领取的条目（预判，用来决定时间线上说什么） */
export function hasIdle(project: ProjectConfig): boolean {
  return poolSettings(project.id).enabled && listEntries(project).length > 0;
}

/**
 * 从池子里领一个 worktree 放到 dir（会话的固定路径），切到 target.branch@target.commit、清干净、核对。
 * 领不到（池子空 / 分支被别的 worktree 占着）返回 ok:false、moved:false，什么都没动；
 * 已经移过来但后面失败返回 ok:false、moved:true，调用方负责清理 dir 再走老流程。
 */
export async function claimPooled(project: ProjectConfig, dir: string, target: ClaimTarget, opts: { signal?: AbortSignal } = {}): Promise<ClaimResult> {
  const s = poolSettings(project.id);
  if (!s.enabled) return { ok: false, reason: '池子关着' };
  const t0 = Date.now();
  const main = project.path;
  // 同一分支已被别的 worktree 检出：不领（git 也不允许），退回老流程按原样报错（池里残留占着的先让出来）
  if (fs.existsSync(poolRoot(project))) await releasePoolBranch(project, target.branch).catch(() => {});
  const holder = await branchHolder(main, target.branch);
  if (holder) return { ok: false, reason: `分支 ${target.branch} 已被 ${holder} 检出` };
  const root = poolRoot(project);
  const picked = await withProject(project, async () => {
    const list = listEntries(project).sort((a, b) => (b.meta.caches?.length ?? 0) - (a.meta.caches?.length ?? 0) || b.meta.lastUsedAt - a.meta.lastUsedAt);
    for (const e of list) {
      const release = tryLock(root, e.id);
      if (!release) continue;
      try {
        if (!fs.existsSync(e.dir)) continue;
        // move 是原子改名：另一个电脑端进程抢先移走了，这里就失败，换下一个
        const moved = await tryGit(main, ['-c', 'core.longpaths=true', 'worktree', 'move', e.dir, dir]);
        if (moved == null) {
          log({ action: 'claim_skip', project: project.id, entry: e.id, reason: 'worktree move 失败' });
          // 不是登记过的 worktree（被 prune 了之类）：这个条目没用了，删掉
          if (fs.existsSync(e.dir) && (await tryGit(e.dir, ['rev-parse', '--is-inside-work-tree'])) !== 'true') dropDir(main, e.dir);
          continue;
        }
        fs.rmSync(metaFile(root, e.id), { force: true });
        return e;
      } finally {
        release();
      }
    }
    return undefined;
  });
  if (!picked) return { ok: false, reason: '池子里没有空闲的' };
  try {
    opts.signal?.throwIfAborted();
    const g: GitRunOpts = { signal: opts.signal, timeoutMs: 15 * 60_000 };
    // 落在具名分支上，绝不留游离 HEAD：新分支用 -B 建在 target.commit；已有的分支直接检出（不改它指向哪）
    let commit = target.commit;
    if (target.existing) {
      await gitRun(dir, ['checkout', '-q', '-f', target.branch], undefined, g);
      commit = (await gitRun(dir, ['rev-parse', `refs/heads/${target.branch}`])).trim();
    } else await gitRun(dir, ['checkout', '-q', '-f', '-B', target.branch, target.commit], undefined, g);
    await cleanTree(dir, s.keep, g);
    const bad = await verifyClaim(dir, target.branch, commit);
    if (bad) throw new Error(`复用后核对没通过：${bad}`);
    const ms = Date.now() - t0;
    log({ action: 'claimed', project: project.id, entry: picked.id, dir, branch: target.branch, commit: target.commit, ms });
    console.log(`[wtpool] 复用 ${picked.id} → ${dir}（${target.branch}，${ms}ms）`);
    return { ok: true, moved: true, ms };
  } catch (err) {
    const reason = (err as Error).message;
    log({ action: 'claim_failed', project: project.id, entry: picked.id, dir, branch: target.branch, error: reason });
    console.warn(`[wtpool] 复用失败，改为新建：${reason}`);
    return { ok: false, moved: true, reason };
  }
}

// ---------------- 回收 ----------------

/** 有没有进程占着这个目录：Unity 的 -projectPath 在里面，或者进程的当前目录在里面（Mac / Linux 用 lsof） */
export type Occupied = (dir: string) => Promise<string | undefined>;

const under = (p: string, root: string) => {
  const ci = process.platform !== 'linux';
  const rel = path.relative(ci ? root.toLowerCase() : root, ci ? p.toLowerCase() : p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export const defaultOccupied: Occupied = async (dir) => {
  let real = dir;
  try {
    real = fs.realpathSync.native(dir);
  } catch {}
  const { listUnityProcs } = await import('./unityguard');
  for (const u of await listUnityProcs().catch(() => [])) if (u.projectPath && (under(u.projectPath, dir) || under(u.projectPath, real))) return `Unity（pid ${u.pid}）开着这个目录`;
  if (process.platform === 'win32') return undefined; // Windows 上被占用的文件改名会失败，move 自己就拦住了
  const out = await new Promise<string>((resolve) =>
    execFile(fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof', ['-w', '-d', 'cwd', '-Fpn'], { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (_e, stdout) => resolve(String(stdout ?? ''))),
  );
  let pid = '';
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    else if (line.startsWith('n') && (under(line.slice(1), dir) || under(line.slice(1), real)) && Number(pid) !== process.pid) return `进程 ${pid} 在这个目录里`;
  }
  return undefined;
};

let occupied: Occupied = defaultOccupied;
/** 测试用：换掉占用检查 */
export function setOccupiedCheck(fn: Occupied | undefined) {
  occupied = fn ?? defaultOccupied;
}

/** 池子现在的条目数和占用（含正在准备的） */
function poolUsage(project: ProjectConfig): { idle: number; filling: number; bytes: number; sharedBytes: number; lastUsedAt?: number } {
  const root = poolRoot(project);
  let filling = 0;
  try {
    filling = fs.readdirSync(root).filter((n) => n.endsWith(FILLING)).length;
  } catch {}
  const list = listEntries(project);
  return {
    idle: list.length,
    filling,
    bytes: list.reduce((a, e) => a + (e.meta.bytes ?? 0), 0),
    sharedBytes: list.reduce((a, e) => a + (e.meta.shared ?? 0), 0),
    ...(list[0] ? { lastUsedAt: list[0].meta.lastUsedAt } : {}),
  };
}

const newId = () => crypto.randomBytes(4).toString('hex');

/**
 * 把会话的 worktree 放回池子（代替删除）。只在：池子开着、是慢项目、没有任何未提交的改动（含未跟踪文件）、
 * 没有进程占着、池子没满时回收。返回 true 表示 dir 已经不在了（放回池子，或回收途中失败已删掉）；
 * false 表示没动 dir，调用方照旧删除 / 保留。分支不动（先 detach 把分支让出来）。
 */
export async function recycleWorktree(project: ProjectConfig, dir: string, why: string): Promise<boolean> {
  const s = poolSettings(project.id);
  if (!s.enabled || !fs.existsSync(dir)) return false;
  if (!(await isSlowProject(project))) return false;
  // 磁盘紧张时要的是腾空间，不放回池子（否则刚清空的池子又被填满）
  const space = worktreeSpaceProblem(dir);
  if (space) return skip(project, dir, '磁盘快写满了，直接删');
  const main = project.path;
  const st = await tryGit(dir, ['status', '--porcelain', '--untracked-files=normal']);
  if (st == null || st) return skip(project, dir, st == null ? '读不到 git 状态' : '有没提交的改动');
  const occ = await occupied(dir);
  if (occ) return skip(project, dir, occ);
  const root = poolRoot(project);
  // 项目锁里只做：查上限、拿条目锁、整个移走（改名，瞬间）；清理在锁外做，不挡别的工人领取
  const got = await withProject(project, async () => {
    const u = poolUsage(project);
    if (u.idle + u.filling >= s.maxIdle) return skip(project, dir, `池子满了（${s.maxIdle} 个）`);
    if (u.bytes >= s.maxBytes) return skip(project, dir, '池子占用超过上限');
    const id = newId();
    const filling = path.join(root, id + FILLING);
    fs.mkdirSync(root, { recursive: true });
    const release = tryLock(root, id);
    if (!release) return skip(project, dir, '拿不到锁');
    removeExternalLinks(dir);
    // 先整个移走：会话目录马上消失（之后中断，留下的是 .filling，下次维护时删掉；
    // 它要是还占着会话分支，继续聊时 releasePoolBranch 会先让出来，分支还在，照旧按分支重建）
    if ((await tryGit(main, ['-c', 'core.longpaths=true', 'worktree', 'move', dir, filling])) == null) {
      release();
      return skip(project, dir, 'worktree move 失败（可能有程序占着文件）');
    }
    return { id, filling, release };
  });
  if (!got) return false;
  const { id, filling, release } = got;
  try {
    // 移走之后再查一次：查完到移走之间要是又有人写了东西，原样移回去，照旧走删除 / 快照流程，不清掉
    const again = await tryGit(filling, ['status', '--porcelain', '--untracked-files=normal']);
    if (again == null || again) {
      if ((await tryGit(main, ['-c', 'core.longpaths=true', 'worktree', 'move', filling, dir])) != null) return skip(project, dir, '移走后发现有改动，已移回');
      throw new Error(`移走后发现有改动，移回失败（留在 ${filling}）`);
    }
    await gitRun(filling, ['checkout', '-q', '--detach']);
    await cleanTree(filling, s.keep, { timeoutMs: 15 * 60_000 });
    const final = path.join(root, id);
    await gitRun(main, ['-c', 'core.longpaths=true', 'worktree', 'move', filling, final]);
    const now = Date.now();
    writeMeta(root, id, { createdAt: now, lastUsedAt: now, from: path.basename(dir), caches: s.keep.filter((k) => fs.existsSync(path.join(final, k))) });
    log({ action: 'recycled', project: project.id, entry: id, from: dir, why });
    console.log(`[wtpool] ${dir} 放回池子（${id}）`);
    void sizeEntry(project, id);
  } catch (err) {
    const msg = (err as Error).message;
    log({ action: 'recycle_failed', project: project.id, from: dir, error: msg });
    // 有改动又移不回去的不删（留给人看）；其余是干净的，删掉
    if (!/移回失败/.test(msg)) void dropDir(main, filling);
  } finally {
    release();
  }
  return true;
}

function skip(project: ProjectConfig, dir: string, reason: string): false {
  log({ action: 'recycle_skip', project: project.id, dir, reason });
  return false;
}

// ---------------- 删除 / 清理 ----------------

/** 删一个池目录（池里的东西没有用户数据：已经核实过干净，可以 --force）；后台跑，不阻塞 */
function dropDir(main: string, dir: string): Promise<void> {
  return (async () => {
    try {
      if (fs.existsSync(dir)) removeExternalLinks(dir);
      // 检出途中被杀掉的 git 会留着“正在初始化”的锁，不解开的话 remove / prune 都跳过它，登记一直留在用户的仓库里
      await tryGit(main, ['worktree', 'unlock', dir]);
      if ((await tryGit(main, ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', dir])) == null && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (err) {
      console.warn(`[wtpool] 删除 ${dir} 失败：${(err as Error).message}`);
    }
    await tryGit(main, ['worktree', 'prune']);
  })();
}

/** 删一个空闲条目：锁住、改名成墓碑（不再能被领取）这一步在项目锁里做，真正删目录（大工程要一分钟）在锁外，不挡领取 */
async function dropEntry(project: ProjectConfig, e: PoolEntry, reason: string): Promise<boolean> {
  const root = poolRoot(project);
  const tomb = await withProject(project, async () => {
    const release = tryLock(root, e.id);
    if (!release) return undefined;
    try {
      if (!fs.existsSync(e.dir)) return undefined;
      const t = path.join(root, `${e.id}.dropping`);
      const moved = await tryGit(project.path, ['-c', 'core.longpaths=true', 'worktree', 'move', e.dir, t]);
      fs.rmSync(metaFile(root, e.id), { force: true });
      return moved == null ? e.dir : t;
    } finally {
      release();
    }
  });
  if (!tomb) return false;
  await dropDir(project.path, tomb);
  log({ action: 'dropped', project: project.id, entry: e.id, reason });
  return true;
}

/** du 统计的逻辑占用（Mac / Linux 用 du -sk；Windows 逐个文件加）；APFS 克隆的文件按完整大小算。池子上限改用 wtsize.ts 的实占，这里只留给迁移等要算“搬过去要多大”的地方 */
export async function dirBytes(dir: string): Promise<number> {
  if (process.platform !== 'win32') {
    const out = await new Promise<string>((resolve) =>
      execFile('du', ['-sk', dir], { timeout: 10 * 60_000 }, (_e, stdout) => resolve(String(stdout ?? ''))),
    );
    const k = Number(/^(\d+)/.exec(out)?.[1]);
    if (Number.isFinite(k)) return k * 1024;
  }
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let items: fs.Dirent[] = [];
    try {
      items = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) stack.push(p);
      else if (it.isFile())
        try {
          total += (await fs.promises.stat(p)).size;
        } catch {}
    }
  }
  return total;
}

async function sizeEntry(project: ProjectConfig, id: string) {
  const root = poolRoot(project);
  const dir = path.join(root, id);
  if (!fs.existsSync(dir)) return;
  // 按实占算（wtsize.ts）：从主目录克隆来、没改过的缓存文件和主目录共享，删了不腾空间，不计入池子上限
  const r = await measureDir(dir, { main: project.path, shareDirs: poolSettings(project.id).keep, deadline: Date.now() + 10 * 60_000 });
  if (!fs.existsSync(dir)) return;
  writeMeta(root, id, { ...readMeta(root, id), bytes: r.bytes, shared: r.shared, sizedAt: Date.now() });
}

/** 正在后台预热的项目（.filling 是它的，不当残留删） */
const warming = new Set<string>();
const warmingAborts = new Map<string, AbortController>();
const warmingTasks = new Set<Promise<unknown>>();

/** 中止所有正在进行的后台预热并等它们清理完（数据目录迁移前调用，避免复制中途 wtpool 被改写） */
export async function stopPrewarms(): Promise<void> {
  for (const ac of warmingAborts.values()) ac.abort(new Error('正在迁移数据目录'));
  if (warmingTasks.size) await Promise.allSettled([...warmingTasks]);
}

/**
 * 清理池子：上次没准备完的 .filling、过期的锁、闲置太久的、超过个数 / 占用上限的（从最旧的删）；
 * critical（磁盘快写满）时整个池子清空。返回删掉几个。
 */
export async function trimPool(project: ProjectConfig, o: { critical?: boolean; resize?: boolean } = {}): Promise<number> {
  const s = poolSettings(project.id);
  const root = poolRoot(project);
  if (!fs.existsSync(root)) return 0;
  let n = 0;
  {
    for (const name of fs.readdirSync(root)) {
      if (!name.endsWith(FILLING) && !name.endsWith('.dropping')) continue;
      const id = name.replace(/\.(filling|dropping)$/, '');
      // 正在准备 / 回收的条目拿着锁；拿得到锁说明是上次没做完的残留
      const release = tryLock(root, id);
      if (!release) continue;
      try {
        await dropDir(project.path, path.join(root, name));
        fs.rmSync(metaFile(root, id), { force: true });
        log({ action: 'dropped', project: project.id, entry: name, reason: '上次没准备完' });
        n++;
      } finally {
        release();
      }
    }
  }
  const list = listEntries(project); // 新 → 旧
  if (o.resize) {
    for (const e of list)
      if (!e.meta.sizedAt || Date.now() - e.meta.sizedAt > 3600_000) {
        await sizeEntry(project, e.id);
        e.meta = readMeta(root, e.id);
      }
  }
  const drop: [PoolEntry, string][] = [];
  let bytes = 0;
  let kept = 0;
  for (const e of list) {
    const reason = !s.enabled
      ? '池子已关闭'
      : o.critical
        ? '磁盘快写满了'
        : Date.now() - e.meta.lastUsedAt > s.maxIdleMs
          ? '闲置太久'
          : kept >= s.maxIdle
            ? `超过 ${s.maxIdle} 个`
            : bytes + (e.meta.bytes ?? 0) > s.maxBytes
              ? '超过占用上限'
              : '';
    if (reason) drop.push([e, reason]);
    else {
      kept++;
      bytes += e.meta.bytes ?? 0;
    }
  }
  for (const [e, why] of drop) if (await dropEntry(project, e, why)) n++;
  return n;
}

// ---------------- 预热 ----------------

export type UnityOnMain = (mainPath: string) => Promise<boolean>;
const defaultUnityOnMain: UnityOnMain = async (main) => {
  const { listUnityProcs } = await import('./unityguard');
  return (await listUnityProcs().catch(() => [])).some((u) => u.projectPath && under(u.projectPath, main) && under(main, u.projectPath));
};
let unityOnMain: UnityOnMain = defaultUnityOnMain;
export function setUnityOnMainCheck(fn: UnityOnMain | undefined) {
  unityOnMain = fn ?? defaultUnityOnMain;
}

/** 能不能写时复制：只在 Mac（APFS clonefile），而且源和目标在同一块盘 */
export function canClone(src: string, dstDir: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    return fs.statSync(src).dev === fs.statSync(dstDir).dev;
  } catch {
    return false;
  }
}

/** 把主目录里的缓存目录（Library 等）用 cp -c 克隆进 dir；主目录 Unity 开着时不克隆（免得拷到写了一半的缓存）。返回克隆了哪些 */
export async function cloneCaches(project: ProjectConfig, dir: string, keep: string[], signal?: AbortSignal): Promise<string[]> {
  const done: string[] = [];
  const names = keep.filter((k) => validKeep(k) && !/[*?[\\/]/.test(k));
  const todo = names.filter((k) => fs.existsSync(path.join(project.path, k)) && fs.statSync(path.join(project.path, k)).isDirectory() && !fs.existsSync(path.join(dir, k)));
  if (!todo.length) return done;
  if (await unityOnMain(project.path)) {
    log({ action: 'clone_skip', project: project.id, reason: '主目录的 Unity 开着' });
    return done;
  }
  for (const k of todo) {
    if (signal?.aborted) break;
    const src = path.join(project.path, k);
    const dst = path.join(dir, k);
    if (!canClone(src, dir)) {
      log({ action: 'clone_skip', project: project.id, dir: k, reason: '这块盘不支持写时复制' });
      continue;
    }
    const ok = await new Promise<boolean>((resolve) => execFile('cp', ['-c', '-R', src, dst], { timeout: 30 * 60_000, signal }, (err) => resolve(!err)));
    if (ok) done.push(k);
    else {
      fs.rmSync(dst, { recursive: true, force: true });
      log({ action: 'clone_failed', project: project.id, dir: k });
    }
  }
  return done;
}

/** 后台补齐预热条目（整台电脑同一时间只跑一个，已经有在跑的就不跑、不排队）；返回补了几个 */
export async function prewarm(project: ProjectConfig): Promise<number> {
  const s = poolSettings(project.id);
  if (project.chat || !s.enabled || s.prewarm <= 0 || warming.size || isMigrating()) return 0;
  // 会话可能跑在别的进程里（sessionhost），光看本进程的 warming 不够，再拿一把整机的锁
  const base = path.dirname(poolRoot(project));
  try {
    fs.mkdirSync(base, { recursive: true });
  } catch {}
  const releaseAll = tryLock(base, 'prewarm');
  if (!releaseAll) return 0;
  warming.add(project.id);
  const ac = new AbortController();
  warmingAborts.set(project.id, ac);
  const run = (async () => {
    let made = 0;
    try {
      if (!(await isSlowProject(project))) return 0;
      const root = poolRoot(project);
      for (;;) {
        if (isMigrating() || ac.signal.aborted) break;
        const u = poolUsage(project);
        if (u.idle + u.filling >= Math.min(s.prewarm, s.maxIdle) || u.bytes >= s.maxBytes) break;
        fs.mkdirSync(root, { recursive: true });
        if (worktreeSpaceProblem(root)) break;
        if (memPaused(base)) break;
        const tight = await prewarmMemProblem();
        if (tight) {
          log({ action: 'prewarm_skipped', project: project.id, reason: tight });
          break;
        }
        // 预热的也按这次要检出的大小估算，放不下就不建（不为预热去回收别的）
        const fit = await worktreeFitProblem(project.path, root, 'HEAD', { signal: ac.signal });
        if (fit) {
          log({ action: 'prewarm_skipped', project: project.id, reason: fit });
          break;
        }
        if (isMigrating() || ac.signal.aborted) break;
        const id = newId();
        const filling = path.join(root, id + FILLING);
        const t0 = Date.now();
        const release = tryLock(root, id);
        if (!release) break;
        let low = '';
        const unwatch = watchPrewarmMem((why) => {
          low = why;
          ac.abort(new Error(why));
        });
        try {
          await gitRun(project.path, ['-c', 'core.longpaths=true', 'worktree', 'add', '--detach', filling, 'HEAD'], undefined, { timeoutMs: 45 * 60_000, signal: ac.signal });
          if (isMigrating() || ac.signal.aborted) throw new Error(low || '正在迁移数据目录');
          const caches = s.cloneCaches ? await cloneCaches(project, filling, s.keep, ac.signal) : [];
          if (isMigrating() || ac.signal.aborted) throw new Error(low || '正在迁移数据目录');
          await withProject(project, () => gitRun(project.path, ['-c', 'core.longpaths=true', 'worktree', 'move', filling, path.join(root, id)], undefined, { signal: ac.signal }));
          unwatch();
          const now = Date.now();
          writeMeta(root, id, { createdAt: now, lastUsedAt: now, from: 'prewarm', caches });
          log({ action: 'prewarmed', project: project.id, entry: id, ms: now - t0, caches });
          console.log(`[wtpool] ${project.name} 预热好一个工作目录（${Math.round((now - t0) / 1000)}s${caches.length ? `，克隆了 ${caches.join('、')}` : ''}）`);
          made++;
          await sizeEntry(project, id);
        } catch (err) {
          unwatch();
          if (low) {
            pauseForMem(base);
            console.log(`[wtpool] ${project.name} 预热停下：${low}`);
          }
          log({ action: low ? 'prewarm_stopped' : 'prewarm_failed', project: project.id, error: (err as Error).message });
          if (!ac.signal.aborted) console.warn(`[wtpool] 预热失败：${(err as Error).message}`);
          await dropDir(project.path, filling);
          break;
        } finally {
          unwatch();
          release();
        }
      }
    } finally {
      releaseAll();
      warming.delete(project.id);
      warmingAborts.delete(project.id);
    }
    return made;
  })();
  warmingTasks.add(run);
  return run.finally(() => warmingTasks.delete(run));
}

/** 领取后在后台补一个（不等） */
export function schedulePrewarm(project: ProjectConfig) {
  if (project.chat || !poolSettings(project.id).enabled || isMigrating()) return;
  setTimeout(() => void prewarm(project).catch(() => {}), 2000).unref?.();
}

/** 定期维护（diskmonitor 每次检查调）：磁盘快写满就清空池子；否则清理过期 / 超限的，再补预热 */
let ticking = false;
export async function poolTick(projects: ProjectConfig[], level: 'ok' | 'warn' | 'critical') {
  if (isMigrating()) return;
  // 上一次还没跑完（du 大目录慢）就不叠着跑；磁盘快写满时照样跑（只删，不统计大小）
  if (ticking && level !== 'critical') return;
  ticking = true;
  try {
    for (const p of projects) {
      if (p.chat || isMigrating()) continue;
      try {
        await trimPool(p, { critical: level === 'critical', resize: level !== 'critical' });
      } catch (err) {
        console.warn(`[wtpool] 维护 ${p.name} 失败：${(err as Error).message}`);
      }
    }
    // 一个一个来（不等它们做完）：整机同时只预热一个，一起触发的话排在后面的项目永远轮不到
    if (level === 'ok')
      void (async () => {
        for (const p of projects) if (!p.chat && !isMigrating()) await prewarm(p).catch(() => 0);
      })();
  } finally {
    ticking = false;
  }
}

/** 池子里每个项目的条目数和占用（上报用） */
export function poolCounts(projects: ProjectConfig[]) {
  return projects.filter((p) => !p.chat).map((p) => ({ projectId: p.id, ...poolUsage(p) })).filter((x) => x.idle + x.filling > 0);
}

/** 设置页“现在清空预备池”：每个项目的空闲条目都删掉（正在领取 / 准备的不动）。返回删掉几个 */
export async function clearPools(projects: ProjectConfig[]): Promise<number> {
  if (isMigrating()) throw new Error('正在迁移数据目录，请等迁完再操作');
  let n = 0;
  for (const p of projects) {
    if (p.chat) continue;
    try {
      n += await trimPool(p, { critical: true });
    } catch (err) {
      console.warn(`[wtpool] 清空 ${p.name} 失败：${(err as Error).message}`);
    }
  }
  return n;
}
