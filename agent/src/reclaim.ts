// 工作目录收起（自动 + 手动）：统一做法是“没提交的改动存快照 + 分支留着 + 删目录”，不再要求改动已经合进主分支。
// 下次在这个会话继续时，prepareWorkspace 按分支重建目录并恢复快照（relay 把快照号记进会话的 workspace.restore）。
//
// 什么时候收（planStow）：
//   1. 事项关闭 / 会话归档满 closeDays 天（默认 1）；
//   2. 闲置满 idleDays 天（默认 14，按会话最后有动静的时间）；
//   3. 每个项目超过 maxWorktrees 个（默认 5）：从闲置最久的开始收，直到不超；
//   4. 空间紧张：低于预警线（或工作目录 + 预备池超过总空间上限）时按“已关闭 → 闲置最久”收，直到腾够；低于红线时更激进。
//   自动收起关掉（autoReclaim=false）时只做第 4 条。
// 永远不碰（blockReasons）：正在运行、开着终端（自动）、Unity 正打开、2 小时内跑过（自动）、你设了保留（自动）、git 锁定、
//   不是登记的 worktree / 对不上会话、正在合并 / 变基（存快照会丢冲突信息）、有超过 200MB 没进 git 的文件（塞不进快照）、读不到 git 状态。
// 收的步骤（stowOne）：删前再查一遍 → 有改动先存快照并核对 → HEAD 不在分支上就建 errand/keep-<会话> 分支 →
//   先记进账本（<数据目录>/stowed.jsonl，relay 没收到也能补发）→ 干净的慢项目放回预备池，否则改名成墓碑再删。
// 删除先 git worktree move 到同目录下的 <名字>.reclaiming（文件被占用时改名就失败，什么都不动），再 git worktree remove；
// 被忽略的文件（.env 副本、Unity 的 Library 等）随目录一起删，下次重建时重新带 / 重新生成。
// 每次收起（和失败）都写进 ~/.errand/logs/worktree-reclaim.log。

import fs from 'node:fs';
import path from 'node:path';
import type { ReclaimItem, ReclaimReport, ReclaimSession } from '../../shared/protocol';
import type { ProjectConfig } from './config';
import { awenHome, getDiskSettings } from './diskguard';
import { gitRun, snapshot } from './git';
import { removeExternalLinks } from './worktreelinks';
import { worktreePath, worktreeRoot } from './workspace';
import { poolCounts, recycleWorktree } from './wtpool';
import { cachedSize, forgetSize } from './wtsize';

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** 判断用到的事实（scan 收集，单独拿出来方便测试） */
export interface ReclaimFacts {
  /** git worktree list 里有它 */
  registered: boolean;
  session?: ReclaimSession;
  running: boolean;
  /** 未提交改动数；null 表示读不到 */
  dirty: number | null;
  /** 对比的主分支；没找到为 undefined */
  target?: string;
  /** HEAD 上不在主分支里的提交数；null 表示算不出（只用来显示，不拦） */
  unmerged: number | null;
  remoteMissing?: boolean;
  locked?: boolean;
  /** 开着终端（自动收起时不碰，免得把你正在用的终端关掉；手动收起会先关掉） */
  terminal?: boolean;
  /** 正在合并 / 变基 / cherry-pick */
  merging?: boolean;
  /** 没进 git（未跟踪、没被忽略）的文件总大小 */
  untrackedBytes?: number;
  /** Unity 编辑器正打开这个目录 */
  unity?: boolean;
  /** 你设了保留 */
  pinned?: boolean;
}

/** 存不进快照的未跟踪文件上限 */
export const MAX_UNTRACKED_BYTES = 200 * 1024 ** 2;
/** 最近多久跑过的不自动收 */
export const RECENT_MS = 2 * 3600_000;

/** 不能收的原因；manual：你在设置页手动收起（开着终端会先关掉、保留的也照收） */
export function blockReasons(f: ReclaimFacts, o: { manual?: boolean } = {}): string[] {
  const r: string[] = [];
  if (!f.registered) r.push('不是这个项目登记的工作目录（未知目录不碰）');
  if (f.locked) r.push('被 git worktree lock 锁定');
  if (!f.session) r.push('找不到对应的会话');
  if (f.running || f.session?.busy) r.push('正在运行');
  if (f.unity) r.push('Unity 编辑器正打开这个目录');
  if (f.terminal && !o.manual) r.push('开着终端');
  if (f.pinned && !o.manual) r.push('你设了保留');
  if (f.merging) r.push('正在合并或变基（有冲突没解决），存快照会丢冲突信息，要你先处理');
  if (f.dirty === null && f.registered) r.push('读不到 git 状态');
  if ((f.untrackedBytes ?? 0) > MAX_UNTRACKED_BYTES) r.push(`有 ${fmtSize(f.untrackedBytes!)} 没进 git 的文件，存不进快照，要你先处理`);
  return r;
}

