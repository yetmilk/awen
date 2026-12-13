// worktree 回收：只删同时满足下面所有条件的 worktree，其余一律只上报不删——
//   1. 是这个项目用 git 登记过的 worktree，并且在 Awen 的 worktree 目录里（不碰未知目录）；
//   2. 对得上一个会话，且会话已归档或它的事项已关闭；工人没在跑；
//   3. 没有未提交的改动（含未跟踪文件）；
//   4. HEAD 的提交都已在主分支里（有远端时按远端的主分支算，也就保证了已推送）。
// 删除先 git worktree move 到同目录下的 <名字>.reclaiming（文件被占用时改名就失败，什么都不动），再 git worktree remove（不加 --force）；
// git 因为文件读写问题（Windows 只读文件、长路径、占用）删不掉时，才对这个已核实过的目录兜底删除，再 git worktree prune。
// 删除期间这个会话的工人要开始的话，等删完再按分支重建（见 waitReclaim）。被忽略的文件（.env 副本、Unity 的 Library 等）随 worktree 一起删，和归档清理一样。
// 每次删除（和删除失败）都写进 ~/.errand/logs/worktree-reclaim.log。

import fs from 'node:fs';
import path from 'node:path';
import type { ReclaimItem, ReclaimReport, ReclaimSession } from '../../shared/protocol';
import type { ProjectConfig } from './config';
import { awenHome, getDiskSettings } from './diskguard';
import { gitRun } from './git';
import { removeExternalLinks } from './worktreelinks';
import { worktreePath, worktreeRoot } from './workspace';

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** 判断安全条件用到的事实（scan 收集，单独拿出来方便测试） */
export interface ReclaimFacts {
  /** git worktree list 里有它 */
  registered: boolean;
  session?: ReclaimSession;
  running: boolean;
  /** 未提交改动数；null 表示读不到 */
  dirty: number | null;
  /** 对比的主分支；没找到为 undefined */
  target?: string;
  /** HEAD 上不在主分支里的提交数；null 表示算不出 */
  unmerged: number | null;
  /** 有远端但远端没有主分支（没法确认已推送） */
  remoteMissing?: boolean;
  locked?: boolean;
  /** 开着终端（自动回收时不删，免得把你正在用的终端关掉） */
  terminal?: boolean;
}

/** 不能删的原因；空数组表示符合全部安全条件 */
export function unsafeReasons(f: ReclaimFacts): string[] {
  const r: string[] = [];
  if (!f.registered) r.push('不是这个项目登记的 worktree（未知目录不删）');
  if (f.locked) r.push('worktree 被锁定（git worktree lock）');
  if (!f.session) r.push('找不到对应的会话，不能确认已归档');
  else if (!f.session.archived && !f.session.taskClosed) r.push('会话没归档、事项也没关闭');
  if (f.running || f.session?.busy) r.push('工人正在运行');
  if (f.terminal) r.push('开着终端');
  if (f.dirty === null) r.push('读不到 git 状态');
  else if (f.dirty > 0) r.push(`有 ${f.dirty} 处未提交的改动`);
  if (!f.target) r.push('找不到主分支，没法确认已合并');
  else if (f.remoteMissing) r.push(`远端没有 ${f.target}，没法确认已推送`);
  else if (f.unmerged === null) r.push(`没法和 ${f.target} 比较`);
  else if (f.unmerged > 0) r.push(`有 ${f.unmerged} 个提交没合进 ${f.target}（或没推送）`);
  return r;
}

