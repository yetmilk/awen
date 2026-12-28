// 多仓库项目：项目目录本身不是 git 仓库，但下面有子仓库（例如 demoapp-workflow：demoapp_aiworkflow、demoapp_release……）。
// 以前这类项目按“不是 git 仓库”处理，同一时间只跑一个工人、其他的排队（2026-12-17 两个事项在 demoapp-workflow 排了 5 分钟以上）。
// 现在：工人都在项目目录里开工（能读到根目录的 CLAUDE.md 等说明），不排队、并行；
// 要改哪个子仓库，就给它开自己的 worktree（放在数据目录的 subwt/<项目>/<会话>-<子仓库> 下），在那里改，不动子仓库的主目录。
// 放 subwt 而不是 wt：wt/<项目>/ 下没有 .git 的目录会被当成半成品清掉（datamove.ts cleanupHalfWorktrees）。

import fs from 'node:fs';
import path from 'node:path';
import { awenHome } from './datahome';

/** 和 workspace.ts 的 safeSeg 一样（不 import 它，免得循环引用） */
const safeSeg = (s: string, n: number) => s.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_').slice(0, n) || '_';

/** 最多看多少个子目录（项目目录下东西特别多时不卡） */
const SCAN_MAX = 400;

/** 项目目录下一层的 git 子仓库（目录名，按名字排序）；项目本身是 git 仓库时返回空 */
export function subRepos(dir: string, max = SCAN_MAX): string[] {
  if (fs.existsSync(path.join(dir, '.git'))) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).slice(0, max);
  for (const e of dirs) if (fs.existsSync(path.join(dir, e.name, '.git'))) out.push(e.name);
  return out.sort();
}

/** 是不是多仓库项目（不是 git 仓库、下面有 git 子仓库） */
export const isMultiRepo = (dir: string) => subRepos(dir).length > 0;

/** 这个会话的子仓库 worktree 放在哪（子仓库名拼在后面） */
export function subWorktreeBase(projectId: string, sessionId: string): string {
  return path.join(awenHome(), 'subwt', safeSeg(projectId, 24), safeSeg(sessionId.replace(/-/g, ''), 16));
}

/** 这个会话给子仓库开 worktree 用的分支名 */
export const subBranch = (sessionId: string) => `errand/${safeSeg(sessionId.replace(/-/g, ''), 12)}`;

/** 命令里的路径：正斜杠 + 双引号（Windows 上工人的命令跑在 Git Bash 里，反斜杠会被当成转义；路径里可能有空格） */
const q = (p: string) => `"${p.replace(/\\/g, '/')}"`;

/** 追加给工人的说明（repos：项目目录下的子仓库，不传就现扫） */
export function multiRepoNote(root: string, projectId: string, sessionId: string, repos = subRepos(root)): string {
  const base = subWorktreeBase(projectId, sessionId);
  const branch = subBranch(sessionId);
  const shown = repos.slice(0, 12).join('、') + (repos.length > 12 ? ` 等 ${repos.length} 个` : '');
  return `
- 这个项目目录（${root}）本身不是 git 仓库，下面有多个子仓库（${shown}）。同一项目的其他工人和你同时在这个目录里干活。
- 只读（查代码、看日志）直接在项目目录里看。要改某个子仓库，先给它开你自己的 git worktree，在那里改，别直接改子仓库的主目录、也别在主目录里切分支：
  git -C ${q(path.join(root, '<子仓库>'))} worktree add -b ${branch} ${q(`${base}-<子仓库>`)} <起点，一般是 origin/main 或它当前分支>
  （这个分支已经有了就去掉 -b，直接 worktree add ${q(`${base}-<子仓库>`)} ${branch}；同一个子仓库只开一次，之后接着用。别的工人同时在同一个子仓库里操作 git，碰到 *.lock 报错等几秒重试。）
- 只改你自己开的这些 worktree 里的文件。项目目录里其他工人开的工作目录（.wt-*、wt-* 之类）不要动。
- 改完按项目说明和那个子仓库自己的流程交付；在 report_status 里写明改在哪个 worktree、哪个分支。除非用户要求（或这一轮是带有效标记的系统授权消息），不要自己推送主分支或部署。
- 端口、本地数据库、缓存等是和其他工人共用的：启动服务时不要用固定端口，选一个空闲端口。
`;
}