/** 兼容旧名：自动收起时不能收的原因 */
export const unsafeReasons = (f: ReclaimFacts) => blockReasons(f);

const fmtSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : `${Math.max(1, Math.round(b / 1024 ** 2))}MB`);
const days = (ms: number) => Math.max(0, Math.floor(ms / 86_400_000));
/** 要你处理的（不是“不会自动收”这么简单） */
const needsYou = (reasons: string[]) => reasons.some((x) => /要你先处理|读不到 git 状态/.test(x));

export interface PlanCtx {
  now: number;
  /** 事项关闭后保留多久、闲置多久收（0 不按闲置收）、每项目上限 */
  closeMs: number;
  idleMs: number;
  limit: number;
  /** 自动收起开着（关着时只在空间紧张时收） */
  auto: boolean;
  /** 空间紧张程度和还要腾出多少（字节） */
  pressure: 'ok' | 'warn' | 'critical';
  need: number;
}

/** 项目里一条工作目录（扫描结果 + 判断要用的会话时间） */
export type PlanItem = ReclaimItem & { closedAt?: number; closed?: boolean };

/**
 * 决定收哪些（按顺序），并给每条写上 plan / planText（界面显示“会不会被收起”）。
 * 被拦的（reasons 不空）不收；要收的写上 why。
 */
export function planStow(items: PlanItem[], ctx: PlanCtx, projectName: (id: string) => string): { remove: PlanItem[]; warnings: string[] } {
  const remove: PlanItem[] = [];
  const picked = new Set<PlanItem>();
  const warnings: string[] = [];
  const idleOf = (x: PlanItem) => ctx.now - (x.lastRunAt ?? x.createdAt ?? ctx.now);
  const take = (x: PlanItem, why: string) => {
    if (picked.has(x)) return;
    picked.add(x);
    x.why = why;
    x.plan = 'soon';
    x.planText = `${why}，下次检查时收起`;
    remove.push(x);
  };
  // 能收的（没被拦、不是刚跑过）
  const free = (x: PlanItem) => !x.reasons.length && idleOf(x) >= RECENT_MS;
  for (const x of items) {
    if (x.reasons.length) {
      x.plan = needsYou(x.reasons) ? 'block' : 'never';
      x.planText = x.reasons[0] + (x.plan === 'never' ? '，不会自动收起' : '');
    } else if (idleOf(x) < RECENT_MS) {
      x.plan = 'later';
      x.planText = '刚跑过，2 小时内不碰';
    }
  }
  if (ctx.auto) {
    for (const x of items) {
      if (!free(x)) continue;
      if (x.closed && ctx.now - (x.closedAt ?? 0) >= ctx.closeMs) take(x, ctx.closeMs ? `事项关闭满 ${days(ctx.closeMs) || 1} 天` : '事项已关闭');
      else if (ctx.idleMs && idleOf(x) >= ctx.idleMs) take(x, `闲置 ${days(idleOf(x))} 天`);
    }
    const byProject = new Map<string, PlanItem[]>();
    for (const x of items) byProject.set(x.projectId, [...(byProject.get(x.projectId) ?? []), x]);
    for (const [pid, list] of byProject) {
      let left = list.filter((x) => !picked.has(x)).length;
      const cands = list.filter((x) => free(x) && !picked.has(x)).sort((a, b) => idleOf(b) - idleOf(a));
      for (const x of cands) {
        if (left <= ctx.limit) break;
        take(x, `超过每个项目 ${ctx.limit} 个`);
        left--;
      }
      if (left > ctx.limit) warnings.push(`${projectName(pid)}：留着 ${left} 个工作目录，超过上限 ${ctx.limit} 个，剩下的正在用或要你先处理（在设置 → 电脑 → 硬盘和文件位置里看原因）`);
    }
  }
  if (ctx.pressure !== 'ok' && ctx.need > 0) {
    let freed = remove.reduce((a, x) => a + (x.bytes ?? 1024 ** 3), 0);
    const minIdle = ctx.pressure === 'critical' ? RECENT_MS : 86_400_000;
    const cands = items
      .filter((x) => free(x) && !picked.has(x) && (x.closed || idleOf(x) >= minIdle))
      .sort((a, b) => Number(!!b.closed) - Number(!!a.closed) || idleOf(b) - idleOf(a));
    for (const x of cands) {
      if (freed >= ctx.need) break;
      take(x, ctx.pressure === 'critical' ? '硬盘低于红线' : '空间紧张');
      freed += x.bytes ?? 1024 ** 3;
    }
  }
  for (const x of items) {
    if (x.plan) continue;
    x.plan = 'later';
    if (x.closed) {
      const h = Math.max(1, Math.ceil((ctx.closeMs - (ctx.now - (x.closedAt ?? ctx.now))) / 3600_000));
      x.planText = ctx.auto ? `关闭不满 ${days(ctx.closeMs) || 1} 天，约 ${h} 小时后收起` : '自动收起关着，空间紧张时才收起';
    } else if (ctx.auto && ctx.idleMs) x.planText = `闲置满 ${days(ctx.idleMs)} 天后收起（还差 ${Math.max(1, Math.ceil((ctx.idleMs - idleOf(x)) / 86_400_000))} 天）`;
    else x.planText = '空间紧张时才收起';
  }
  return { remove, warnings };
}

