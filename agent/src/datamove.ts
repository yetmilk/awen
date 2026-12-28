// 数据目录（工人的 worktree、worktree 池、secrets 等）：查看、迁移到别的盘、清理检出失败留下的半成品 worktree。
// 电脑端内置，Windows / Mac 都能用（不靠 move-data-dir.ps1）。接口类型见 shared/datadir.ts；接线在 main.ts（relay）和 localipc.ts（桌面 App）。
//
// 迁移：预检（目标能写、不嵌套、没有同名的东西、空间够）→ 等在干活的工人停下（新工人先排队，迁移完自动接着做）→ 清半成品 →
// 复制（同一块盘直接改名）→ 逐个文件核对大小、数量 → git worktree repair 把各项目的 worktree 登记指到新位置 →
// 复制 Claude 会话记录（按工作目录存，路径变了要跟着复制，工人才能接着原会话）→ 切换配置 → 删旧目录。
// 切换配置之前任何一步失败：删掉新位置复制的东西、worktree 登记指回原位置，数据目录不变（rolledBack）。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DataDirMigrateResult, DataDirProgress, DataDirScope, DataDirWorker, DataDirStatus, DataVolume, MigratePhase, WorktreeCleanupResult } from '../../shared/datadir';
import type { ProjectConfig } from './config';
import { awenHome, prevDataDirs } from './datahome';
import { gitRun } from './git';
import { creatingMarker, creatingNow, safeSeg } from './workspace';
import { removeExternalLinks } from './worktreelinks';
import { removeDirHard } from './dirlock';
import { pathTails } from './pathtails';

const GB = 1024 ** 3;
const fmtGB = (b: number) => `${(b / GB).toFixed(b < 10 * GB ? 1 : 0)}GB`;

// ---------------- 盘 ----------------

/** 某个路径所在盘的剩余 / 总空间（路径还不存在就看最近的已存在的上级） */
export function spaceOf(p: string): { free: number; total: number } | undefined {
  let d = path.resolve(p);
  for (;;) {
    try {
      const s = fs.statfsSync(d);
      return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    } catch (err) {
      const up = path.dirname(d);
      const code = (err as NodeJS.ErrnoException).code;
      if (up === d || (code !== 'ENOENT' && code !== 'ENOTDIR')) return undefined;
      d = up;
    }
  }
}

/** 最近的已存在的上级（含自己） */
function existingBase(p: string): string {
  let d = path.resolve(p);
  while (!fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return d;
}

function winDisks(): Promise<{ DeviceID: string; DriveType: number; FreeSpace: number; Size: number; VolumeName: string }[] | undefined> {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = 'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FreeSpace,Size,VolumeName | ConvertTo-Json -Compress';
  return new Promise((resolve) =>
    execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 15_000, windowsHide: true }, (err, out) => {
      if (err) return resolve(undefined);
      try {
        const v = JSON.parse(String(out || '').trim() || '[]');
        resolve(Array.isArray(v) ? v : [v]);
      } catch {
        resolve(undefined);
      }
    }),
  );
}

const DRIVE_KIND: Record<number, DataVolume['kind']> = { 2: 'removable', 3: 'local', 4: 'network' };

/** 各盘剩余空间：Windows 各盘符（不含光驱），Mac 是 / 和 /Volumes 下的卷，Linux 只看 / */
export async function listVolumes(current = awenHome(), platform = process.platform): Promise<DataVolume[]> {
  const out: DataVolume[] = [];
  if (platform === 'win32') {
    const sys = String(process.env.SystemDrive || 'C:').toUpperCase();
    const rows = await winDisks();
    if (rows?.length) {
      for (const r of rows) {
        if (!r || !/^[A-Z]:$/i.test(r.DeviceID) || r.DriveType === 5) continue;
        const id = r.DeviceID.toUpperCase();
        const sp = r.FreeSpace == null ? spaceOf(id + '\\') : { free: Number(r.FreeSpace), total: Number(r.Size) || 0 };
        if (!sp) continue;
        out.push({ path: id + '\\', label: r.VolumeName || '', freeBytes: sp.free, totalBytes: sp.total, kind: DRIVE_KIND[r.DriveType] ?? 'other', system: id === sys });
      }
    } else {
      for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const sp = spaceOf(`${c}:\\`);
        if (sp?.total) out.push({ path: `${c}:\\`, label: '', freeBytes: sp.free, totalBytes: sp.total, kind: 'local', system: `${c}:` === sys });
      }
    }
  } else {
    const rootSp = spaceOf('/');
    if (rootSp) out.push({ path: '/', label: platform === 'darwin' ? '系统盘' : '', freeBytes: rootSp.free, totalBytes: rootSp.total, kind: 'local', system: true });
    if (platform === 'darwin') {
      let names: string[] = [];
      try {
        names = fs.readdirSync('/Volumes');
      } catch {}
      for (const n of names) {
        const p = path.join('/Volumes', n);
        try {
          if (fs.realpathSync(p) === '/') continue; // 指回系统盘的链接
        } catch {
          continue;
        }
        const sp = spaceOf(p);
        if (sp?.total) out.push({ path: p, label: n, freeBytes: sp.free, totalBytes: sp.total, kind: 'removable', system: false });
      }
    }
  }
  // 当前数据目录在哪块盘：取最长匹配的盘根
  const cur = path.resolve(current).toLowerCase();
  let best: DataVolume | undefined;
  for (const v of out) {
    const root = v.path.toLowerCase();
    if ((cur === root.replace(/[\\/]$/, '') || cur.startsWith(root.endsWith(path.sep) ? root : root + path.sep) || root === '/') && (!best || v.path.length > best.path.length)) best = v;
  }
  if (best) best.current = true;
  return out;
}

