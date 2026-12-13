// 工人隔离（git worktree）、文件面板、提交 / 推送 / PR / 合并。
// 每个工人一个 worktree，放在项目目录之外的固定位置：~/.errand/wt/<项目 id>/<会话 id 前 8 位>，
// 路径由项目和会话 id 推算，agent 重启后也能找到；Claude 的会话记录按工作目录存，所以路径必须固定。
// （路径尽量短，避开 Windows 260 字符的限制）

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FsEntry, GitInfo, GitOp, VerifyResult, WorkspaceSpec, WorktreeCleanup } from '../../shared/protocol';
import { DEFAULT_COPY_IGNORED } from '../../shared/protocol';
import { CHAT_PROJECT, type ProjectConfig } from './config';
import { gitRun, hasHead, isGitRepo, restoreTree, snapshot, type GitRunOpts } from './git';
import { withNetRetry } from './netretry';
import { waitWorktreeSpace } from './diskguard';
import { awenHome } from './datahome';
import { removeExternalLinks } from './worktreelinks';

const safeSeg = (s: string, n: number) => s.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, n) || '_';

/** worktree 跟着数据目录走（ERRAND_HOME / config.json 的 dataDir，见 datahome.ts）；每次现读，config 加载后才定 */
export function worktreeRoot(project: ProjectConfig) {
  return path.join(awenHome(), 'wt', safeSeg(project.id, 24));
}

export function worktreePath(project: ProjectConfig, sessionId: string) {
  return path.join(worktreeRoot(project), safeSeg(sessionId.replace(/-/g, ''), 16));
}

/** 这个会话的工作目录：普通对话是自己的空文件夹；worktree 会话是自己的 worktree；其他（共用目录、老会话）是项目目录 */
export function workdir(project: ProjectConfig, sessionId: string | undefined, spec: WorkspaceSpec | undefined): string {
  if (project.chat) return sessionId ? path.join(CHAT_PROJECT.path, sessionId.replace(/[^\w-]/g, '_')) : project.path;
  if (spec?.mode === 'worktree' && sessionId) return worktreePath(project, sessionId);
  return project.path;
}

/** 工作目录必须已经存在（worktree 归档后被清理了就报错） */
export function existingWorkdir(project: ProjectConfig, sessionId: string | undefined, spec: WorkspaceSpec | undefined): string {
  const dir = workdir(project, sessionId, spec);
  if (!fs.existsSync(dir)) {
    if (spec?.mode === 'worktree') throw new Error('这个会话的 worktree 已清理（归档时），继续对话会重新建好');
    throw new Error(`目录不存在：${dir}`);
  }
  return dir;
}

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

async function currentBranch(cwd: string): Promise<string | undefined> {
  return (await tryGit(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])) || undefined;
}

async function branchExists(cwd: string, branch: string) {
  return (await tryGit(cwd, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])) != null;
}

/**
 * worktree 被切到了别的分支 cur 上时，把它切回会话分支 branch：
 * 只在会话分支不存在、或者会话分支的提交就在当前提交的历史里（切回去只是往前接上，不丢提交），
 * 并且会话分支没被别的目录用着时才做。用 checkout -B 指到当前提交，工作区的改动原样保留；cur 分支保留不删。
 * 切回了返回给时间线的说明，做不到返回 undefined。
 */
async function reclaimBranch(dir: string, branch: string, cur: string): Promise<string | undefined> {
  const head = await tryGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (!head) return undefined;
  if (await branchExists(dir, branch)) {
    const ok = await tryGit(dir, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, head]);
    if (ok == null) return undefined;
  }
  const list = await tryGit(dir, ['worktree', 'list', '--porcelain']);
  if (list == null) return undefined;
  const self = fs.realpathSync(dir);
  let wt = '';
  for (const line of list.split('\n')) {
    if (line.startsWith('worktree ')) wt = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) {
      let real = wt;
      try {
        real = fs.realpathSync(wt);
      } catch {}
      if (real !== self) return undefined;
    }
  }
  if ((await tryGit(dir, ['checkout', '-q', '-B', branch, head])) == null) return undefined;
  if ((await currentBranch(dir)) !== branch) return undefined;
  return `工作目录被切到了分支 ${cur} 上，已切回这个会话的分支 ${branch}（提交和没提交的改动都在，${cur} 分支保留）`;
}

async function dirtyCount(cwd: string, untracked = true, opts?: GitRunOpts): Promise<number> {
  const out = await gitRun(cwd, ['status', '--porcelain', untracked ? '--untracked-files=normal' : '--untracked-files=no'], undefined, opts);
  return out.split('\n').filter(Boolean).length;
}

/** git 不允许的分支名就换成 errand/<会话短 id> */
async function validBranch(cwd: string, branch: string | undefined, sessionId: string) {
  const fallback = `errand/${sessionId.replace(/-/g, '').slice(0, 8)}`;
  if (!branch) return fallback;
  return (await tryGit(cwd, ['check-ref-format', '--branch', branch])) ? branch : fallback;
}