/** 项目登记的 worktree：真实路径 → { 锁定 } */
async function registeredWorktrees(main: string): Promise<Map<string, { locked: boolean }>> {
  const out = new Map<string, { locked: boolean }>();
  const list = await tryGit(main, ['worktree', 'list', '--porcelain']);
  if (list == null) return out;
  let cur = '';
  for (const line of list.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = realOr(line.slice(9));
      out.set(cur, { locked: false });
    } else if (line.startsWith('locked') && cur) out.set(cur, { locked: true });
  }
  return out;
}

const CI = process.platform === 'win32' || process.platform === 'darwin';
function realOr(p: string) {
  let r = p;
  try {
    r = fs.realpathSync.native(p);
  } catch {}
  r = path.resolve(r);
  return CI ? r.toLowerCase() : r;
}

/** 主分支：会话的 base（还在的话）→ origin/HEAD → main → master */
async function mainBranch(main: string, base?: string): Promise<string | undefined> {
  const has = async (ref: string) => (await tryGit(main, ['rev-parse', '--verify', '-q', ref])) != null;
  if (base && (await has(`refs/heads/${base}`))) return base;
  const head = await tryGit(main, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  if (head?.startsWith('origin/')) return head.slice(7);
  for (const b of ['main', 'master']) if (await has(`refs/heads/${b}`)) return b;
  return undefined;
}

/** 主分支在远端的引用：主分支跟踪的远端分支 → 哪个远端有同名分支；没有远端时用本地分支。remoteMissing：有远端但都没有它 */
async function targetRef(main: string, target: string, remotes: string[]): Promise<{ ref?: string; remoteMissing?: boolean }> {
  if (!remotes.length) return { ref: `refs/heads/${target}` };
  const up = await tryGit(main, ['rev-parse', '--symbolic-full-name', '-q', `refs/heads/${target}@{upstream}`]);
  if (up?.startsWith('refs/remotes/')) return { ref: up };
  for (const r of remotes.includes('origin') ? ['origin', ...remotes.filter((x) => x !== 'origin')] : remotes) {
    const ref = `refs/remotes/${r}/${target}`;
    if ((await tryGit(main, ['rev-parse', '--verify', '-q', ref])) != null) return { ref };
  }
  return { remoteMissing: true };
}

/** 正在合并 / 变基 / cherry-pick / revert（看这个 worktree 自己的 git 目录） */
async function inMerge(dir: string): Promise<boolean> {
  const gd = await tryGit(dir, ['rev-parse', '--absolute-git-dir']);
  if (!gd) return false;
  return ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((n) => fs.existsSync(path.join(gd, n)));
}

/** 没进 git（未跟踪、没被忽略）的文件总大小；最多看 5000 个 */
async function untrackedSize(dir: string): Promise<number> {
  const out = await tryGit(dir, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!out) return 0;
  let sum = 0;
  for (const rel of out.split('\0').slice(0, 5000)) {
    if (!rel) continue;
    try {
      const st = fs.lstatSync(path.join(dir, rel));
      if (st.isFile()) sum += st.size;
    } catch {}
  }
  return sum;
}

interface InspectOpts {
  hasTerminal?: (id: string) => boolean;
  unityDirs?: Set<string>;
}

/** 查一个 worktree 的事实（扫描时、删除前各查一次） */
async function inspect(
  main: string,
  dir: string,
  reg: { locked: boolean } | undefined,
  session: ReclaimSession | undefined,
  remotes: string[],
  isRunning: (id: string) => boolean,
  opts: InspectOpts,
): Promise<ReclaimFacts & { branch?: string }> {
  const facts: ReclaimFacts & { branch?: string } = {
    registered: !!reg,
    locked: reg?.locked,
    session,
    running: !!session && isRunning(session.sessionId),
    terminal: !!session && !!opts.hasTerminal?.(session.sessionId),
    unity: !!opts.unityDirs?.has(realOr(dir)),
    pinned: !!session && isPinned(session.sessionId),
    dirty: null,
    unmerged: null,
  };
  if (!reg) return facts;
  facts.branch = (await tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])) || undefined;
  const st = await tryGit(dir, ['status', '--porcelain', '--untracked-files=normal']);
  facts.dirty = st == null ? null : st.split('\n').filter(Boolean).length;
  if (facts.dirty) {
    facts.merging = await inMerge(dir);
    if (st!.split('\n').some((l) => l.startsWith('??'))) facts.untrackedBytes = await untrackedSize(dir);
  } else if (facts.dirty === 0) facts.merging = await inMerge(dir);
  facts.target = await mainBranch(main, session?.base);
  if (facts.target) {
    const t = await targetRef(main, facts.target, remotes);
    facts.remoteMissing = t.remoteMissing;
    if (t.ref) {
      const n = await tryGit(dir, ['rev-list', '--count', `${t.ref}..HEAD`]);
      facts.unmerged = n == null || !/^\d+$/.test(n) ? null : Number(n);
    }
  }
  return facts;
}

