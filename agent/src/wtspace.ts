// 建工作目录（git worktree）前估算要占多少空间，和目标盘的剩余空间比：不够就不开工，免得复制到一半写满磁盘。
// 起因：2026-12 新用户的 Windows 电脑上，工人给 7 万文件的 Unity 工程建工作目录，检出到 14% 报 No space left on device，
// 当时只检查剩余是否高于兜底线（1GB 起），不看这次要多大。
//
// 估算按实际要写进工作目录的内容算：
// - 检出的文件：`git ls-tree -r -l --full-tree <ref>`（一次 git 调用就拿到每个文件的大小，被忽略的 Library/ 之类本来就不在里面）；
//   再到主目录里 lstat 同一路径，取两者大的（Git LFS 的文件在树里只是 130 字节的指针，检出后是真实大小）。
//   lstat 有时间预算：按间隔取样的顺序做，超时就用已经看过的那部分按比例推算剩下的（大工程也只花几秒）；
// - 每个 worktree 自己的 index（和主目录的 .git/index 差不多大）；
// - 要带进去的被忽略文件（.env 之类，见 copyIgnored），同样有时间预算。
// ls-tree 本身超时 / 失败：退回保守估计（仓库 pack 的大小：检出后的文件一般比压缩过的 pack 大），并在提示里说明是粗估。
// 需要的空间 = 估算 × (1 + MARGIN_RATIO) + MARGIN_BYTES，建完还要留够兜底线（diskguard 的 diskFloorBytes）。

import fs from 'node:fs';
import path from 'node:path';
import { SPACE_HINT } from '../../shared/datadir';
import { diskFloorBytes } from '../../shared/resfloor';
import { diskProbe, fmtGB } from './diskguard';
import { gitRun } from './git';

/** 估算的余量：按比例 + 固定（文件系统块对齐、git 的临时文件等） */
export const MARGIN_RATIO = 0.15;
export const MARGIN_BYTES = 200 * 1024 ** 2;
/** ls-tree 最长等多久（7 万文件的仓库通常 1–3 秒） */
export const LSTREE_TIMEOUT_MS = 30_000;
/** 到主目录里 lstat 核对实际大小（LFS）的时间预算 */
export const STAT_BUDGET_MS = 8_000;

export interface SpaceEstimate {
  /** 估算要写进工作目录的字节数（不含余量） */
  bytes: number;
  /** 检出的文件数（粗估时为 undefined） */
  files?: number;
  /** 'tree'：按 git 树逐个算的；'sampled'：lstat 超时，部分按比例推算；'pack'：ls-tree 失败 / 超时，按 pack 大小粗估 */
  how: 'tree' | 'sampled' | 'pack';
}

/** 测试里替换：模拟 ls-tree 超时、主目录 lstat 很慢 */
export const estimateProbe = {
  lsTree: (top: string, ref: string, timeoutMs: number, signal?: AbortSignal) =>
    gitRun(top, ['ls-tree', '-r', '-l', '-z', '--full-tree', ref], undefined, { timeoutMs, signal }),
  lstat: (p: string) => fs.promises.lstat(p),
  now: () => Date.now(),
};

async function gitOut(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await gitRun(cwd, args, undefined, { timeoutMs: 15_000 })).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** 解析 ls-tree -r -l -z 的输出：只要普通文件（blob），符号链接 / 子模块不算 */
export function parseLsTree(out: string): { path: string; size: number }[] {
  const res: { path: string; size: number }[] = [];
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, , size] = rec.slice(0, tab).split(/\s+/);
    if (type !== 'blob' || mode === '120000') continue;
    const n = Number(size);
    res.push({ path: rec.slice(tab + 1), size: Number.isFinite(n) ? n : 0 });
  }
  return res;
}