/** 带进 worktree 的被忽略文件清单里的一项是否合法：相对路径、没有 ..、不是绝对路径或盘符、没有控制字符 */
export function validCopyPattern(raw: string): boolean {
  const pat = String(raw ?? '').trim();
  if (!pat || pat.length > 200 || /[\x00-\x1f]/.test(pat)) return false;
  if (/^[\\/]/.test(pat) || /^[A-Za-z]:/.test(pat)) return false;
  return !pat.split(/[\\/]/).some((seg) => seg === '..' || seg === '.');
}

/** src 到 main 之间（含 src 本身）有没有符号链接 / 目录联接 */
function hasLinkOnPath(main: string, rel: string): boolean {
  let cur = main;
  for (const seg of rel.split(/[\\/]/).filter(Boolean)) {
    cur = path.join(cur, seg);
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      return true; // 读不到就当作不安全
    }
  }
  return false;
}

/**
 * 把项目里配置的被忽略文件（.env、本地设置等）复制进 worktree；只支持最后一段带 * 的简单通配。
 * 清单来自网页（设置页），所以每一项都要检查：
 * - 必须是 git 确认被忽略的文件（没被忽略的文件复制进去会被 git add -A 提交、推送出去）；
 * - 路径上不能有符号链接，真实路径必须在项目目录里（防止 link/.ssh/id_rsa 这种把外面的文件带进来）；
 * - 复制文件夹时跳过里面的符号链接。
 */