/** 删到一半的墓碑目录（<名字>.reclaiming） */
const TOMB = '.reclaiming';

/** 扫一个项目的 worktree 目录（只看 Awen 自己的 ~/.errand/wt/<项目>/ 下面） */
export async function scanProject(
  project: ProjectConfig,
  sessions: ReclaimSession[],
  isRunning: (id: string) => boolean,
  opts: InspectOpts & { manual?: boolean } = {},
): Promise<PlanItem[]> {
  const root = worktreeRoot(project);
  let names: string[];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(TOMB)).map((d) => d.name);
  } catch {
    return [];
  }
  const main = project.path;
  const registered = await registeredWorktrees(main);
  const bySession = new Map<string, ReclaimSession>();
  for (const s of sessions) if (s.projectId === project.id) bySession.set(realOr(worktreePath(project, s.sessionId)), s);
  const remotes = ((await tryGit(main, ['remote'])) ?? '').split('\n').filter(Boolean);
  const items: PlanItem[] = [];
  const now = Date.now();
  for (const name of names) {
    const dir = path.join(root, name);
    const key = realOr(dir);
    const session = bySession.get(key);
    const reg = registered.get(key);
    let createdAt: number | undefined;
    let mtime: number | undefined;
    try {
      const st = fs.statSync(dir);
      createdAt = Math.round(st.birthtimeMs || st.ctimeMs);
      mtime = Math.round(st.mtimeMs);
    } catch {}
    const facts = await inspect(main, dir, reg, session, remotes, isRunning, opts);
    const branch = facts.branch;
    const reasons = blockReasons(facts, { manual: opts.manual });
    const size = cachedSize(dir);
    const lastRunAt = session?.lastRunAt ?? mtime ?? createdAt;
    const closed = !!session && (session.archived || session.taskClosed);
    const running = facts.running || !!session?.busy;
    items.push({
      projectId: project.id,
      path: dir,
      ...(session ? { sessionId: session.sessionId, title: session.title } : {}),
      ...(branch || session?.branch ? { branch: branch || session?.branch } : {}),
      safe: reasons.length === 0,
      reasons,
      ...(facts.dirty != null ? { dirty: facts.dirty } : {}),
      ...(facts.unmerged != null ? { unmerged: facts.unmerged } : {}),
      ...(facts.target ? { target: facts.target } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(lastRunAt ? { lastRunAt } : {}),
      ...(size ? { bytes: size.bytes, sharedBytes: size.shared, sizedAt: size.at } : {}),
      state: running ? 'running' : closed ? 'closed' : lastRunAt && now - lastRunAt < RECENT_MS ? 'recent' : 'idle',
      ...(facts.pinned ? { pinned: true } : {}),
      closed,
      ...(session?.closedAt ? { closedAt: session.closedAt } : {}),
    });
  }
  return items;
}

