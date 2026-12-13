// git 快照 / diff / 回滚。
// 快照用临时 index 生成，不改动你的分支、暂存区和提交历史；
// 快照 commit 挂在 refs/remote-claude/snapshots/ 下，防止被 git gc 清掉。
// （改名为 Awen 后仍保留这个 ref 路径，以免已有快照失联。）

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DiffFile } from '../../shared/protocol';

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'errand',
  GIT_AUTHOR_EMAIL: 'errand@localhost',
  GIT_COMMITTER_NAME: 'errand',
  GIT_COMMITTER_EMAIL: 'errand@localhost',
};

export interface GitRunOpts {
  /** 最长多久；超过就杀掉 git 并报错（不填不限） */
  timeoutMs?: number;
  /** 会话停止 / 放弃启动时杀掉 git */
  signal?: AbortSignal;
}

export function gitRun(cwd: string, args: string[], env?: Record<string, string>, opts?: GitRunOpts): Promise<string> {
  return git(cwd, args, env, opts);
}

/** 杀掉 git 后最多再等多久它的输出管道关上（git 拉起的子进程可能还拿着管道，不能一直等） */
const KILL_GRACE_MS = 5000;

function git(cwd: string, args: string[], env?: Record<string, string>, opts: GitRunOpts = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(abortError(opts.signal, args));
    let settled = false;
    let killedWhy: Error | undefined;
    const timers: NodeJS.Timeout[] = [];
    const finish = (err: Error | undefined, out = '') => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      opts.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(out);
    };
    const child = execFile(
      'git',
      ['-c', 'core.quotePath=false', ...args],
      { cwd, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => finish(killedWhy ?? (err ? new Error(stderr.trim() || err.message) : undefined), stdout),
    );
    const kill = (why: Error) => {
      if (settled || killedWhy) return;
      killedWhy = why;
      try {
        child.kill('SIGKILL');
      } catch {}
      const t = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(why);
      }, KILL_GRACE_MS);
      t.unref?.();
      timers.push(t);
    };
    function onAbort() {
      kill(abortError(opts.signal!, args));
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      const t = setTimeout(
        () => kill(new Error(`git ${args[0]} 超过 ${Math.max(1, Math.round(opts.timeoutMs! / 60_000))} 分钟没完成，已终止`)),
        opts.timeoutMs,
      );
      t.unref?.();
      timers.push(t);
    }
  });
}

function abortError(signal: AbortSignal, args: string[]): Error {
  const r = signal.reason;
  if (r instanceof Error && r.name !== 'AbortError') return r;
  return new Error(`git ${args[0]} 已中止`);
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

export async function hasHead(cwd: string) {
  try {
    await git(cwd, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** 在临时 index 上执行 fn，结束后删除临时 index。 */
async function withTempIndex<T>(cwd: string, seedFromRealIndex: boolean, fn: (env: Record<string, string>) => Promise<T>) {
  const tmp = path.join(os.tmpdir(), `errand-index-${crypto.randomUUID()}`);
  try {
    if (seedFromRealIndex) {
      // 复制真实 index 可以复用文件状态缓存，大项目快很多
      const real = path.resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', 'index'])).trim());
      if (fs.existsSync(real)) fs.copyFileSync(real, tmp);
    }
    return await fn({ GIT_INDEX_FILE: tmp });
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 当前工作区（含未跟踪、未忽略的文件）对应的 tree。 */
function worktreeTree(cwd: string, opts?: GitRunOpts): Promise<string> {
  return withTempIndex(cwd, true, async (env) => {
    await git(cwd, ['add', '-A'], env, opts);
    return (await git(cwd, ['write-tree'], env, opts)).trim();
  });
}

/** 任务开始前的快照最长多久（大仓库第一次要把文件都过一遍）；超过就跳过快照，不耽误干活 */
export const SNAPSHOT_TIMEOUT_MS = 15 * 60_000;

export async function snapshot(cwd: string, message: string, opts?: GitRunOpts): Promise<string> {
  const tree = await worktreeTree(cwd, opts);
  const parent = (await hasHead(cwd)) ? ['-p', 'HEAD'] : [];
  const commit = (await git(cwd, ['commit-tree', tree, ...parent, '-m', message], GIT_ENV)).trim();
  await git(cwd, ['update-ref', `refs/remote-claude/snapshots/${commit}`, commit]);
  return commit;
}

const MAX_FILE_PATCH = 100 * 1024;
const MAX_TOTAL_PATCH = 2 * 1024 * 1024;

/** 计算 base 到当前工作区的改动，按文件拆分。 */
export async function diffSince(cwd: string, base: string | undefined): Promise<DiffFile[]> {
  const from = base ?? ((await hasHead(cwd)) ? 'HEAD' : null);
  if (!from) return [];
  const cur = await worktreeTree(cwd);
  const raw = await git(cwd, ['diff', '--no-color', '--no-ext-diff', '-M', from, cur]);
  const files: DiffFile[] = [];
  let total = 0;
  for (const chunk of raw.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue;
    const header = chunk.slice(0, chunk.indexOf('\n'));
    const filePath = header.match(/ b\/(.*)$/)?.[1] ?? header;
    let status = 'M';
    if (/^new file mode/m.test(chunk)) status = 'A';
    else if (/^deleted file mode/m.test(chunk)) status = 'D';
    else if (/^rename from/m.test(chunk)) status = 'R';
    let additions = 0;
    let deletions = 0;
    for (const line of chunk.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions++;
      else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
    }
    let patch = chunk;
    let truncated = false;
    if (patch.length > MAX_FILE_PATCH || total > MAX_TOTAL_PATCH) {
      patch = total > MAX_TOTAL_PATCH ? '' : patch.slice(0, MAX_FILE_PATCH);
      truncated = true;
    }
    total += patch.length;
    files.push({ path: filePath, status, additions, deletions, patch, truncated });
  }
  return files;
}

/** 把工作区恢复成 commit 的样子（不改分支和暂存区）。返回回滚前自动做的快照。 */
export async function rollbackTo(cwd: string, commit: string): Promise<string> {
  const before = await snapshot(cwd, 'errand: before rollback');
  await restoreTree(cwd, commit);
  return before;
}

/** 把工作区的文件恢复成 commit 的样子（不做快照、不改分支和暂存区） */
export async function restoreTree(cwd: string, commit: string): Promise<void> {
  const target = new Set(
    (await git(cwd, ['ls-tree', '-r', '--name-only', '-z', commit])).split('\0').filter(Boolean),
  );
  const current = (await git(cwd, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  for (const f of current) {
    if (!target.has(f)) fs.rmSync(path.join(cwd, f), { force: true });
  }
  await withTempIndex(cwd, false, async (env) => {
    await git(cwd, ['read-tree', commit], env);
    await git(cwd, ['checkout-index', '-a', '-f'], env);
  });
}