/** 间隔取样的顺序（0, k, 2k, … 1, k+1, …）：中途停下时看过的那部分也是均匀分布在整个仓库里的 */
function strided(n: number, k = 97): number[] {
  const order: number[] = [];
  for (let s = 0; s < Math.min(k, n); s++) for (let i = s; i < n; i += k) order.push(i);
  return order;
}

/** 目录 / 文件实际占多少（跳过符号链接），超过 deadline 就停，返回已经数到的 */
async function duUntil(p: string, deadline: number): Promise<number> {
  let st: fs.Stats;
  try {
    st = await estimateProbe.lstat(p);
  } catch {
    return 0;
  }
  if (st.isSymbolicLink()) return 0;
  if (!st.isDirectory()) return st.size;
  let sum = 0;
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(p);
  } catch {}
  for (const name of names) {
    if (estimateProbe.now() > deadline) break;
    sum += await duUntil(path.join(p, name), deadline);
  }
  return sum;
}

/** 要带进 worktree 的被忽略文件（copy 清单，同 copyIgnored 的简单通配）大概多大；已经在树里的不重复算 */
async function copyBytes(main: string, patterns: string[], deadline: number): Promise<number> {
  let sum = 0;
  for (const raw of patterns) {
    const pat = String(raw ?? '').trim().replace(/\\/g, '/');
    if (!pat || pat.includes('..') || /^[\\/]/.test(pat) || /^[A-Za-z]:/.test(pat)) continue;
    const dir = path.posix.dirname(pat);
    const base = path.posix.basename(pat);
    if (dir.includes('*')) continue;
    let names = [base];
    if (base.includes('*')) {
      const re = new RegExp('^' + base.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      try {
        names = fs.readdirSync(path.join(main, dir)).filter((n) => re.test(n));
      } catch {
        names = [];
      }
    }
    for (const n of names) sum += await duUntil(path.join(main, dir, n), deadline);
  }
  return sum;
}

/** pack 文件总大小（ls-tree 不行时的保守估计） */
function packBytes(commonDir: string): number {
  let sum = 0;
  try {
    const dir = path.join(commonDir, 'objects', 'pack');
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.pack')) sum += fs.statSync(path.join(dir, f)).size;
  } catch {}
  return sum;
}

export interface EstimateOpts {
  /** 带进 worktree 的被忽略文件清单 */
  copy?: string[];
  signal?: AbortSignal;
  lsTreeTimeoutMs?: number;
  statBudgetMs?: number;
}

/** 从 main 所在仓库检出 ref 建一个 worktree 大概要多少空间。不会抛错（读不到的部分按 0 算），最慢约 lsTreeTimeoutMs + statBudgetMs */
export async function estimateWorktreeBytes(main: string, ref: string, opts: EstimateOpts = {}): Promise<SpaceEstimate> {
  const top = (await gitOut(main, ['rev-parse', '--show-toplevel'])) ?? main;
  const common = path.resolve(top, (await gitOut(main, ['rev-parse', '--git-common-dir'])) ?? '.git');
  let index = 0;
  try {
    index = fs.statSync(path.join(common, 'index')).size;
  } catch {}
  const budget = opts.statBudgetMs ?? STAT_BUDGET_MS;
  const t0 = estimateProbe.now();
  const extra = index + (opts.copy?.length ? await copyBytes(main, opts.copy, t0 + Math.max(500, budget / 4)) : 0);

  let entries: { path: string; size: number }[];
  try {
    entries = parseLsTree(await estimateProbe.lsTree(top, ref, opts.lsTreeTimeoutMs ?? LSTREE_TIMEOUT_MS, opts.signal));
  } catch (err) {
    opts.signal?.throwIfAborted();
    console.warn(`[wtspace] 读文件清单失败（${(err as Error).message}），按 pack 大小粗估`);
    return { bytes: packBytes(common) + extra, how: 'pack' };
  }

  // 到主目录核对实际大小（LFS 指针 → 真实文件），按间隔取样的顺序，超时就按比例推算剩下的
  const deadline = estimateProbe.now() + budget;
  const order = strided(entries.length);
  let treeSeen = 0;
  let realSeen = 0;
  let seen = 0;
  const BATCH = 256;
  for (; seen < order.length; ) {
    if (estimateProbe.now() > deadline) break;
    opts.signal?.throwIfAborted();
    const chunk = order.slice(seen, seen + BATCH);
    const sizes = await Promise.all(
      chunk.map(async (i) => {
        const e = entries[i];
        try {
          const st = await estimateProbe.lstat(path.join(top, e.path));
          return st.isFile() ? Math.max(st.size, e.size) : e.size;
        } catch {
          return e.size;
        }
      }),
    );
    chunk.forEach((i, j) => {
      treeSeen += entries[i].size;
      realSeen += sizes[j];
    });
    seen += chunk.length;
  }
  let rest = 0;
  for (let j = seen; j < order.length; j++) rest += entries[order[j]].size;
  // 没核对到的：树里的大小 × 已核对部分的“实际 / 树里”比例（LFS 多的仓库比例 > 1）
  const ratio = treeSeen > 0 ? Math.max(1, realSeen / treeSeen) : 1;
  const bytes = realSeen + Math.round(rest * ratio) + extra;
  return { bytes, files: entries.length, how: seen < order.length ? 'sampled' : 'tree' };
}

/** 估算加上余量后，建这个工作目录总共要留出多少 */
export const neededBytes = (est: number) => Math.round(est * (1 + MARGIN_RATIO) + MARGIN_BYTES);

/** 盘符 / 挂载点，用在提示里（Windows 上是 C:\ 这样的） */
export function driveLabel(dir: string): string {
  const m = /^([A-Za-z]):/.exec(dir);
  return m ? `${m[1].toUpperCase()} 盘` : `${path.dirname(dir)} 所在的盘`;
}

/** 空间够不够：够返回 undefined，不够返回给人看的原因（建完还要留够兜底线） */
export function fitProblem(dir: string, est: SpaceEstimate, info: { free: number; total: number } | undefined): string | undefined {
  if (!info) return undefined; // 读不到磁盘信息（网络盘 / 老系统）不拦
  const need = neededBytes(est.bytes);
  const floor = diskFloorBytes(info.total);
  if (info.free - need >= floor) return undefined;
  const rough = est.how === 'pack' ? '（文件太多没来得及逐个算，按仓库大小粗估）' : est.how === 'sampled' ? '（按抽样推算）' : '';
  const files = est.files ? `，${est.files} 个文件` : '';
  return (
    `这个项目的工作目录需要约 ${fmtGB(need)}${files}${rough}，${driveLabel(dir)}只剩 ${fmtGB(info.free)}` +
    `（还要留 ${fmtGB(floor)} 兜底），没有开工。请腾出空间，或${SPACE_HINT}后再重新开始`
  );
}

/**
 * 建 worktree 前：估算这次要多大，和目标盘的剩余空间比；不够先试一次自动回收（relieve），还不够就返回原因（不动任何文件）。
 * 返回 undefined 表示够（或读不到磁盘信息）。
 */
export async function worktreeFitProblem(
  main: string,
  dir: string,
  ref: string,
  opts: EstimateOpts & { relieve?: () => Promise<void> } = {},
): Promise<string | undefined> {
  const est = await estimateWorktreeBytes(main, ref, opts);
  const why = fitProblem(dir, est, diskProbe.freeSpace(dir));
  console.log(`[wtspace] ${main}@${ref} 估算 ${fmtGB(est.bytes)}（${est.how}${est.files ? `，${est.files} 个文件` : ''}）${why ? '：空间不够' : ''}`);
  if (!why || !opts.relieve) return why;
  try {
    await opts.relieve();
  } catch {}
  return fitProblem(dir, est, diskProbe.freeSpace(dir));
}