/** 把目录里的只读文件改成可写（Windows 上只读文件删不掉）；不跟随符号链接 */
function makeWritable(dir: string) {
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      fs.chmodSync(d, 0o777);
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (!e.isSymbolicLink())
        try {
          fs.chmodSync(p, 0o666);
        } catch {}
    }
  }
}

/** git 因为文件读写问题删不掉（可以兜底删目录）；别的原因（有改动、锁定、子模块……）一律不删 */
export const ioFailure = (msg: string) =>
  /Permission denied|Access is denied|Filename too long|Directory not empty|unable to unlink|cannot remove|being used by another process|resource busy|EBUSY|EPERM|EACCES|ENAMETOOLONG|ENOTEMPTY/i.test(msg) &&
  !/submodule|modified or untracked|contains modified|is dirty|locked/i.test(msg);

/** 删之前先改名成墓碑（同一个目录里，git worktree move）：文件被占用时改名失败，原样不动；删到一半失败时留下的是墓碑，会话目录已经没了，下次继续聊会按分支重建 */
export async function removeWorktree(main: string, dir: string, o: { force?: boolean } = {}): Promise<void> {
  const tomb = dir + TOMB;
  if (fs.existsSync(tomb)) await finishTomb(main, tomb);
  try {
    await gitRun(main, ['-c', 'core.longpaths=true', 'worktree', 'move', dir, tomb]);
  } catch (err) {
    throw new Error(`没删（改名失败，可能有程序占用着文件）：${(err as Error).message}`);
  }
  await finishTomb(main, tomb, o.force);
}

/** 删掉墓碑：git worktree remove（force：改动已经存了快照，加 --force）；文件读写问题删不掉时复查干净后兜底删目录、prune */
async function finishTomb(main: string, tomb: string, force = false): Promise<void> {
  // git worktree remove / rmSync 前先拆掉指向外部的链接（git 会顺着 junction 删到目标里去）
  if (fs.existsSync(tomb)) removeExternalLinks(tomb);
  try {
    await gitRun(main, ['-c', 'core.longpaths=true', 'worktree', 'remove', ...(force ? ['--force'] : []), tomb]);
    return;
  } catch (err) {
    const msg = (err as Error).message;
    if (fs.existsSync(tomb) && !ioFailure(msg)) throw new Error(`git 拒绝删除：${msg}`);
    console.warn(`[reclaim] git worktree remove ${tomb} 失败（${msg}），改为直接删除这个已核实的 worktree 目录`);
  }
  if (!fs.existsSync(tomb)) return void (await tryGit(main, ['worktree', 'prune']));
  // git 删到一半：里面不能有未提交的改动（git 状态读不到时，只有工作区文件已经删光才继续）
  if (!force && fs.existsSync(path.join(tomb, '.git'))) {
    const st = await tryGit(tomb, ['status', '--porcelain', '--untracked-files=normal']);
    if (st == null || st.split('\n').some((l) => l && !l.startsWith(' D') && !l.startsWith('D '))) throw new Error('删除前复查发现有改动或读不到状态，没删');
  }
  try {
    fs.rmSync(tomb, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    makeWritable(tomb);
    fs.rmSync(tomb, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 });
  }
  await tryGit(main, ['worktree', 'prune']);
}

/** 正在删的会话：工人要开始时等删完（再按分支重建） */
const reclaiming = new Map<string, Promise<void>>();
export async function waitReclaim(sessionId: string): Promise<void> {
  await reclaiming.get(sessionId);
}

export const reclaimLogFile = () => path.join(awenHome(), 'logs', 'worktree-reclaim.log');

