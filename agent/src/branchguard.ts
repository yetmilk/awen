// worktree 会话不能换分支：工人在自己的 worktree 里切到别的分支（或给分支改名）后，
// 下一轮准备工作目录时会发现“工作目录不是这个会话的”而拒绝接着跑。
// 这里在 Bash 命令执行前粗略识别会切换 / 改名当前分支的 git 命令并拦下。
// 只是防手滑，不是安全边界（写个脚本绕过去也拦不住）。

import { execFile } from 'node:child_process';
import path from 'node:path';
import { withLongPaths } from './longpath';

/** 把 shell 命令拆成若干条简单命令的参数列表（处理引号和反斜杠；遇到 ; & | 换行 括号 反引号 就断开） */
export function splitShell(command: string): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let tok = '';
  let has = false;
  let quote: '"' | "'" | null = null;
  const endTok = () => {
    if (has) cur.push(tok);
    tok = '';
    has = false;
  };
  const endCmd = () => {
    endTok();
    if (cur.length) out.push(cur);
    cur = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) tok += command[++i];
      else tok += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < command.length) {
      const n = command[++i];
      if (n !== '\n') {
        tok += n;
        has = true;
      }
    } else if (c === ' ' || c === '\t') endTok();
    else if (';&|\n()`'.includes(c)) endCmd();
    else if (c === '$' && command[i + 1] === '(') {
      endCmd();
      i++;
    } else {
      tok += c;
      has = true;
    }
  }
  endCmd();
  return out;
}

/** 命令前面可以跳过的包装（env、sudo 之类）；不认识的就不当成 git 命令 */
const WRAPPERS = new Set(['sudo', 'command', 'env', 'time', 'exec', 'nohup', 'nice', 'builtin']);
/** git 自己带值的全局选项 */
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

interface GitCall {
  /** git -C 指定的目录（相对的话相对命令所在目录） */
  dir?: string;
  sub: string;
  args: string[];
}

function parseGit(argv: string[]): GitCall | undefined {
  let i = 0;
  while (i < argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i]) || WRAPPERS.has(argv[i]))) i++;
  if (i >= argv.length) return undefined;
  const bin = argv[i].replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  if (bin !== 'git' && bin !== 'git.exe') return undefined;
  i++;
  let dir: string | undefined;
  while (i < argv.length && argv[i].startsWith('-')) {
    const a = argv[i];
    if (GIT_OPTS_WITH_VALUE.has(a)) {
      if (a === '-C') dir = dir ? path.join(dir, argv[i + 1] ?? '') : argv[i + 1];
      i += 2;
    } else i++;
  }
  if (i >= argv.length) return undefined;
  return { dir, sub: argv[i], args: argv.slice(i + 1) };
}

export type RefResolver = (dir: string | undefined, name: string) => Promise<boolean>;

/** 判断一条 git 调用会不会切换 / 改名当前分支；会的话返回说明，不会返回 undefined */
async function switchesBranch(g: GitCall, isCommit: RefResolver): Promise<string | undefined> {
  const { sub, args } = g;
  if (sub === 'switch') return 'git switch';
  if (sub === 'stash' && args[0] === 'branch') return 'git stash branch';
  if (sub === 'branch') {
    if (args.some((a) => a === '-m' || a === '-M' || a === '--move' || (!a.startsWith('--') && /^-[a-zA-Z]*[mM]/.test(a))))
      return 'git branch -m（给分支改名）';
    return undefined;
  }
  if (sub === 'symbolic-ref') {
    const pos = args.filter((a) => !a.startsWith('-'));
    if (pos.length >= 2 && pos[0] === 'HEAD') return 'git symbolic-ref HEAD';
    return undefined;
  }
  if (sub !== 'checkout') return undefined;
  const dd = args.indexOf('--');
  const before = dd >= 0 ? args.slice(0, dd) : args;
  for (const a of before) {
    if (a === '--orphan' || a === '--detach' || a.startsWith('--orphan=')) return `git checkout ${a}`;
    if (!a.startsWith('--') && /^-[a-zA-Z]*[bB]/.test(a)) return 'git checkout -b';
  }
  // 有 -- 的是恢复文件（git checkout [<提交>] -- <文件>），-p 是按块恢复，都不动分支
  if (dd >= 0 || before.some((a) => a === '-p' || a === '--patch')) return undefined;
  const pos = before.filter((a) => !a.startsWith('-') || a === '-');
  // 两个以上是 <提交> <文件>…，也是恢复文件
  if (pos.length !== 1) return undefined;
  const target = pos[0];
  if (target === '-' || (await isCommit(g.dir, target))) return `git checkout ${target}`;
  return undefined;
}

/**
 * 看一条 Bash 命令里有没有会切换 / 改名当前分支的 git 命令。有的话返回给工人的拒绝说明。
 * isCommit 用来判断 `git checkout <名字>` 里的名字是不是提交（是就是切分支，不是就是恢复文件）。
 */
export async function branchSwitchReason(command: string, branch: string | undefined, isCommit: RefResolver): Promise<string | undefined> {
  for (const argv of splitShell(command)) {
    const g = parseGit(argv);
    if (!g) continue;
    const what = await switchesBranch(g, isCommit);
    if (what) {
      return (
        `这个 worktree 必须一直在会话自己的分支${branch ? ` ${branch}` : ''} 上，不能用 ${what} 切换或改名分支` +
        `（切走后 Awen 会拒绝在这个目录接着跑）。改动直接留在当前分支上；` +
        `恢复文件用 git restore <文件> 或 git checkout -- <文件>；确实需要别的分支时先停下来问用户。`
      );
    }
  }
  return undefined;
}

/** 用 git rev-parse 判断名字是不是一个提交（-C 的相对目录按 cwd 解析） */
export function gitCommitResolver(cwd: string): RefResolver {
  return (dir, name) =>
    new Promise((resolve) => {
      const where = dir ? path.resolve(cwd, dir) : cwd;
      execFile(
        'git',
        withLongPaths(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]),
        { cwd: where, windowsHide: true, timeout: 5000 },
        (err) => resolve(!err),
      );
    });
}