// ---------------- 大小 ----------------

interface Tally {
  files: number;
  bytes: number;
}

/** 数文件、加大小（不跟进链接：junction / 符号链接本身算 1 个、0 字节） */
export async function tally(p: string, skip?: (p: string) => boolean): Promise<Tally> {
  const t: Tally = { files: 0, bytes: 0 };
  let st: fs.Stats;
  try {
    st = await fsp.lstat(p);
  } catch {
    return t;
  }
  if (!st.isDirectory()) {
    t.files++;
    if (st.isFile()) t.bytes += st.size;
    return t;
  }
  const stack = [p];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const q = path.join(d, e.name);
      if (skip?.(q)) continue;
      if (e.isDirectory()) stack.push(q);
      else {
        t.files++;
        if (e.isFile()) {
          try {
            t.bytes += (await fsp.lstat(q)).size;
          } catch {}
        }
      }
    }
  }
  return t;
}

// ---------------- 状态 ----------------

let migrating = false;
let migratePending = false;
export const setMigratePending = (v: boolean) => {
  migratePending = v;
};
export const isMigrating = () => migrating || migratePending;

/** 不能迁移的原因（数据目录被环境变量写死：重启后还会回到旧目录） */
export function migrateBlocker(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ERRAND_PACKAGED === '1') return undefined; // 安装包版：桌面 App 管数据目录（迁移完通知 App 记下）
  if (env.ERRAND_HOME && env.ERRAND_HOME_SRC !== 'config')
    return `数据目录是用环境变量 ERRAND_HOME 指定的（${env.ERRAND_HOME}），这里改了重启后还会回到它：请先去掉这个环境变量，改用 config.json 的 dataDir`;
  return undefined;
}

export async function dataDirStatus(o: { runningWorkers: number; sizes?: boolean; projects?: ProjectConfig[]; platform?: NodeJS.Platform }): Promise<DataDirStatus> {
  const dataDir = awenHome();
  const worktreeDir = path.join(dataDir, 'wt');
  const sizes = o.sizes !== false;
  const [data, wt, volumes, tails] = await Promise.all([sizes ? tally(dataDir) : null, sizes ? tally(worktreeDir) : null, listVolumes(dataDir), pathTails(o.projects ?? [], o.platform).catch(() => undefined)]);
  const why = migrateBlocker();
  return {
    dataDir,
    worktreeDir,
    dataBytes: data ? data.bytes : null,
    worktreeBytes: wt ? wt.bytes : null,
    volumes,
    runningWorkers: o.runningWorkers,
    prevDataDirs: prevDataDirs(),
    canMigrate: !why,
    ...(why ? { why } : {}),
    migrating,
    ...(tails?.length ? { pathTails: tails } : {}),
  };
}

// ---------------- 半成品 worktree 清理 ----------------

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** creating 标记里记的：`<时间> <会话 id | pool> [<分支> new|existing]` */
function readMarker(file: string): { branch?: string; isNew: boolean } {
  try {
    const parts = fs.readFileSync(file, 'utf8').trim().split(/\s+/);
    return { branch: parts[2] || undefined, isNew: parts[3] === 'new' };
  } catch {
    return { isNew: false };
  }
}

/** 已登记的 worktree 路径（git worktree list） */
async function registeredWorktrees(main: string): Promise<Set<string>> {
  const out = (await tryGit(main, ['worktree', 'list', '--porcelain'])) ?? '';
  const set = new Set<string>();
  for (const line of out.split('\n')) if (line.startsWith('worktree ')) set.add(norm(line.slice(9)));
  return set;
}