function log(entry: Record<string, unknown>) {
  try {
    fs.mkdirSync(path.dirname(reclaimLogFile()), { recursive: true });
    fs.appendFileSync(reclaimLogFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch (err) {
    console.warn(`[reclaim] 写日志失败：${(err as Error).message}`);
  }
}

/** 上次删到一半留下的墓碑：接着删（改名前已经核实过安全；删前还会复查没有改动） */
async function finishTombs(project: ProjectConfig, warn: string[]) {
  let names: string[] = [];
  try {
    names = fs.readdirSync(worktreeRoot(project), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name.endsWith(TOMB)).map((d) => d.name);
  } catch {}
  for (const n of names) {
    const tomb = path.join(worktreeRoot(project), n);
    try {
      await finishTomb(project.path, tomb);
      log({ action: 'removed', mode: 'retry', path: tomb, project: project.id, reason: '上次删到一半，接着删完' });
    } catch (err) {
      warn.push(`${tomb} 上次没删完：${(err as Error).message}`);
    }
  }
}

/** 自动收起：默认开（config.json 的 disk.autoReclaim=false 或环境变量可以关）。关着时只在空间紧张时收 */
export function autoReclaimOn(): boolean {
  return getDiskSettings().autoReclaim ?? true;
}

// ---------------- 保留（钉住）----------------

const pinFile = () => path.join(awenHome(), 'wt-pinned.json');
let pins: Set<string> | undefined;
function loadPins(): Set<string> {
  if (pins) return pins;
  try {
    const raw = JSON.parse(fs.readFileSync(pinFile(), 'utf8'));
    pins = new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    pins = new Set();
  }
  return pins;
}
export const isPinned = (sessionId: string) => loadPins().has(sessionId);
/** 设为保留 / 取消（保留的不自动收起，你手动收起照收） */
export function pinSession(sessionId: string, pinned: boolean) {
  const p = loadPins();
  if (pinned) p.add(sessionId);
  else p.delete(sessionId);
  fs.mkdirSync(path.dirname(pinFile()), { recursive: true });
  fs.writeFileSync(pinFile(), JSON.stringify([...p]));
}
/** 测试用：重新读文件 */
export function resetPinsCache() {
  pins = undefined;
}

// ---------------- 账本：收起了哪些、快照号（relay 没收到时补发） ----------------

export interface StowRecord {
  at: number;
  sessionId: string;
  projectId: string;
  path: string;
  title?: string;
  branch?: string;
  snapshot?: string;
  unmerged?: number;
  why?: string;
  /** 删前后盘剩余的差（实际腾出的空间；放回预备池的为 0） */
  freed?: number;
  /** 统计的实占 */
  bytes?: number;
  recycled?: boolean;
}

export const stowLedgerFile = () => path.join(awenHome(), 'stowed.jsonl');

function appendLedger(r: StowRecord) {
  try {
    fs.mkdirSync(path.dirname(stowLedgerFile()), { recursive: true });
    fs.appendFileSync(stowLedgerFile(), JSON.stringify(r) + '\n');
    // 只留最近 500 条
    const lines = fs.readFileSync(stowLedgerFile(), 'utf8').split('\n').filter(Boolean);
    if (lines.length > 600) fs.writeFileSync(stowLedgerFile(), lines.slice(-500).join('\n') + '\n');
  } catch (err) {
    console.warn(`[reclaim] 写账本失败：${(err as Error).message}`);
  }
}

/** 账本（新 → 旧）；同一个会话只留最新一条 */
export function readLedger(limit = 500): StowRecord[] {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(stowLedgerFile(), 'utf8').split('\n').filter(Boolean);
  } catch {}
  const out: StowRecord[] = [];
  const seen = new Set<string>();
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const r = JSON.parse(lines[i]) as StowRecord;
      if (!r?.sessionId || seen.has(r.sessionId)) continue;
      seen.add(r.sessionId);
      out.push(r);
    } catch {}
  }
  return out;
}

/** 收起了、但 relay 还没记成“已收起”的（目录确实不在了）：转成回收结果补发给 relay */
export function pendingStowed(sessions: ReclaimSession[]): ReclaimItem[] {
  const by = new Map(sessions.map((s) => [s.sessionId, s]));
  return readLedger()
    .filter((r) => {
      const s = by.get(r.sessionId);
      // relay 没记成已收起，或者记的快照不是这次的
      return !!s && (!s.removed || (!!r.snapshot && r.snapshot !== s.restore)) && !fs.existsSync(r.path);
    })
    .map((r) => ({
      projectId: r.projectId,
      path: r.path,
      sessionId: r.sessionId,
      title: r.title,
      branch: r.branch,
      safe: true,
      reasons: [],
      removed: true,
      ...(r.snapshot ? { snapshot: r.snapshot } : {}),
      ...(r.unmerged != null ? { unmerged: r.unmerged } : {}),
      ...(r.why ? { why: r.why } : {}),
    }));
}