async function copyIgnored(from: string, to: string, patterns: string[]): Promise<number> {
  let n = 0;
  const mainReal = fs.realpathSync(from);
  for (const raw of patterns) {
    if (!validCopyPattern(raw)) continue;
    const pat = String(raw).trim().replace(/\\/g, '/');
    const dir = path.posix.dirname(pat);
    const base = path.posix.basename(pat);
    if (dir !== '.' && dir.includes('*')) continue;
    const names: string[] = [];
    if (base.includes('*')) {
      const re = new RegExp('^' + base.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      if (dir !== '.' && hasLinkOnPath(from, dir)) continue;
      try {
        for (const name of fs.readdirSync(path.join(from, dir))) if (re.test(name)) names.push(name);
      } catch {}
    } else names.push(base);
    for (const name of names) {
      const rel = dir === '.' ? name : `${dir}/${name}`;
      const src = path.join(from, rel);
      const dst = path.join(to, rel);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      if (hasLinkOnPath(from, rel)) {
        console.warn(`[worktree] 跳过 ${rel}：路径上有符号链接`);
        continue;
      }
      let real: string;
      try {
        real = fs.realpathSync(src);
      } catch {
        continue;
      }
      const r = path.relative(mainReal, real);
      if (!r || r.startsWith('..') || path.isAbsolute(r)) continue;
      // 只复制 git 确认被忽略的（check-ignore 退出码 0 表示被忽略）
      if ((await tryGit(from, ['check-ignore', '-q', '--', rel])) == null) {
        console.warn(`[worktree] 跳过 ${rel}：不是被 git 忽略的文件`);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.cpSync(src, dst, { recursive: true, filter: (f) => !fs.lstatSync(f).isSymbolicLink() });
        n++;
      } catch (err) {
        console.warn(`[worktree] 复制 ${rel} 失败：${(err as Error).message}`);
      }
    }
  }
  return n;
}

/** worktree 正在建的标记（放在 worktree 目录旁边，建完删掉）：还在说明上次没建完 */
export function creatingMarker(dir: string) {
  return path.join(path.dirname(dir), `.${path.basename(dir)}.creating`);
}

/** 新建 / 重建 worktree 的 git 命令最长多久（Mac 上 11GB 的 Unity 工程实测 1–13 分钟） */
export const WORKTREE_ADD_TIMEOUT_MS = 45 * 60_000;

export interface PrepareOpts {
  /** 会话停止 / 启动超时：杀掉正在跑的 git，清理半成品 */
  signal?: AbortSignal;
  /** 时间线提示（要新建 worktree 时说一声） */
  notify?: (text: string) => void;
  /** 开始 / 结束等磁盘空间（runner 用来让启动看门狗不按“准备工作目录”的上限算） */
  onDiskWait?: (waiting: boolean) => void;
}

export interface PreparedWorkspace {
  cwd: string;
  mode: 'worktree' | 'shared';
  branch?: string;
  base?: string;
  created?: boolean;
  rebuilt?: boolean;
  copied?: number;
  mainDirty?: number;
  note?: string;
}

/**
 * 准备这个会话的工作目录。worktree 会话：已有就直接用；没有就新建（从项目当前分支切出新分支），
 * 归档后被清理的按原来的分支重建（分支被删了但有快照时，从快照的父提交重建）。
 * resume：已经有 Claude 会话记录（续聊），分支和快照都没了就报错。
 */
export async function prepareWorkspace(
  project: ProjectConfig,
  sessionId: string,
  spec: WorkspaceSpec | undefined,
  resume: boolean,
  opts: PrepareOpts = {},
): Promise<PreparedWorkspace> {
  opts.signal?.throwIfAborted();
  if (project.chat || !spec) return { cwd: workdir(project, sessionId, spec), mode: 'shared' };
  const main = project.path;
  if (spec.mode === 'shared') {
    // 第一轮在时间线上说明一下（之后每轮都一样，不再重复）
    if (resume) return { cwd: main, mode: 'shared' };
    const why = (await isGitRepo(main)) ? '这个项目设成了共用目录' : '这个项目不是 git 仓库，没有隔离';
    return { cwd: main, mode: 'shared', note: `${why}：工人在项目目录里干活，同一时间只跑一个，其他的排队` };
  }
  if (!(await isGitRepo(main))) return { cwd: main, mode: 'shared', note: '项目不是 git 仓库，在项目目录里干活' };
  const dir = worktreePath(project, sessionId);
  const branch = await validBranch(main, spec.branch, sessionId);
  const marker = creatingMarker(dir);
  if (fs.existsSync(marker)) {
    // 上次建到一半（电脑端重启 / 被停 / 超时杀掉了 git）：目录看着像 worktree，其实文件没检出全，工人还没在里面干过活，删掉重建
    console.warn(`[worktree] ${dir} 上次没建完，清理后重建`);
    opts.notify?.('这个会话的工作目录上次没建完（电脑端重启或被中断），清理后重建');
    await discardHalfWorktree(main, dir, undefined);
    fs.rmSync(marker, { force: true });
  }
  if (fs.existsSync(dir) && (await tryGit(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true') {
    // 已有的 worktree 必须属于这个仓库、在这个会话的分支上，才能接着用
    const common = await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const mainCommon = await tryGit(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const cur = await currentBranch(dir);
    if (!common || common !== mainCommon)
      throw new Error(`工作目录 ${dir} 不是这个仓库的，请检查后再继续`);
    if (cur !== branch) {
      // 工人自己切到了别的分支：能安全切回就切回（改动和提交都不丢），不能就报错让人来看
      const note = cur ? await reclaimBranch(dir, branch, cur) : undefined;
      if (!note) throw new Error(`工作目录 ${dir} 不是这个会话的（在 ${cur ?? '游离的 HEAD'} 上，应该是 ${branch}），请检查后再继续`);
      console.warn(`[worktree] ${dir}：${note}`);
      return { cwd: dir, mode: 'worktree', branch, note };
    }
    return { cwd: dir, mode: 'worktree', branch };
  }
  if (!(await hasHead(main))) return { cwd: main, mode: 'shared', note: '项目还没有任何提交，没法建 worktree，在项目目录里干活' };
  const hadBranch = await branchExists(main, branch);
  if (!hadBranch && !spec.restore && resume) throw new Error('这个会话已清理（分支也已删除），请新开一个会话');
  // 磁盘快写满就先等（不动任何文件，同时自动回收可以安全删除的 worktree），免得建到一半写满磁盘；空间回来接着建
  await waitWorktreeSpace(dir, { signal: opts.signal, notify: opts.notify, onWait: opts.onDiskWait });
  await tryGit(main, ['worktree', 'prune']);
  fs.rmSync(dir, { recursive: true, force: true }); // 残留的半截目录
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const base = await currentBranch(main);
  let created = false;
  let rebuilt = false;
  let copied = 0;
  // 大仓库（Unity 工程）检出要好几分钟：先在时间线上说一声，免得看起来像没动
  opts.notify?.(`正在${hadBranch || spec.restore ? '重建' : '新建'}这个会话的工作目录（git worktree），项目大的话要几分钟`);
  const add: GitRunOpts = { signal: opts.signal, timeoutMs: WORKTREE_ADD_TIMEOUT_MS };
  // 建完才删：电脑端在检出途中被重启的话，下次能认出这是半成品
  fs.writeFileSync(marker, `${new Date().toISOString()} ${sessionId}\n`);
  try {
    if (hadBranch) {
      await gitRun(main, ['worktree', 'add', dir, branch], undefined, add);
      rebuilt = true;
    } else if (spec.restore) {
      await gitRun(main, ['worktree', 'add', '-b', branch, dir, `${spec.restore}^`], undefined, add);
      rebuilt = true;
    } else {
      await gitRun(main, ['worktree', 'add', '-b', branch, dir, 'HEAD'], undefined, add);
      created = true;
    }
    opts.signal?.throwIfAborted();
    copied = await copyIgnored(main, dir, spec.copy ?? DEFAULT_COPY_IGNORED);
  } catch (err) {
    // 建到一半失败（比如磁盘写满）：清理半成品，免得留下占空间的半截目录和登记
    await discardHalfWorktree(main, dir, hadBranch ? undefined : branch);
    fs.rmSync(marker, { force: true });
    throw err;
  }
  fs.rmSync(marker, { force: true });
  if (spec.restore) {
    try {
      await restoreTree(dir, spec.restore);
    } catch (err) {
      console.warn(`[worktree] 恢复快照失败：${(err as Error).message}`);
    }
  }
  const mainDirty = created ? await dirtyCount(main, true, { signal: opts.signal, timeoutMs: 5 * 60_000 }).catch(() => 0) : undefined;
  console.log(`[worktree] ${created ? '新建' : '重建'} ${dir}（${branch}）`);
  return { cwd: dir, mode: 'worktree', branch, base, created, rebuilt, copied, mainDirty };
}

/** 建 worktree 失败后清理半成品：刚建的目录（我们自己建的，只在 worktree 目录里）和它的登记；newBranch：这次新建的分支（还没有任何提交，一起删掉） */
async function discardHalfWorktree(main: string, dir: string, newBranch: string | undefined) {
  try {
    removeExternalLinks(dir);
    if ((await tryGit(main, ['worktree', 'remove', '--force', dir])) == null) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    console.warn(`[worktree] 清理建了一半的 ${dir} 失败：${(err as Error).message}`);
  }
  await tryGit(main, ['worktree', 'prune']);
  // 新分支指向的就是切出来的提交（还没提交过），删掉不丢东西；有别的提交就保留
  if (newBranch && (await branchExists(main, newBranch))) {
    const ahead = await tryGit(main, ['rev-list', '--count', `HEAD..refs/heads/${newBranch}`]);
    if (ahead === '0') await tryGit(main, ['branch', '-D', newBranch]);
  }
  console.warn(`[worktree] 新建 ${dir} 失败，已清理半成品`);
}

/** 归档时清理 worktree：没提交的改动先存成快照（重建时恢复），再删目录；分支没有任何改动就一起删掉，否则保留 */
export async function cleanupWorktree(
  project: ProjectConfig,
  sessionId: string,
  branch: string,
  base: string | undefined,
): Promise<WorktreeCleanup> {
  const main = project.path;
  const dir = worktreePath(project, sessionId);
  let restore: string | undefined;
  if (fs.existsSync(dir)) {
    // 先拆掉指向外部的 junction / 符号链接：git worktree remove 会顺着 junction 把目标（比如主目录的 node_modules）删掉
    removeExternalLinks(dir);
    try {
      if ((await dirtyCount(dir)) > 0) restore = await snapshot(dir, 'errand: before worktree cleanup');
    } catch (err) {
      console.warn(`[worktree] 清理前保存快照失败：${(err as Error).message}`);
    }
    if ((await tryGit(main, ['worktree', 'remove', '--force', dir])) == null) fs.rmSync(dir, { recursive: true, force: true });
  }
  await tryGit(main, ['worktree', 'prune']);
  let unmerged = 0;
  let branchDeleted = false;
  if (await branchExists(main, branch)) {
    const target = base && (await branchExists(main, base)) ? base : 'HEAD';
    unmerged = Number(await tryGit(main, ['rev-list', '--count', `${target}..refs/heads/${branch}`])) || 0;
    if (!unmerged && !restore) {
      branchDeleted = (await tryGit(main, ['branch', '-D', branch])) != null;
    }
  } else branchDeleted = true;
  console.log(`[worktree] 已清理 ${dir}（分支 ${branch}${branchDeleted ? ' 已删除' : ` 保留，${unmerged} 个未合并提交`}）`);
  return { sessionId, restore, unmerged, branchDeleted };
}

/** 新会话页：主目录有几处没提交的改动 */
export async function projectInfo(project: ProjectConfig) {
  if (project.chat || !(await isGitRepo(project.path))) return { isGit: false, dirty: 0 };
  return { isGit: true, branch: await currentBranch(project.path), dirty: await dirtyCount(project.path) };
}

// ---------------- 文件面板 ----------------

const LIST_MAX = 2000;
const TEXT_MAX = 512 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store']);

const WIN = process.platform === 'win32';

/** x 在 root 里面（含 root 本身）；只按字面比较，不访问文件系统。Windows、macOS 的文件名不分大小写 */
function lexicallyUnder(x: string, root: string): boolean {
  const ci = WIN || process.platform === 'darwin';
  const rel = path.relative(ci ? root.toLowerCase() : root, ci ? x.toLowerCase() : x);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 路径里有没有 .git 这一段（不分大小写；Windows 会忽略结尾的点和空格，所以 ".git." 也算） */
const hasGitSegment = (p: string) => p.split(/[\\/]/).some((seg) => seg.toLowerCase().replace(/[. ]+$/, '') === '.git');

/**
 * 把相对路径（或工作目录内的完整路径）换成工作目录内的真实路径；跑到外面、进 .git 就报错。
 * 先只按字面检查（绝对路径、UNC 路径不在工作目录下直接拒绝，不碰文件系统，免得 Windows 去连 SMB 共享），
 * 再解析符号链接后检查一遍真实路径。
 */
export function inside(root: string, p: string | undefined): string {
  const raw = String(p ?? '').trim() || '.';
  if (/^[\\/]{2}/.test(raw) || raw.includes('\0')) throw new Error('只能查看工作目录里的文件');
  const rootAbs = path.resolve(root);
  const rootReal = fs.realpathSync.native(rootAbs);
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  if (!lexicallyUnder(abs, rootAbs) && !lexicallyUnder(abs, rootReal)) throw new Error('只能查看工作目录里的文件');
  if (hasGitSegment(path.relative(lexicallyUnder(abs, rootAbs) ? rootAbs : rootReal, abs))) throw new Error('不能查看 .git 里的文件');
  let real: string;
  try {
    real = fs.realpathSync.native(abs);
  } catch {
    real = abs; // 文件不存在：后面读的时候会报“不存在”
  }
  if (!lexicallyUnder(real, rootReal) && !lexicallyUnder(real, rootAbs)) throw new Error('只能查看工作目录里的文件');
  const rel = path.relative(lexicallyUnder(real, rootReal) ? rootReal : rootAbs, real);
  if (hasGitSegment(rel)) throw new Error('不能查看 .git 里的文件');
  return real;
}

const relOf = (root: string, abs: string) => path.relative(fs.realpathSync.native(root), abs).replaceAll('\\', '/');

export async function fsList(root: string, p?: string): Promise<{ path: string; entries: FsEntry[] }> {
  const dir = inside(root, p);
  const items = await fs.promises.readdir(dir, { withFileTypes: true });
  const entries: FsEntry[] = [];
  for (const e of items) {
    if (e.name === '.git') continue;
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) {
      try {
        isDir = fs.statSync(path.join(dir, e.name)).isDirectory();
      } catch {}
    }
    let size: number | undefined;
    if (!isDir) {
      try {
        size = fs.statSync(path.join(dir, e.name)).size;
      } catch {}
    }
    entries.push({ name: e.name, dir: isDir, size });
    if (entries.length >= LIST_MAX) break;
  }
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  return { path: relOf(root, dir), entries };
}

export async function fsRead(root: string, p?: string) {
  const file = inside(root, p);
  const st = await fs.promises.stat(file);
  if (st.isDirectory()) throw new Error('这是一个文件夹');
  const fh = await fs.promises.open(file, 'r');
  try {
    const len = Math.min(st.size, TEXT_MAX);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    if (buf.subarray(0, 8000).includes(0)) throw new Error('二进制文件，不能按文本显示');
    return { path: relOf(root, file), text: buf.toString('utf8'), size: st.size, truncated: st.size > TEXT_MAX };
  } finally {
    await fh.close();
  }
}

/** 按名字找文件（@ 引用、⌘K 跳转）：git 仓库用 ls-files（含未跟踪、不含被忽略），否则遍历目录 */
export async function fsSearch(root: string, query?: string): Promise<{ paths: string[] }> {
  const q = String(query ?? '').trim().toLowerCase();
  let all: string[] = [];
  if (await isGitRepo(root)) {
    all = (await gitRun(root, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  } else {
    const stack = [''];
    while (stack.length && all.length < 20000) {
      const rel = stack.pop()!;
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of items) {
        if (SKIP_DIRS.has(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) stack.push(r);
        else all.push(r);
      }
    }
  }
  if (!q) return { paths: all.slice(0, 50) };
  const scored = all
    .map((p) => {
      const lp = p.toLowerCase();
      const name = lp.slice(lp.lastIndexOf('/') + 1);
      const score = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : lp.includes(q) ? 3 : -1;
      return { p, score };
    })
    .filter((x) => x.score >= 0)
    .sort((a, b) => a.score - b.score || a.p.length - b.p.length);
  return { paths: scored.slice(0, 50).map((x) => x.p) };
}

// ---------------- 提交 / 推送 / PR / 合并 ----------------

function run(cmd: string, args: string[], cwd: string, timeout = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || stdout).trim() || err.message)) : resolve(stdout),
    );
  });
}

