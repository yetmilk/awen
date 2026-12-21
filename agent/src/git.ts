// git 快照 / diff / 回滚。
// 快照用临时 index 生成，不改动你的分支、暂存区和提交历史；
// 快照 commit 挂在 refs/remote-claude/snapshots/ 下，防止被 git gc 清掉。
// （改名为 Awen 后仍保留这个 ref 路径，以免已有快照失联。）

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DiffFile } from '../../shared/protocol';
import { IdleWatch } from './idlewatch';
import { killTree } from './killtree';
import { withLongPaths } from './longpath';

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
  /**
   * 多久没有进展就杀掉（不填不看）：进展 = git 有输出，或 progress() 的值变了（例如检出目录里的文件数）。
   * 电脑睡眠的那段时间不算（见 idlewatch.ts），笔记本合盖一夜醒来不会立刻判超时。
   */
  idleMs?: number;
  /** 进展探针：返回一个会随进展变大的数（文件数 + 字节数之类）；抛错当作没变 */
  progress?: () => number | Promise<number>;
  /** 多久看一次进展（默认 30 秒） */
  progressEveryMs?: number;
  /** 有进展时回调（runner 用来给启动看门狗续命） */
  onProgress?: () => void;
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
    let idle: IdleWatch | undefined;
    const finish = (err: Error | undefined, out = '') => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      idle?.stop();
      opts.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(out);
    };
    // 可能要中途杀掉的（有超时 / 能取消）：Mac / Linux 上单独一个进程组，杀的时候连 git 自己拉起的子进程一起杀
    // （git worktree add 会再起一个 git reset --hard 去检出，只杀父进程的话它变成孤儿继续写文件，Windows 上还占着目录删不掉）
    const killable = !!(opts.signal || opts.timeoutMs || opts.idleMs);
    // Windows 上一律开 core.longpaths（Unity 工程的深路径放进 AppData 下的工作目录会超过 260，见 longpath.ts）
    const gitArgs = ['-c', 'core.quotePath=false', ...withLongPaths(args)];
    const childOpts = { cwd, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, windowsHide: true };
    const done = (err: Error | null, stdout: string, stderr: string) => finish(killedWhy ?? (err ? new Error(stderr.trim() || err.message) : undefined), stdout);
    // execFile 不认 detached（会被丢掉），要单独进程组只能用 spawn
    const child = killable && process.platform !== 'win32' ? spawnCollect('git', gitArgs, childOpts, done) : execFile('git', gitArgs, childOpts, (err, stdout, stderr) => done(err, stdout, stderr));
    const kill = (why: Error) => {
      if (settled || killedWhy) return;
      killedWhy = why;
      killTree(child);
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
    if (opts.idleMs && opts.idleMs > 0) {
      const idleMs = opts.idleMs;
      idle = new IdleWatch({
        idleMs,
        everyMs: opts.progressEveryMs,
        probe: opts.progress,
        onProgress: opts.onProgress,
        onIdle: () => kill(new Error(`git ${args[0]} 已经 ${Math.max(1, Math.round(idleMs / 60_000))} 分钟没有进展（没有新文件写出来），已终止`)),
      });
      const bump = () => idle?.bump();
      child.stdout?.on('data', bump);
      child.stderr?.on('data', bump);
    }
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

/** 像 execFile 一样收集输出，但用 spawn + detached 起（自己一个进程组，killTree 能连子进程一起杀） */
function spawnCollect(
  cmd: string,
  args: string[],
  o: { cwd: string; env: NodeJS.ProcessEnv; maxBuffer: number; windowsHide: boolean },
  cb: (err: Error | null, stdout: string, stderr: string) => void,
): ChildProcess {
  const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: o.windowsHide, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let size = 0;
  let over: Error | undefined;
  let called = false;
  const call = (e: Error | null) => {
    if (called) return;
    called = true;
    cb(e, Buffer.concat(out).toString('utf8'), Buffer.concat(err).toString('utf8'));
  };
  const take = (list: Buffer[]) => (b: Buffer) => {
    size += b.length;
    if (size > o.maxBuffer) {
      if (!over) {
        over = new Error(`${cmd} 输出超过 ${o.maxBuffer} 字节`);
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {}
      }
      return;
    }
    list.push(b);
  };
  child.stdout!.on('data', take(out));
  child.stderr!.on('data', take(err));
  child.on('error', (e) => call(e));
  child.on('close', (code, signal) => {
    if (over) return call(over);
    if (code === 0) return call(null);
    const e = new Error(`Command failed: ${cmd} ${args.join(' ')}${signal ? `（${signal}）` : ''}\n${Buffer.concat(err).toString('utf8')}`) as Error & { code?: number | null };
    e.code = code;
    call(e);
  });
  return child;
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