export interface ReclaimOptions {
  dryRun: boolean;
  auto?: boolean;
  isRunning: (sessionId: string) => boolean;
  /** 删之前（比如关掉这个会话的终端；只在你手动收起时用） */
  beforeRemove?: (sessionId: string) => Promise<void>;
  /** 开着终端的会话（自动收起不碰它） */
  hasTerminal?: (sessionId: string) => boolean;
  /** 只收这几个路径（你在界面上选的）；不写就是计划里的全部 */
  only?: string[];
  /** 手动收起 only 里的：不看关闭 / 闲置，只看硬性豁免 */
  force?: boolean;
  /** 空间紧张程度、还要腾出多少（自动收起时 diskmonitor 算好传进来） */
  pressure?: 'ok' | 'warn' | 'critical';
  need?: number;
  /** Unity 编辑器正打开的目录（不传就现查） */
  unityDirs?: string[];
  /** 测试用：盘剩余（算实际腾出多少） */
  freeBytes?: (dir: string) => number | undefined;
}

let busy: Promise<ReclaimReport> | undefined;

/** 扫描所有项目、按计划收起（dryRun 只列出）。同一时间只跑一次 */
export function reclaimWorktrees(projects: ProjectConfig[], sessions: ReclaimSession[], opts: ReclaimOptions): Promise<ReclaimReport> {
  if (busy) return busy.then(() => reclaimWorktrees(projects, sessions, opts));
  const p = doReclaim(projects, sessions, opts).finally(() => {
    if (busy === p) busy = undefined;
  });
  busy = p;
  return p;
}

/** Unity 编辑器正打开的项目目录（真实路径；读不到就当没有） */
async function unityOpenDirs(): Promise<string[]> {
  try {
    const { listUnityProcs } = await import('./unityguard');
    return (await listUnityProcs()).map((u) => u.projectPath).filter((x): x is string => !!x);
  } catch {
    return [];
  }
}