/** 走网络的 git 命令（fetch / ls-remote / push）：连接被断、超时这类瞬时错误自动重试（共 3 次，退避 2s / 6s） */
function runNet(args: string[], cwd: string, timeout?: number): Promise<string> {
  return withNetRetry(() => run('git', args, cwd, timeout));
}

let ghCache: { at: number; ok: boolean; reason?: string } | undefined;

/** gh 装了没、登录了没（结果缓存 5 分钟） */
async function ghStatus(cwd: string): Promise<{ ok: boolean; reason?: string }> {
  if (ghCache && Date.now() - ghCache.at < 5 * 60_000) return ghCache;
  try {
    await run('gh', ['auth', 'status'], cwd, 15_000);
    ghCache = { at: Date.now(), ok: true };
  } catch (err) {
    const msg = (err as NodeJS.ErrnoException).code === 'ENOENT' || /ENOENT|not found/i.test((err as Error).message)
      ? '这台电脑没装 gh（GitHub CLI）'
      : '这台电脑的 gh 还没登录（gh auth login）';
    ghCache = { at: Date.now(), ok: false, reason: msg };
  }
  return ghCache;
}

async function firstRemote(cwd: string): Promise<string | undefined> {
  const list = ((await tryGit(cwd, ['remote'])) ?? '').split('\n').filter(Boolean);
  return list.includes('origin') ? 'origin' : list[0];
}

