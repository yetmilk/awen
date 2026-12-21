// 负责 AI 经 request_confirm 指定的目标分支（branch → relay 发来的 git.target / verify_commit.branch）。
// 以前系统的合并 / 推送只认“工人分支切出来的分支”（主目录当时所在的分支），核对只认 origin/main / master；
// 要推 dev 这类非主分支时做不了，授权文字又写死 main，工人拒绝推送（2026-12-15 builda-workflow 推 SDK 的 dev 分支，一天 3 次）。
// 这里放按目标分支做的部分：目标分支没在主目录检出时临时开 worktree 合并、推送指定的本地分支、按指定分支 / origin/HEAD 核对。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitRun } from './git';

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** relay 发来的目标分支：只收合法的分支名（会进 git 参数），别的当没给 */
export function cleanTarget(raw: unknown): string | undefined {
  const b = typeof raw === 'string' ? raw.trim() : '';
  if (!b || b === 'HEAD' || b.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(b) || /^[-/.]|[/.]$|\.\.|\/\/|\.lock(\/|$)/.test(b)) return undefined;
  return b;
}

/** 分支现在检出在哪个 worktree（主目录也算）；没检出返回 undefined */
export async function checkedOutAt(main: string, branch: string): Promise<string | undefined> {
  const out = (await tryGit(main, ['worktree', 'list', '--porcelain'])) ?? '';
  let dir: string | undefined;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice(9).trim();
    else if (line.trim() === `branch refs/heads/${branch}` && dir) return dir;
  }
  return undefined;
}

/**
 * 在目标分支检出的目录里做 fn：
 * - 主目录正停在目标分支上：就用主目录（和以前一样）；
 * - 目标分支在别的 worktree 里检出着（多半是别的工人）：不动它，报错；
 * - 没检出：本地没有就从远端建（fetch 远端同名分支），再临时开一个 worktree 检出它，做完删掉（本地分支的提交留着）。
 */
export async function withTargetCheckout<T>(main: string, target: string, remote: string | undefined, fn: (host: string) => Promise<T>): Promise<T> {
  const at = await checkedOutAt(main, target);
  if (at && path.resolve(at) === path.resolve(main)) return fn(main);
  if (at) throw new Error(`目标分支 ${target} 正检出在 ${at}（别的工作目录），系统不去动它：先在那里切走或让负责 AI 改用 via: "worker"`);
  if ((await tryGit(main, ['rev-parse', '--verify', '-q', `refs/heads/${target}`])) == null) {
    let made = false;
    if (remote) {
      await tryGit(main, ['fetch', '-q', remote, `+refs/heads/${target}:refs/remotes/${remote}/${target}`]);
      if ((await tryGit(main, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${target}`])) != null)
        made = (await tryGit(main, ['branch', '--track', target, `${remote}/${target}`])) != null;
    }
    if (!made) throw new Error(`目标分支 ${target} 不存在（本地和远端都没有）`);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-target-'));
  const dir = path.join(root, 'wt');
  try {
    await gitRun(main, ['worktree', 'add', '-q', dir, target]);
    return await fn(dir);
  } finally {
    await tryGit(main, ['worktree', 'remove', '--force', dir]);
    fs.rmSync(root, { recursive: true, force: true });
    await tryGit(main, ['worktree', 'prune']);
  }
}

/** 远端默认主分支：origin/HEAD 指向的（clone 时记下的），没有再看 main / master */
export async function defaultUpstream(dir: string, remote: string): Promise<string | undefined> {
  const head = await tryGit(dir, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]);
  const list = [...(head ? [head] : []), `${remote}/main`, `${remote}/master`];
  for (const ref of list) if ((await tryGit(dir, ['rev-parse', '--verify', '-q', `refs/remotes/${ref}`])) != null) return ref;
  return undefined;
}