const defaultFree = (dir: string) => {
  try {
    const st = fs.statfsSync(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return undefined;
  }
};

async function doReclaim(projects: ProjectConfig[], sessions: ReclaimSession[], opts: ReclaimOptions): Promise<ReclaimReport> {
  const items: PlanItem[] = [];
  const byId = new Map<string, ProjectConfig>();
  const tombWarn: string[] = [];
  const manual = !!opts.force;
  const unityDirs = new Set((opts.unityDirs ?? (await unityOpenDirs())).map(realOr));
  // 自动收起不碰开着终端的会话；手动收起会先关掉终端
  const scanOpts: InspectOpts & { manual?: boolean } = { ...(manual ? {} : { hasTerminal: opts.hasTerminal }), unityDirs, manual };
  for (const project of projects) {
    if (project.chat) continue;
    byId.set(project.id, project);
    if (!opts.dryRun) await finishTombs(project, tombWarn);
    items.push(...(await scanProject(project, sessions, opts.isRunning, scanOpts)));
  }
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const ds = getDiskSettings();
  const ctx: PlanCtx = {
    now: Date.now(),
    closeMs: ds.closeMs,
    idleMs: ds.idleMs,
    limit: ds.maxWorktrees,
    auto: autoReclaimOn(),
    pressure: opts.pressure ?? 'ok',
    need: opts.need ?? 0,
  };
  const planned = planStow(items, ctx, (id) => names.get(id) ?? id);
  const warnings = [...planned.warnings, ...tombWarn];
  const only = opts.only ? new Set(opts.only.map(String)) : undefined;
  // 手动：你选的那些（没被拦的）都收；自动：按计划
  const remove = manual ? items.filter((x) => only?.has(x.path) && !x.reasons.length) : planned.remove.filter((x) => !only || only.has(x.path));
  if (manual) for (const x of remove) x.why = '你手动收起';
  if (!opts.dryRun) {
    for (const it of remove) await stowOne(byId.get(it.projectId)!, it, sessions, opts, scanOpts);
    for (const w of warnings) log({ action: 'warn', mode: opts.auto ? 'auto' : 'manual', text: w });
  }
  const stowed = readLedger(20).map((r) => ({ at: r.at, sessionId: r.sessionId, projectId: r.projectId, title: r.title, why: r.why, snapshot: r.snapshot, bytes: r.freed || r.bytes, recycled: r.recycled }));
  const pool = poolCounts(projects);
  // 给界面的条目：去掉内部字段
  const out: ReclaimItem[] = items.map(({ closed: _c, closedAt: _ca, ...x }) => x);
  return { dryRun: opts.dryRun, ...(opts.auto ? { auto: true } : {}), at: Date.now(), items: out, warnings, ...(pool.length ? { pool } : {}), stowed };
}

/** 收起一个：删前再查 → 存快照 → 保住提交 → 记账 → 放回池子或删目录 */
async function stowOne(project: ProjectConfig, it: PlanItem, sessions: ReclaimSession[], opts: ReclaimOptions, scanOpts: InspectOpts & { manual?: boolean }) {
  const session = sessions.find((x) => x.sessionId === it.sessionId);
  const remotes = ((await tryGit(project.path, ['remote'])) ?? '').split('\n').filter(Boolean);
  const reg = (await registeredWorktrees(project.path)).get(realOr(it.path));
  const facts = await inspect(project.path, it.path, reg, session, remotes, opts.isRunning, scanOpts);
  const again = blockReasons(facts, { manual: scanOpts.manual });
  if (again.length || !it.sessionId || reclaiming.has(it.sessionId) || opts.isRunning(it.sessionId)) {
    it.safe = false;
    it.reasons = again.length ? again : opts.isRunning(it.sessionId ?? '') ? ['正在运行'] : ['正在收起'];
    it.plan = 'never';
    it.planText = it.reasons[0];
    return;
  }
  const sid = it.sessionId;
  let done!: () => void;
  let recycled = false;
  let snap: string | undefined;
  const freeOf = opts.freeBytes ?? defaultFree;
  const before = freeOf(path.dirname(it.path));
  reclaiming.set(sid, new Promise<void>((r) => (done = r)));
  try {
    await opts.beforeRemove?.(sid);
    if (facts.dirty) {
      snap = await snapshot(it.path, `errand: 收起工作目录前的快照（${it.why ?? ''}）`);
      // 核对：快照提交在、引用在，才删
      if ((await tryGit(project.path, ['cat-file', '-e', `${snap}^{commit}`])) == null) throw new Error('快照没存上，没删');
      if ((await tryGit(project.path, ['rev-parse', '--verify', '-q', `refs/remote-claude/snapshots/${snap}`])) == null) throw new Error('快照引用没建上，没删');
    }
    // HEAD 不在分支上：建一个分支保住提交
    let branch = facts.branch;
    if (!branch && (await tryGit(it.path, ['rev-parse', '--verify', '-q', 'HEAD'])) != null) {
      branch = `errand/keep-${sid.replace(/-/g, '').slice(0, 8)}`;
      await gitRun(it.path, ['branch', '-f', branch, 'HEAD']);
    }
    it.branch = branch ?? it.branch;
    // 先记账再删：电脑掉线 / relay 没收到也能补发快照号
    appendLedger({ at: Date.now(), sessionId: sid, projectId: it.projectId, path: it.path, title: it.title, branch: it.branch, snapshot: snap, unmerged: facts.unmerged ?? undefined, why: it.why, bytes: it.bytes });
    // 干净的慢项目放回预备池给下个会话复用（见 wtpool.ts），否则删掉
    if (!facts.dirty) recycled = await recycleWorktree(project, it.path, '收起');
    if (!recycled) await removeWorktree(project.path, it.path, { force: !!snap });
    it.removed = true;
    if (snap) it.snapshot = snap;
    forgetSize(it.path);
    console.log(`[reclaim] 已收起 ${it.path}（${it.title ?? sid}；${it.why ?? ''}${snap ? `；快照 ${snap.slice(0, 7)}` : ''}）`);
  } catch (err) {
    it.error = (err as Error).message;
    console.warn(`[reclaim] 收起 ${it.path} 失败：${it.error}`);
  } finally {
    reclaiming.delete(sid);
    done();
  }
  const after = freeOf(path.dirname(it.path));
  const freed = before != null && after != null ? Math.max(0, after - before) : undefined;
  if (it.removed) appendLedger({ at: Date.now(), sessionId: sid, projectId: it.projectId, path: it.path, title: it.title, branch: it.branch, snapshot: snap, unmerged: facts.unmerged ?? undefined, why: it.why, bytes: it.bytes, ...(freed != null ? { freed } : {}), ...(recycled ? { recycled } : {}) });
  log({
    action: it.removed ? (recycled ? 'recycled' : 'removed') : 'remove_failed',
    mode: opts.auto ? 'auto' : 'manual',
    path: it.path,
    project: it.projectId,
    session: sid,
    title: it.title,
    branch: it.branch,
    reason: it.why,
    snapshot: snap,
    checks: { dirty: facts.dirty, unmerged: facts.unmerged, target: facts.target },
    ...(it.bytes != null ? { bytes: it.bytes } : {}),
    ...(freed != null ? { freed } : {}),
    ...(it.error ? { error: it.error } : {}),
  });
}