/** 合并到本地主分支的前提：主目录没有未提交的改动，并且停在 base 分支上（allowDirty：工人分支的改动会先提交，不算） */
async function mergeBlocked(main: string, base: string | undefined, dir: string, allowDirty = false): Promise<string | undefined> {
  if (!base) return '不知道这个工人是从哪个分支切出来的';
  const cur = await currentBranch(main);
  if (cur !== base) return `主目录现在在 ${cur ?? '游离的 HEAD'} 上，不在 ${base} 上`;
  const n = await dirtyCount(main, false);
  if (n) return `主目录有 ${n} 处没提交的改动`;
  if (!allowDirty && (await dirtyCount(dir)) > 0) return '工人分支还有没提交的改动，先提交';
  return undefined;
}

/** 在 cwd 里合并 ref；有冲突就取消合并、报冲突（error.conflict），其他失败原样抛出 */
async function mergeOrAbort(cwd: string, ref: string, args: string[], what: string) {
  try {
    await gitRun(cwd, ['merge', ...args, '--no-edit', ref]);
  } catch (err) {
    const conflicts = ((await tryGit(cwd, ['diff', '--name-only', '--diff-filter=U'])) ?? '').split('\n').filter(Boolean);
    await tryGit(cwd, ['merge', '--abort']);
    if (conflicts.length)
      throw Object.assign(new Error(`${what}有冲突（${conflicts.slice(0, 5).join('、')}${conflicts.length > 5 ? ' 等' : ''}），已取消合并`), { conflict: true });
    throw err;
  }
}