const norm = (p: string) => {
  let r = path.resolve(p);
  try {
    r = fs.realpathSync.native(r);
  } catch {}
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

async function removeDir(dir: string) {
  removeExternalLinks(dir); // 不顺着 junction 删到外面去
  // Windows 上杀毒软件 / 索引服务短暂拿着刚碰过的文件很常见（EBUSY / EPERM）：多等几次
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** 预备池条目的锁是否仍被活进程拿着（未过期） */
function poolLockActive(lockFile: string): boolean {
  if (!fs.existsSync(lockFile)) return false;
  try {
    const [pid, at] = fs.readFileSync(lockFile, 'utf8').trim().split(/\s+/).map(Number);
    return Number.isFinite(pid) && pidAlive(pid) && Number.isFinite(at) && Date.now() - at <= 2 * 3600_000;
  } catch {
    return false;
  }
}

/**
 * 清理半成品 worktree（检出失败 / 中断留下的）：各项目 git worktree prune；数据目录 wt/<项目>/ 下
 * 有 .creating 标记（建到一半）的目录、以及没登记也没有 .git 的残留目录删掉，这次新建的分支还没有提交的一起删；
 * wtpool/<项目>/ 下没有活进程锁着的 .filling / .dropping（预热或回收中途失败的残留）一并清掉。
 * 正在建的（creatingNow）、busy 返回 true 的不动。
 */
export async function cleanupHalfWorktrees(
  projects: ProjectConfig[],
  o: { roots?: string[]; busy?: (dir: string) => boolean; /** 测试用：换掉找进程 / 删目录 */ hard?: import('./dirlock').RemoveHardOpts } = {},
): Promise<WorktreeCleanupResult> {
  const res: WorktreeCleanupResult = { removed: 0, freedBytes: 0, paths: [] };
  const gitProjects = projects.filter((p) => !p.chat && fs.existsSync(path.join(p.path, '.git')));
  const bySeg = new Map(gitProjects.map((p) => [safeSeg(p.id, 24), p]));
  for (const p of gitProjects) await tryGit(p.path, ['worktree', 'prune']);
  const roots = o.roots ?? [awenHome(), ...prevDataDirs()];
  for (const root of roots) {
    const wt = path.join(root, 'wt');
    let segs: fs.Dirent[] = [];
    try {
      segs = fs.readdirSync(wt, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {}
    for (const seg of segs) {
      const pdir = path.join(wt, seg.name);
      const project = bySeg.get(seg.name);
      const registered = project ? await registeredWorktrees(project.path) : new Set<string>();
      let names: string[] = [];
      try {
        names = fs.readdirSync(pdir);
      } catch {
        continue;
      }
      // 候选：有标记的（目录可能已经没了，只剩标记）+ 没有 .git 的目录
      const cands = new Set<string>();
      for (const n of names) {
        const m = /^\.(.+)\.creating$/.exec(n);
        if (m) cands.add(m[1]);
        else if (!n.startsWith('.')) {
          const d = path.join(pdir, n);
          try {
            if (fs.statSync(d).isDirectory() && !fs.existsSync(path.join(d, '.git')) && !registered.has(norm(d))) cands.add(n);
          } catch {}
        }
      }
      for (const n of cands) {
        const dir = path.join(pdir, n);
        if (creatingNow.has(dir) || o.busy?.(dir)) continue;
        const marker = creatingMarker(dir);
        const info = fs.existsSync(marker) ? readMarker(marker) : { isNew: false as boolean, branch: undefined as string | undefined };
        const exists = fs.existsSync(dir);
        const size = exists ? (await tally(dir)).bytes : 0;
        if (exists) {
          if (project && registered.has(norm(dir))) await tryGit(project.path, ['worktree', 'remove', '--force', dir]);
          try {
            // 先结束还拿着它的 git（被打断的检出），再删；删不掉带退避重试
            await removeDirHard(dir, o.hard);
          } catch (err) {
            console.warn(`[worktree] 清理半成品 ${dir} 失败：${(err as Error).message}`);
            (res.failed ??= []).push({ path: dir, error: (err as Error).message });
            continue; // 标记留着，下次再试
          }
        }
        fs.rmSync(marker, { force: true });
        if (project) {
          await tryGit(project.path, ['worktree', 'prune']);
          // 这次新建的分支还没有任何提交（和项目 HEAD 比没有多出来的）就删掉
          if (info.isNew && info.branch && (await tryGit(project.path, ['rev-parse', '--verify', '-q', `refs/heads/${info.branch}`]))) {
            const ahead = await tryGit(project.path, ['rev-list', '--count', `HEAD..refs/heads/${info.branch}`]);
            if (ahead === '0') await tryGit(project.path, ['branch', '-D', info.branch]);
          }
        }
        if (exists) {
          res.removed++;
          res.freedBytes += size;
          res.paths.push(dir);
          console.warn(`[worktree] 清掉半成品 ${dir}（${fmtGB(size)}）`);
        }
      }
    }
    // 预备池里中断留下的 .filling / .dropping（没有活进程持锁）
    const poolBase = path.join(root, 'wtpool');
    let psegs: fs.Dirent[] = [];
    try {
      psegs = fs.readdirSync(poolBase, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {}
    for (const seg of psegs) {
      const pdir = path.join(poolBase, seg.name);
      const project = bySeg.get(seg.name);
      let names: string[] = [];
      try {
        names = fs.readdirSync(pdir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.endsWith('.filling') && !n.endsWith('.dropping')) continue;
        const id = n.replace(/\.(filling|dropping)$/, '');
        const dir = path.join(pdir, n);
        const lock = path.join(pdir, `${id}.lock`);
        if (o.busy?.(dir) || poolLockActive(lock)) continue;
        let isDir = false;
        try {
          isDir = fs.statSync(dir).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) continue;
        const size = (await tally(dir)).bytes;
        if (project) await tryGit(project.path, ['worktree', 'remove', '--force', dir]);
        try {
          await removeDirHard(dir, o.hard);
        } catch (err) {
          console.warn(`[worktree] 清理预备池半成品 ${dir} 失败：${(err as Error).message}`);
          (res.failed ??= []).push({ path: dir, error: (err as Error).message });
          continue;
        }
        fs.rmSync(path.join(pdir, `${id}.json`), { force: true });
        fs.rmSync(lock, { force: true });
        if (project) await tryGit(project.path, ['worktree', 'prune']);
        res.removed++;
        res.freedBytes += size;
        res.paths.push(dir);
        console.warn(`[worktree] 清掉预备池半成品 ${dir}（${fmtGB(size)}）`);
      }
    }
  }
  return res;
}

// ---------------- 迁移 ----------------

/** 不搬的东西：安装包版的 agent-home 里 App 自己的文件（配置、下载的版本、守护状态、旧版 App 下的数据目录重定向标记 pkgredirect.ts） */
const PKG_HOME_KEEP = new Set(['config.json', 'agent', 'logs', 'guard.json', 'local.json', 'datadir-redirect.json']);
/** scope=worktrees 只搬这些；secrets 等小文件复制过去（新数据目录里接活程序要用） */
const WT_ENTRIES = ['wt', 'wtpool', 'subwt'];
const SMALL_COPY = ['secrets', 'reclaim-confirmed', 'wt-pinned.json', 'stowed.jsonl'];

export interface MigrateOpts {
  target: string;
  scope?: DataDirScope;
  projects: ProjectConfig[];
  /** 源目录（默认当前数据目录） */
  from?: string;
  onProgress?: (p: DataDirProgress) => void;
  /** 等在干活的工人停下（同时让新工人先排队；等一小会儿还没停的打断，见 migratewait.ts）；返回打断了哪些，之后开始动文件 */
  waitIdle?: (report: (msg: string, extra?: Pick<DataDirProgress, 'workers' | 'interruptIn'>) => void) => Promise<DataDirWorker[] | void>;
  /** 迁移结束（成功 / 失败）后放开排队的工人 */
  resume?: () => void;
  /** 把新目录记进配置（git 版写 config.json，安装包版通知桌面 App）；抛错 = 切换失败，回滚 */
  persist: (dir: string, from: string) => Promise<void>;
  /** Claude 会话记录的配置目录（含 projects/）；默认 CLAUDE_CONFIG_DIR、~/.claude、~/.claude-errand/* */
  claudeDirs?: string[];
  /** 正在用的工作目录（清理半成品时跳过） */
  busy?: (dir: string) => boolean;
  /** 测试用：在这一步做完后故意失败 */
  failAfter?: MigratePhase;
  /** 测试用：换掉清半成品时找占用进程 / 删目录的做法 */
  hard?: import('./dirlock').RemoveHardOpts;
  /** 测试用：假装是不同的盘（走复制） / 换掉空间探测 */
  forceCopy?: boolean;
  space?: (p: string) => { free: number; total: number } | undefined;
}

class MigrateError extends Error {
  constructor(
    msg: string,
    public noSpace = false,
  ) {
    super(msg);
  }
}

/** 选了整个盘（D:\ 或 /Volumes/X）：用盘上的 AwenData 文件夹，不把东西摊在盘根上 */
export function normalizeTarget(raw: string): string {
  const d = path.resolve(raw.trim());
  const isRoot = path.parse(d).root === d || /^\/Volumes\/[^/]+\/?$/.test(d);
  return isRoot ? path.join(d, 'AwenData') : d;
}

const sameDir = (a: string, b: string) => norm(a) === norm(b);
function nested(a: string, b: string) {
  const rel = path.relative(norm(a), norm(b));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Claude Code 按工作目录存会话记录：<配置目录>/projects/<路径里非字母数字都换成 -> */
export const claudeKey = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

export function defaultClaudeDirs(): string[] {
  const dirs = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')].filter(Boolean) as string[];
  const extra = path.join(os.homedir(), '.claude-errand');
  try {
    for (const e of fs.readdirSync(extra, { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(extra, e.name));
  } catch {}
  return [...new Set(dirs.map((d) => path.resolve(d)))].filter((d) => fs.existsSync(path.join(d, 'projects')));
}

/** 同时最多复制几个文件（目录是递归并发的，不限的话大仓库会一下打开几千个文件，EMFILE） */
const COPY_SLOTS = 16;
let copyActive = 0;
const copyQueue: (() => void)[] = [];
async function withCopySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (copyActive >= COPY_SLOTS) await new Promise<void>((r) => copyQueue.push(r));
  copyActive++;
  try {
    return await fn();
  } finally {
    copyActive--;
    copyQueue.shift()?.();
  }
}

/** Windows 上文件被杀毒软件 / 索引服务 / 别的程序短暂拿着：EBUSY / EPERM / EACCES 退避重试几次 */
const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE']);
export const busyRetry = { attempts: 5, baseMs: 200 };
export async function retryBusy<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= busyRetry.attempts - 1 || !BUSY_CODES.has(String((err as NodeJS.ErrnoException).code))) throw err;
      await new Promise((r) => setTimeout(r, busyRetry.baseMs * 2 ** i));
    }
  }
}

/** 这次迁移里没法重建、改成复制文件内容的符号链接（结果里提示一下） */
let linkFallbacks: { src: string; bytes: number }[] = [];

/** 复制一棵树（链接照原样重建；指向树里面的绝对链接改指新位置），每个文件核对大小、保留修改时间（git 不用重新算） */
async function copyTree(src: string, dst: string, fromRoot: string, toRoot: string, onBytes: (n: number) => void, skip?: (p: string) => boolean) {
  if (skip?.(src)) return;
  const st = await fsp.lstat(src);
  if (st.isSymbolicLink()) {
    let target = await fsp.readlink(src);
    const rel = path.isAbsolute(target) ? path.relative(fromRoot, target) : '..';
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) target = path.join(toRoot, rel);
    let type: 'dir' | 'file' | 'junction' = 'file';
    try {
      if ((await fsp.stat(src)).isDirectory()) type = process.platform === 'win32' ? 'junction' : 'dir';
    } catch {}
    try {
      await fsp.symlink(target, dst, type);
    } catch (err) {
      // Windows 没开开发者模式不能建文件符号链接（EPERM）：退回复制链接指向的文件内容
      if (type !== 'file' || (err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
      const real = await fsp.stat(src).catch(() => undefined);
      if (!real?.isFile()) throw err;
      await retryBusy(() => fsp.copyFile(src, dst));
      linkFallbacks.push({ src, bytes: real.size });
    }
    return;
  }
  if (st.isDirectory()) {
    await fsp.mkdir(dst, { recursive: true });
    const entries = await fsp.readdir(src);
    // 一批 16 个（文件复制另有全局上限 COPY_SLOTS）
    for (let i = 0; i < entries.length; i += 16)
      await Promise.all(entries.slice(i, i + 16).map((n) => copyTree(path.join(src, n), path.join(dst, n), fromRoot, toRoot, onBytes, skip)));
    return;
  }
  if (!st.isFile()) return; // 管道、套接字之类不搬
  await withCopySlot(async () => {
    await retryBusy(() => fsp.copyFile(src, dst));
    const d = await fsp.stat(dst);
    if (d.size !== st.size) throw new Error(`复制后大小对不上：${src}（${st.size} → ${d.size}）`);
    await fsp.utimes(dst, st.atime, st.mtime).catch(() => {});
  });
  onBytes(st.size);
}

/** 数据目录里的 git worktree（wt/<项目>/<会话>、wtpool/<项目>/<条目>、subwt/<项目>/<会话>-<子仓库>：有 .git 文件的） */
function findWorktrees(root: string, entries: string[]): string[] {
  const out: string[] = [];
  for (const sub of ['wt', 'wtpool', 'subwt']) {
    if (!entries.includes(sub)) continue;
    let projects: fs.Dirent[] = [];
    try {
      projects = fs.readdirSync(path.join(root, sub), { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {}
    for (const p of projects) {
      let items: fs.Dirent[] = [];
      try {
        items = fs.readdirSync(path.join(root, sub, p.name), { withFileTypes: true }).filter((e) => e.isDirectory());
      } catch {}
      for (const it of items) {
        const d = path.join(root, sub, p.name, it.name);
        try {
          if (fs.statSync(path.join(d, '.git')).isFile()) out.push(d);
        } catch {}
      }
    }
  }
  return out;
}

/** 在 worktree 里跑 git worktree repair：把主仓库里的登记指到这个（新）位置；再核对 git 认得它 */
async function repairAt(dir: string): Promise<void> {
  await gitRun(dir, ['worktree', 'repair']);
  const top = await gitRun(dir, ['rev-parse', '--show-toplevel']);
  if (norm(top.trim()) !== norm(dir)) throw new Error(`修正 worktree 路径后 git 认的位置不对：${dir}（git 说是 ${top.trim()}）`);
}

/**
 * 把数据目录迁移到 target。成功：配置已切到新目录、旧目录里搬走的东西已删；失败：回滚到原位置（rolledBack），什么都没变。
 * 同一时间只能有一个迁移。
 */
export async function migrateDataDir(o: MigrateOpts): Promise<DataDirMigrateResult> {
  if (migrating) return { ok: false, error: '已经有一个迁移在进行' };
  migrating = true;
  const scope: DataDirScope = o.scope === 'worktrees' ? 'worktrees' : 'all';
  const from = path.resolve(o.from ?? awenHome());
  let phase: MigratePhase = 'prepare';
  const emit = (ph: MigratePhase, pct: number, message: string, result?: DataDirMigrateResult, extra?: Pick<DataDirProgress, 'workers' | 'interruptIn'>) => {
    try {
      o.onProgress?.({ phase: ph, pct: Math.max(0, Math.min(100, Math.round(pct))), message, at: Date.now(), ...extra, ...(result ? { result } : {}) });
    } catch {}
  };
  const step = (ph: MigratePhase, pct: number, message: string) => {
    if (o.failAfter && o.failAfter === phase && ph !== phase) throw new Error(`测试：故意在 ${phase} 之后失败`);
    phase = ph;
    emit(ph, pct, message);
  };
  // 回滚要做的事（倒序执行）
  const undo: (() => Promise<void>)[] = [];
  /** 回滚最后做的（文件都回到原位置之后）：worktree 登记指回原位置 */
  let repairBack: (() => Promise<void>) | undefined;
  let waited = false;
  /** 为了迁移打断的工人（结果里带上，迁移完 / 回滚后 relay 自动让它们接着做） */
  let interrupted: DataDirWorker[] = [];
  /** 复制到新路径名下的旧 Claude 会话记录目录：迁移成功后删掉 */
  const copiedClaude: string[] = [];
  let to = '';
  const warnings: string[] = [];
  /** 同盘直接改名搬走的 / 复制过去的（删旧的只删复制过去的那些） */
  const renamed: string[] = [];
  const copied: string[] = [];
  try {
    step('prepare', 0, '检查新位置');
    if (!o.target || !String(o.target).trim()) throw new MigrateError('没选新位置');
    if (!path.isAbsolute(String(o.target).trim()) || (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(String(o.target).trim())))
      throw new MigrateError(process.platform === 'win32' ? '要选带盘符的完整路径，例如 D:\\AwenData' : '要选完整路径');
    to = normalizeTarget(String(o.target));
    const block = migrateBlocker();
    if (block) throw new MigrateError(block);
    if (sameDir(from, to)) throw new MigrateError('新位置就是现在的数据目录');
    if (nested(from, to) || nested(to, from)) throw new MigrateError('新位置不能在现在的数据目录里面（或反过来）：选一个不相干的文件夹');
    if (!fs.existsSync(from)) throw new MigrateError(`现在的数据目录不存在：${from}`);
    // 要搬的：安装包版的 agent-home 里只搬数据，App 自己的文件留着
    const pkgHome = process.env.ERRAND_PACKAGED === '1' && (!process.env.ERRAND_PKG_HOME || sameDir(process.env.ERRAND_PKG_HOME, from));
    let entries = fs.readdirSync(from).filter((n) => !(pkgHome && PKG_HOME_KEEP.has(n)) && !/^\.awen-write-test/.test(n));
    let copyOnly: string[] = [];
    if (scope === 'worktrees') {
      copyOnly = entries.filter((n) => SMALL_COPY.includes(n));
      entries = entries.filter((n) => WT_ENTRIES.includes(n));
    }
    const targetExisted = fs.existsSync(to);
    // 搬回安装包版的 agent-home：App 自己也有的（logs 等）留在原处，不合并
    const toPkgHome = process.env.ERRAND_PACKAGED === '1' && !!process.env.ERRAND_PKG_HOME && sameDir(process.env.ERRAND_PKG_HOME, to);
    if (toPkgHome) entries = entries.filter((n) => !(PKG_HOME_KEEP.has(n) && fs.existsSync(path.join(to, n))));
    for (const n of [...entries, ...copyOnly])
      if (fs.existsSync(path.join(to, n))) throw new MigrateError(`新位置里已经有 ${n}：请选一个空文件夹`);
    // 能写（只读盘、没权限直接报出来）
    try {
      const base = existingBase(to);
      const probe = fs.mkdtempSync(path.join(base, '.awen-write-test-'));
      fs.rmSync(probe, { recursive: true, force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      throw new MigrateError(code === 'EROFS' ? `新位置所在的盘是只读的：${to}` : code === 'EACCES' || code === 'EPERM' ? `没有写入权限：${to}` : `新位置写不进去：${(err as Error).message}`);
    }

    // 等执行 AI 停下
    step('wait_workers', 2, '等在跑的事项停下（新会话先排队，迁移完自动接着做）');
    if (o.waitIdle) {
      waited = true;
      interrupted = (await o.waitIdle((msg, extra) => emit('wait_workers', 2, msg, undefined, extra))) || [];
    }

    step('cleanup', 4, '清理检出失败留下的半成品工作目录');
    const cleaned = await cleanupHalfWorktrees(o.projects, { roots: [from], busy: o.busy, ...(o.hard ? { hard: o.hard } : {}) });
    if (cleaned.removed) emit('cleanup', 5, `清掉 ${cleaned.removed} 个半成品，腾出 ${fmtGB(cleaned.freedBytes)}`);
    // 删不掉的半成品（有进程占着）不搬：搬过去也是垃圾，还在被写的话复制 / 核对会失败，整个迁移白做
    const stuck = (cleaned.failed ?? []).map((f) => f.path);
    const skipSet = new Set(stuck.flatMap((d) => [norm(d), norm(creatingMarker(d))]));
    const skip = (p: string) => skipSet.size > 0 && skipSet.has(norm(p));
    if (stuck.length) {
      emit('cleanup', 5, `${stuck.length} 个半成品工作目录删不掉（有进程占着），跳过不搬`);
      for (const d of stuck) warnings.push(`半成品工作目录 ${d} 有进程占着删不掉，没有搬过去；重启电脑后到 设置 → 电脑 → 选择电脑 → 硬盘和文件位置 点“清理没建完的工作目录”再删`);
    }
    entries = entries.filter((n) => fs.existsSync(path.join(from, n)));

    // 估算空间：同一块盘直接改名，不占额外空间
    step('prepare', 6, '估算要多大');
    let total = 0;
    let files = 0;
    const sizes = new Map<string, Tally>();
    for (const n of entries) {
      const t = await tally(path.join(from, n), skip);
      sizes.set(n, t);
      total += t.bytes;
      files += t.files;
    }
    const sameDev = !o.forceCopy && fs.statSync(from).dev === fs.statSync(existingBase(to)).dev;
    const checkSpace = (bytes: number, count: number) => {
      const sp = (o.space ?? spaceOf)(to);
      const need = bytes + Math.max(1 * GB, bytes * 0.05);
      if (sp && sp.free < need)
        throw new MigrateError(`新位置所在的盘只剩 ${fmtGB(sp.free)}，要搬的数据约 ${fmtGB(bytes)}（${count} 个文件，加余量要 ${fmtGB(need)}），放不下，没有迁移`, true);
    };
    if (!sameDev) checkSpace(total, files);
    const worktrees = findWorktrees(from, entries).filter((d) => !skip(d));

    // 复制 / 改名
    step('copy', 8, sameDev ? '同一块盘，直接移动' : `复制 ${fmtGB(total)}（${files} 个文件）`);
    fs.mkdirSync(to, { recursive: true });
    if (!targetExisted) undo.push(async () => void (await fsp.rm(to, { recursive: true, force: true }).catch(() => {})));
    linkFallbacks = [];
    let done = 0;
    let last = 0;
    const onBytes = (b: number) => {
      done += b;
      if (Date.now() - last > 500) {
        last = Date.now();
        emit('copy', 8 + (total ? (done / total) * 72 : 72), `已复制 ${fmtGB(done)} / ${fmtGB(total)}`);
      }
    };
    for (const n of entries) {
      const src = path.join(from, n);
      const dst = path.join(to, n);
      if (sameDev && !stuck.some((d) => nested(src, d))) {
        // 同一块盘直接改名；改名失败（EXDEV：其实跨卷了，例如 wt 是指向别的盘的目录联接；Windows 上目录里有文件开着 EPERM / EBUSY / EACCES）退回复制
        try {
          await retryBusy(() => fsp.rename(src, dst));
          undo.push(() => fsp.rename(dst, src));
          renamed.push(n);
          continue;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (!['EXDEV', 'EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(String(code))) throw err;
          console.warn(`[datadir] 改名 ${src} 失败（${code}），改为复制`);
          emit('copy', 8, `${n} 没法直接移动（${code}），改为复制`);
          const t = sizes.get(n)!;
          checkSpace(t.bytes, t.files);
        }
      }
      undo.push(async () => {
        removeExternalLinks(dst);
        await fsp.rm(dst, { recursive: true, force: true, maxRetries: 3 });
      });
      await copyTree(src, dst, from, to, onBytes, skip);
      copied.push(n);
    }
    for (const n of copyOnly) {
      const dst = path.join(to, n);
      undo.push(async () => void (await fsp.rm(dst, { recursive: true, force: true }).catch(() => {})));
      await copyTree(path.join(from, n), dst, from, to, () => {});
    }

    step('verify', 80, '核对文件');
    if (copied.length) {
      let want = 0;
      let wantFiles = 0;
      let t2 = 0;
      let f2 = 0;
      for (const n of copied) {
        const t = await tally(path.join(to, n));
        t2 += t.bytes;
        f2 += t.files;
        want += sizes.get(n)!.bytes;
        wantFiles += sizes.get(n)!.files;
      }
      want += linkFallbacks.reduce((x, l) => x + l.bytes, 0); // 链接（原来算 0 字节）改成了真文件
      if (t2 !== want || f2 !== wantFiles) throw new Error(`复制后核对不上：原来 ${wantFiles} 个文件 ${want} 字节，新位置 ${f2} 个文件 ${t2} 字节`);
    }
    if (linkFallbacks.length) warnings.push(`${linkFallbacks.length} 个文件符号链接在新位置建不了（Windows 没开开发者模式），改成了复制文件内容`);

    // worktree 登记指到新位置；回滚时指回原位置（原位置的文件还在 / 已经改名回去）
    step('repair', 84, `修正 ${worktrees.length} 个工作目录的 git 登记`);
    const newWts = worktrees.map((d) => path.join(to, path.relative(from, d)));
    repairBack = async () => {
      for (const d of worktrees) if (fs.existsSync(d)) await gitRun(d, ['worktree', 'repair']);
    };
    for (const d of newWts) await repairAt(d);

    // Claude 会话记录：按工作目录存，复制一份到新路径的名字下（续上的工人 --resume 用新路径的）；迁移成功后删掉复制过的旧目录，失败回滚时旧的不动
    // 只认搬走的那几项（wt 等）下面的工作目录：数据目录同名前缀的别的文件夹（如 .errand-bak）不碰
    const movedKeys = entries.map((n) => claudeKey(path.join(from, n)).toLowerCase());
    const ownedByOld = (name: string) => movedKeys.some((k) => name.toLowerCase() === k || name.toLowerCase().startsWith(k + '-'));
    const oldKey = claudeKey(from);
    const newKey = claudeKey(to);
    for (const c of o.claudeDirs ?? defaultClaudeDirs()) {
      const pdir = path.join(c, 'projects');
      let names: string[] = [];
      try {
        names = fs.readdirSync(pdir);
      } catch {}
      for (const n of names) {
        if (!ownedByOld(n)) continue;
        const dst = path.join(pdir, newKey + n.slice(oldKey.length));
        if (fs.existsSync(dst)) continue;
        await fsp.cp(path.join(pdir, n), dst, { recursive: true });
        copiedClaude.push(path.join(pdir, n));
        undo.push(async () => void (await fsp.rm(dst, { recursive: true, force: true }).catch(() => {})));
      }
    }

    step('switch', 90, '切换到新位置');
    undo.push(async () => {
      await o.persist(from, to).catch(() => {});
      process.env.ERRAND_HOME = from;
    });
    await o.persist(to, from);
    process.env.ERRAND_HOME = to;
    // 搬走了的就不再是“以前的数据目录”
    if (process.env.ERRAND_PREV_DATA_DIRS)
      process.env.ERRAND_PREV_DATA_DIRS = process.env.ERRAND_PREV_DATA_DIRS.split(path.delimiter).filter((d) => d.trim() && !sameDir(d, from) && !sameDir(d, to)).join(path.delimiter);
    if (o.failAfter === 'switch') throw new Error('测试：故意在 switch 之后失败');

    // 删旧的（已经切换了，删不掉只提示，不回滚）
    phase = 'remove_old';
    emit('remove_old', 94, '删掉旧位置的数据');
    {
      for (const n of copied) {
        try {
          await removeDir(path.join(from, n));
        } catch (err) {
          warnings.push(`旧位置的 ${path.join(from, n)} 没删干净（${(err as NodeJS.ErrnoException).code || (err as Error).message}），可以稍后手动删`);
        }
      }
    }
    try {
      if (!pkgHome && fs.readdirSync(from).length === 0) fs.rmdirSync(from);
    } catch {}
    // 旧路径名下的 Claude 会话记录：新路径下已经有一份（续上用它），删掉旧的（12-15 真机迁回后 ~/.claude/projects 下留了 143 个）
    let claudeRemoved = 0;
    for (const d of copiedClaude) {
      try {
        await fsp.rm(d, { recursive: true, force: true, maxRetries: 3 });
        claudeRemoved++;
      } catch (err) {
        warnings.push(`旧路径的会话记录 ${d} 没删掉（${(err as NodeJS.ErrnoException).code || (err as Error).message}），可以稍后手动删`);
      }
    }
    if (claudeRemoved) console.log(`[datadir] ${new Date().toISOString()} 删掉 ${claudeRemoved} 个旧路径的 Claude 会话记录目录（新路径下已有一份）`);
    for (const p of o.projects) if (!p.chat && fs.existsSync(p.path)) await tryGit(p.path, ['worktree', 'prune']);
    const result: DataDirMigrateResult = { ok: true, dataDir: to, from, bytes: total, worktrees: worktrees.length, renamed: copied.length === 0, ...(warnings.length ? { warnings } : {}), ...(interrupted.length ? { interrupted } : {}) };
    console.log(`[datadir] 已迁移 ${from} → ${to}（${fmtGB(total)}，${worktrees.length} 个工作目录${copied.length ? '' : '，同盘改名'}${stuck.length ? `，${stuck.length} 个删不掉的半成品没搬` : ''}）`);
    emit('done', 100, '迁移完成', result);
    return result;
  } catch (err) {
    const msg = (err as Error).message;
    const noSpace = err instanceof MigrateError && err.noSpace;
    // 等工人这一步失败（打断后迟迟没退出）：也带上已经打断了哪些
    const cut = (err as { interrupted?: DataDirWorker[] }).interrupted;
    if (cut?.length) interrupted = cut;
    let rolledBack = false;
    if (undo.length) {
      emit('rollback', 0, `出错了，退回原位置：${msg}`);
      const errs: string[] = [];
      for (const u of [...undo.reverse(), ...(repairBack ? [repairBack] : [])]) await u().catch((e) => errs.push((e as Error).message));
      rolledBack = errs.length === 0;
      if (errs.length) console.warn(`[datadir] 回滚有问题：${errs.join('；')}`);
    }
    const result: DataDirMigrateResult = {
      ok: false,
      from,
      error: undo.length ? `迁移在“${PHASE_NAME[phase]}”这一步失败，${rolledBack ? '已退回原位置，数据目录没变' : '回滚没完全成功，请看电脑端日志'}：${msg}` : msg,
      phase,
      rolledBack,
      ...(noSpace ? { noSpace } : {}),
      ...(interrupted.length ? { interrupted } : {}),
    };
    console.warn(`[datadir] 迁移到 ${to || o.target} 失败：${result.error}`);
    emit('failed', 100, result.error!, result);
    return result;
  } finally {
    migrating = false;
    if (waited) o.resume?.();
  }
}

const PHASE_NAME: Record<MigratePhase, string> = {
  prepare: '检查', wait_workers: '等在跑的事项停下', cleanup: '清理半成品', copy: '复制', verify: '核对', repair: '修正 git 登记',
  switch: '切换配置', remove_old: '删旧目录', rollback: '回滚', done: '完成', failed: '失败',
};