/** 每个项目：先回收符合条件的最旧者；回收后还超上限就告警。返回要删的路径（按创建时间从旧到新）和告警 */
export function planReclaim(items: ReclaimItem[], limit: number, projectName: (id: string) => string): { remove: ReclaimItem[]; warnings: string[] } {
  const remove: ReclaimItem[] = [];
  const warnings: string[] = [];
  const byProject = new Map<string, ReclaimItem[]>();
  for (const it of items) byProject.set(it.projectId, [...(byProject.get(it.projectId) ?? []), it]);
  for (const [pid, list] of byProject) {
    const sorted = [...list].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    const safe = sorted.filter((x) => x.safe);
    remove.push(...safe);
    const left = list.length - safe.length;
    if (left > limit) {
      const kept = sorted.filter((x) => !x.safe);
      const risky = kept.filter((x) => x.reasons.some((r) => /未提交|没合进|没法确认已推送/.test(r))).length;
      warnings.push(
        `${projectName(pid)}：有 ${left} 个 worktree 不符合回收条件，超过上限 ${limit} 个` +
          `${risky ? `（其中 ${risky} 个有未提交的改动或未合并的提交，不会自动删）` : ''}，请看看哪些会话可以归档 / 合并`,
      );
    }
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

/** 查一个 worktree 的事实（扫描时、删除前各查一次） */
async function inspect(
  main: string,
  dir: string,
  reg: { locked: boolean } | undefined,
  session: ReclaimSession | undefined,
  remotes: string[],
  isRunning: (id: string) => boolean,
  opts: { hasTerminal?: (id: string) => boolean },
): Promise<ReclaimFacts & { branch?: string }> {
  const facts: ReclaimFacts & { branch?: string } = {
    registered: !!reg,
    locked: reg?.locked,
    session,
    running: !!session && isRunning(session.sessionId),
    terminal: !!session && !!opts.hasTerminal?.(session.sessionId),
    dirty: null,
    unmerged: null,
  };
  if (!reg) return facts;
  facts.branch = (await tryGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])) || undefined;
  const st = await tryGit(dir, ['status', '--porcelain', '--untracked-files=normal']);
  facts.dirty = st == null ? null : st.split('\n').filter(Boolean).length;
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
  opts: { hasTerminal?: (id: string) => boolean } = {},
): Promise<ReclaimItem[]> {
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
  const items: ReclaimItem[] = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const key = realOr(dir);
    const session = bySession.get(key);
    const reg = registered.get(key);
    let createdAt: number | undefined;
    try {
      const st = fs.statSync(dir);
      createdAt = Math.round(st.birthtimeMs || st.ctimeMs);
    } catch {}
    const facts = await inspect(main, dir, reg, session, remotes, isRunning, opts);
    const branch = facts.branch;
    const reasons = unsafeReasons(facts);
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
export async function removeWorktree(main: string, dir: string): Promise<void> {
  const tomb = dir + TOMB;
  if (fs.existsSync(tomb)) await finishTomb(main, tomb);
  try {
    await gitRun(main, ['-c', 'core.longpaths=true', 'worktree', 'move', dir, tomb]);
  } catch (err) {
    throw new Error(`没删（改名失败，可能有程序占用着文件）：${(err as Error).message}`);
  }
  await finishTomb(main, tomb);
}

/** 删掉墓碑：git worktree remove（不加 --force）；文件读写问题删不掉时复查干净后兜底删目录、prune */
async function finishTomb(main: string, tomb: string): Promise<void> {
  // git worktree remove / rmSync 前先拆掉指向外部的链接（git 会顺着 junction 删到目标里去）
  if (fs.existsSync(tomb)) removeExternalLinks(tomb);
  try {
    await gitRun(main, ['-c', 'core.longpaths=true', 'worktree', 'remove', tomb]);
    return;
  } catch (err) {
    const msg = (err as Error).message;
    if (fs.existsSync(tomb) && !ioFailure(msg)) throw new Error(`git 拒绝删除：${msg}`);
    console.warn(`[reclaim] git worktree remove ${tomb} 失败（${msg}），改为直接删除这个已核实的 worktree 目录`);
  }
  if (!fs.existsSync(tomb)) return void (await tryGit(main, ['worktree', 'prune']));
  // git 删到一半：里面不能有未提交的改动（git 状态读不到时，只有工作区文件已经删光才继续）
  if (fs.existsSync(path.join(tomb, '.git'))) {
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

/** 手动清理过一次（非预演）之后，自动回收默认打开 */
const confirmFile = () => path.join(awenHome(), 'reclaim-confirmed');
export function autoReclaimOn(): boolean {
  const s = getDiskSettings().autoReclaim;
  return s ?? fs.existsSync(confirmFile());
}

export interface ReclaimOptions {
  dryRun: boolean;
  auto?: boolean;
  isRunning: (sessionId: string) => boolean;
  /** 删之前（比如关掉这个会话的终端；只在你手动确认的清理里用） */
  beforeRemove?: (sessionId: string) => Promise<void>;
  /** 开着终端的会话（自动回收不删它） */
  hasTerminal?: (sessionId: string) => boolean;
  /** 只删这几个路径（你在预演里看到、确认的那些）；不写就是所有符合条件的 */
  only?: string[];
}

let busy: Promise<ReclaimReport> | undefined;

/** 扫描所有项目、按计划回收（dryRun 只列出）。同一时间只跑一次 */
export function reclaimWorktrees(projects: ProjectConfig[], sessions: ReclaimSession[], opts: ReclaimOptions): Promise<ReclaimReport> {
  if (busy) return busy.then(() => reclaimWorktrees(projects, sessions, opts));
  const p = doReclaim(projects, sessions, opts).finally(() => {
    if (busy === p) busy = undefined;
  });
  busy = p;
  return p;
}

async function doReclaim(projects: ProjectConfig[], sessions: ReclaimSession[], opts: ReclaimOptions): Promise<ReclaimReport> {
  const items: ReclaimItem[] = [];
  const byId = new Map<string, ProjectConfig>();
  const tombWarn: string[] = [];
  // 自动回收不碰开着终端的会话；你手动确认的清理会先关掉终端
  const scanOpts = opts.auto ? { hasTerminal: opts.hasTerminal } : {};
  for (const project of projects) {
    if (project.chat) continue;
    byId.set(project.id, project);
    if (!opts.dryRun) await finishTombs(project, tombWarn);
    items.push(...(await scanProject(project, sessions, opts.isRunning, scanOpts)));
  }
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const { remove, warnings } = planReclaim(items, getDiskSettings().maxWorktrees, (id) => names.get(id) ?? id);
  warnings.push(...tombWarn);
  const only = opts.only ? new Set(opts.only.map(String)) : undefined;
  if (!opts.dryRun) {
    for (const it of remove) {
      if (only && !only.has(it.path)) continue;
      const project = byId.get(it.projectId)!;
      const session = sessions.find((x) => x.sessionId === it.sessionId);
      // 删之前马上再查一遍（工人可能刚开始跑、刚提交）；查完同步登记“正在删”，之后工人要开始就会等删完
      const remotes = ((await tryGit(project.path, ['remote'])) ?? '').split('\n').filter(Boolean);
      const reg = (await registeredWorktrees(project.path)).get(realOr(it.path));
      const again = unsafeReasons(await inspect(project.path, it.path, reg, session, remotes, opts.isRunning, scanOpts));
      if (again.length || !it.sessionId || reclaiming.has(it.sessionId) || opts.isRunning(it.sessionId)) {
        it.safe = false;
        it.reasons = again.length ? again : opts.isRunning(it.sessionId ?? '') ? ['工人正在运行'] : ['正在删'];
        continue;
      }
      let done!: () => void;
      reclaiming.set(it.sessionId, new Promise<void>((r) => (done = r)));
      try {
        await opts.beforeRemove?.(it.sessionId);
        await removeWorktree(project.path, it.path);
        it.removed = true;
        console.log(`[reclaim] 已删除 worktree ${it.path}（${it.title ?? it.sessionId ?? ''}）`);
      } catch (err) {
        it.error = (err as Error).message;
        console.warn(`[reclaim] 删除 ${it.path} 失败：${it.error}`);
      } finally {
        reclaiming.delete(it.sessionId);
        done();
      }
      log({
        action: it.removed ? 'removed' : 'remove_failed',
        mode: opts.auto ? 'auto' : 'manual',
        path: it.path,
        project: it.projectId,
        session: it.sessionId,
        title: it.title,
        branch: it.branch,
        reason: '会话已归档 / 事项已关闭，没有未提交改动，提交都已合进主分支',
        checks: { dirty: it.dirty, unmerged: it.unmerged, target: it.target },
        ...(it.error ? { error: it.error } : {}),
      });
    }
    if (!opts.auto) {
      try {
        fs.mkdirSync(awenHome(), { recursive: true });
        fs.writeFileSync(confirmFile(), new Date().toISOString() + '\n');
      } catch {}
    }
    for (const w of warnings) log({ action: 'warn', mode: opts.auto ? 'auto' : 'manual', text: w });
  }
  return { dryRun: opts.dryRun, ...(opts.auto ? { auto: true } : {}), at: Date.now(), items, warnings };
}