async function isAncestor(cwd: string, a: string, b: string) {
  return (await tryGit(cwd, ['merge-base', '--is-ancestor', a, b])) != null;
}

/**
 * 一键收尾：提交工人分支上的改动 → 把远端最新的 base 合进工人分支 → 在主目录把工人分支合并到 base → 推送 base。
 * 任何一步有冲突就停（已取消那次合并，前面做完的步骤保留），交给你决定；推送前远端又变了就报错，不强推。
 */
async function ship(main: string, dir: string, base: string | undefined, cur: string | undefined, remote: string | undefined, message: string): Promise<{ text: string; commit?: string }> {
  if (!cur) throw new Error('只有在独立分支里干活的工人才能合并');
  const blocked = await mergeBlocked(main, base, dir, true);
  if (blocked) throw new Error(`不能合并：${blocked}`);
  const b = base!;
  const did: string[] = [];
  const stop = (err: unknown): never => {
    const e = err as Error & { conflict?: boolean };
    const head = did.length ? `${did.join('，')}；` : '';
    throw Object.assign(new Error(`${head}${e.message}`), { conflict: e.conflict });
  };
  // 1. 提交
  if (await dirtyCount(dir)) {
    const msg = message.trim();
    if (!msg) throw new Error('有没提交的改动，提交信息不能为空');
    await gitRun(dir, ['add', '-A']);
    await gitRun(dir, ['commit', '-q', '-m', msg]);
    did.push(`已提交 ${(await gitRun(dir, ['rev-parse', '--short', 'HEAD'])).trim()}`);
  }
  // 2. 远端的 base 比工人分支新：先合进工人分支（冲突在工人分支上解决，主目录不动）
  const remoteRef = remote ? `${remote}/${b}` : undefined;
  let hasRemoteBase = false;
  if (remote) {
    try {
      // 远端还没有这个分支：不用拉，直接推上去；其他失败（网络、权限）就停
      if ((await runNet(['ls-remote', '--heads', remote, `refs/heads/${b}`], dir)).trim()) {
        await runNet(['fetch', '-q', remote, `+refs/heads/${b}:refs/remotes/${remoteRef}`], dir);
        hasRemoteBase = true;
      }
    } catch (err) {
      stop(new Error(`拉取 ${remoteRef} 失败：${(err as Error).message}`));
    }
    // 远端的已经在工人分支或本地 base 里了，就不用合（下面合并到 base 时一起带上）
    if (hasRemoteBase && !(await isAncestor(dir, remoteRef!, 'HEAD')) && !(await isAncestor(dir, remoteRef!, b))) {
      await mergeOrAbort(dir, remoteRef!, [], `把远端 ${remoteRef} 合进 ${cur} `).catch(stop);
      did.push(`已把远端 ${remoteRef} 合进 ${cur}`);
    }
  }
  // 3. 在主目录把工人分支合并到 base（已经合过就跳过）
  if (!(await isAncestor(main, cur, b))) {
    await mergeOrAbort(main, cur, ['--no-ff'], `把 ${cur} 合并到 ${b} `).catch(stop);
    did.push(`已合并到 ${b}`);
  }
  // 4. 推送 base。commit：工人分支最后的提交（已经在 base 里），relay 记成这一步的证据去核对在不在 main 上、上没上线
  const commit = (await tryGit(dir, ['rev-parse', 'HEAD'])) ?? undefined;
  if (!remote) {
    did.push('项目没有远程仓库，没有推送');
    return { text: did.join('，'), commit };
  }
  if (hasRemoteBase && (await isAncestor(main, b, remoteRef!))) {
    did.push(`${remoteRef} 已经是最新的`);
    return { text: did.join('，'), commit };
  }
  await runNet(['push', remote, `${b}:${b}`], main).catch((err) => stop(new Error(`推送 ${b} 到 ${remote} 失败：${(err as Error).message}`)));
  did.push(`已推送到 ${remoteRef ?? `${remote}/${b}`}`);
  return { text: did.join('，'), commit };
}

/** 项目是不是 Awen 自己（有部署脚本和 relay）：它的步骤能拿线上 relay 的版本核对“已上线” */
export function isAwenRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'deploy', 'deploy.sh')) && fs.existsSync(path.join(dir, 'relay', 'src', 'server.ts'));
}

/**
 * 核对一个提交（步骤的证据）：先 git fetch，再看它在不在 origin/main 上、线上的提交（deployed）包不包含它。
 * 只读：不动分支和工作区。
 */
/**
 * 定工人这一轮的提交（不信工人报的 sha）：这个会话的分支 HEAD（worktree 会话看它的分支，共用目录看项目的 HEAD），
 * 范围是“会话开始时的提交（第一次快照的父提交；没有就用分支 reflog 最早那条）..HEAD”。
 * 工人报的提交（hint）在这个范围里就用它，不在就用 HEAD；范围里一个提交都没有就定不出来。
 */
async function sessionCommit(
  project: ProjectConfig,
  sess: { sessionId: string; ws?: WorkspaceSpec; since?: string },
  hint: string,
): Promise<{ commit?: string; hintRejected?: string; error?: string }> {
  const main = project.path;
  const sha = /^[0-9a-f]{7,40}$/i;
  const branch = sess.ws?.mode === 'worktree' ? sess.ws.branch : undefined;
  if (sess.ws?.mode === 'worktree' && !branch) return { error: '这个会话没有自己的分支' };
  const head = branch ? await tryGit(main, ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]) : await tryGit(main, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  if (!head) return { error: branch ? `分支 ${branch} 不存在了` : '项目没有提交' };
  let from: string | null = null;
  if (sess.since && sha.test(sess.since)) from = await tryGit(main, ['rev-parse', '--verify', '-q', `${sess.since}^1^{commit}`]);
  if (!from && branch) {
    // 分支的 reflog 最早一条就是切出分支时的提交
    const log = await tryGit(main, ['reflog', 'show', '--format=%H', `refs/heads/${branch}`, '--']);
    from = log?.split('\n').filter(Boolean).at(-1) ?? null;
  }
  if (!from) return { error: '不知道这个会话从哪个提交开始，定不了它的提交' };
  const inRange = async (c: string) => c !== from && (await isAncestor(main, c, head)) && !(await isAncestor(main, c, from!));
  let hintRejected: string | undefined;
  if (hint) {
    const h = sha.test(hint) ? await tryGit(main, ['rev-parse', '--verify', '-q', `${hint}^{commit}`]) : null;
    if (h && (await inRange(h))) return { commit: h };
    hintRejected = h ? `工人报的提交 ${hint.slice(0, 7)} 不是这个会话做的（不在它的分支上，或者是会话开始前就有的）` : `工人报的提交 ${hint.slice(0, 7)} 找不到`;
  }
  if (await inRange(head)) return { commit: head, ...(hintRejected ? { hintRejected } : {}) };
  return { error: '这个会话的分支上没有新提交', ...(hintRejected ? { hintRejected } : {}) };
}

export async function verifyCommit(
  project: ProjectConfig,
  commit: string,
  deployed?: string,
  sess?: { sessionId: string; ws?: WorkspaceSpec; since?: string },
): Promise<VerifyResult> {
  if (project.chat) throw new Error('普通对话没有仓库');
  const dir = project.path;
  if (!(await isGitRepo(dir))) throw new Error('项目不是 git 仓库');
  const sha = /^[0-9a-f]{4,40}$/i;
  let hintRejected: string | undefined;
  if (sess) {
    const c = await sessionCommit(project, sess, commit);
    hintRejected = c.hintRejected;
    if (!c.commit) return { exists: false, onMain: null, deployed: null, claimError: c.error ?? '定不了这个会话的提交', ...(hintRejected ? { hintRejected } : {}) };
    commit = c.commit;
  }
  if (!sha.test(commit)) throw new Error('提交 sha 不对');
  const remote = await firstRemote(dir);
  let fetchError: string | undefined;
  if (remote) {
    try {
      await runNet(['fetch', '-q', remote], dir, 90_000);
    } catch (err) {
      fetchError = (err as Error).message.split('\n')[0].slice(0, 200);
    }
  }
  const full = await tryGit(dir, ['rev-parse', '--verify', '-q', `${commit}^{commit}`]);
  if (!full) return { exists: false, onMain: null, deployed: null, ...(fetchError ? { fetchError } : {}) };
  let upstream: string | undefined;
  if (remote) {
    for (const ref of [`${remote}/main`, `${remote}/master`]) {
      if ((await tryGit(dir, ['rev-parse', '--verify', '-q', `refs/remotes/${ref}`])) != null) {
        upstream = ref;
        break;
      }
    }
  }
  const onMain = upstream ? await isAncestor(dir, full, upstream) : null;
  let dep: boolean | null = null;
  if (deployed && sha.test(deployed) && (await tryGit(dir, ['rev-parse', '--verify', '-q', `${deployed}^{commit}`])) != null) dep = await isAncestor(dir, full, deployed);
  return { commit: full, exists: true, onMain, deployed: dep, ...(upstream ? { upstream } : {}), ...(fetchError ? { fetchError } : {}), ...(hintRejected ? { hintRejected } : {}) };
}

export async function gitOp(
  project: ProjectConfig,
  sessionId: string,
  spec: WorkspaceSpec | undefined,
  base: string | undefined,
  op: GitOp,
  args: { message?: string; title?: string; body?: string },
): Promise<unknown> {
  if (project.chat) throw new Error('普通对话没有项目，不能提交');
  const main = project.path;
  if (!(await isGitRepo(main))) throw new Error('项目不是 git 仓库');
  const branch = spec?.branch;
  if (op === 'delete_branch') {
    if (!branch) throw new Error('这个会话没有自己的分支');
    if (fs.existsSync(worktreePath(project, sessionId))) throw new Error('worktree 还在，先归档这个会话');
    await gitRun(main, ['branch', '-D', branch]);
    return { text: `已删除分支 ${branch}` };
  }
  const dir = existingWorkdir(project, sessionId, spec);
  const isWt = spec?.mode === 'worktree' && dir !== main;
  const cur = await currentBranch(dir);
  const remote = await firstRemote(dir);
  if (op === 'info') {
    const baseRef = base && (await branchExists(main, base)) ? base : undefined;
    const info: GitInfo = {
      mode: isWt ? 'worktree' : spec?.mode === 'shared' ? 'shared' : 'project',
      branch: cur,
      base,
      dirty: await dirtyCount(dir),
      ahead: isWt && baseRef ? Number(await tryGit(dir, ['rev-list', '--count', `${baseRef}..HEAD`])) || 0 : 0,
      remote,
      gh: false,
    };
    const gh = await ghStatus(dir);
    info.gh = gh.ok && !!remote;
    info.ghReason = !remote ? '项目没有远程仓库' : gh.reason;
    info.mergeBlocked = isWt ? await mergeBlocked(main, base, dir) : '只有在独立分支里干活的工人才能合并';
    info.ship = true;
    info.shipBlocked = isWt ? await mergeBlocked(main, base, dir, true) : info.mergeBlocked;
    return info;
  }
  if (op === 'commit') {
    const msg = String(args.message ?? '').trim();
    if (!msg) throw new Error('提交信息不能为空');
    if (!(await dirtyCount(dir))) throw new Error('没有要提交的改动');
    await gitRun(dir, ['add', '-A']);
    await gitRun(dir, ['commit', '-q', '-m', msg]);
    const sha = (await gitRun(dir, ['rev-parse', '--short', 'HEAD'])).trim();
    return { text: `已提交 ${sha}：${msg.split('\n')[0]}` };
  }
  if (op === 'push' || op === 'pr') {
    if (!remote) throw new Error('项目没有远程仓库');
    if (!cur) throw new Error('当前不在任何分支上');
    if (op === 'pr') {
      const gh = await ghStatus(dir);
      if (!gh.ok) throw new Error(gh.reason);
      if (isWt && base === cur) throw new Error('分支和目标分支相同');
    }
    await runNet(['push', '-u', remote, cur], dir);
    if (op === 'push') return { text: `已推送 ${cur} 到 ${remote}` };
    const title = String(args.title ?? '').trim() || cur;
    const ghArgs = ['pr', 'create', '--head', cur, '--title', title, '--body', String(args.body ?? '')];
    if (base && base !== cur) ghArgs.push('--base', base);
    const out = await run('gh', ghArgs, dir);
    const url = out.trim().split('\n').reverse().find((l) => /^https?:\/\//.test(l.trim()))?.trim();
    return { text: `已开 PR：${title}`, url };
  }
  if (op === 'ship') {
    if (!isWt) throw new Error('只有在独立分支里干活的工人才能合并');
    return ship(main, dir, base, cur, remote, String(args.message ?? ''));
  }
  if (op === 'merge') {
    if (!isWt || !cur) throw new Error('只有在独立分支里干活的工人才能合并');
    const blocked = await mergeBlocked(main, base, dir);
    if (blocked) throw new Error(`不能合并：${blocked}`);
    await mergeOrAbort(main, cur, ['--no-ff'], '合并');
    return { text: `已把 ${cur} 合并到 ${base}` };
  }
  throw new Error(`未知操作：${op}`);
}
