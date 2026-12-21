// Windows 路径过长（MAX_PATH = 260）：开 git 的 core.longpaths、建工作目录前估算最长路径、把 git 的报错裁成人话。
// 起因（2026-12-15，LAPTOP-K4D2CFPH）：Unity 工程里最长的跟踪文件 198 个字符，工作目录
// C:\Users\lenovo\AppData\Roaming\Errand\agent-home\wt\mygame\<16 位>\ 再加 64 个字符就超过 260：
// git worktree add 报 287 行 “Filename too long” + “fatal: Could not reset index file to revision 'HEAD'”，连续失败 6 次。
// 池子（wtpool.ts）的 worktree add 早就带了 -c core.longpaths=true，新建流程和其他 git 调用没带。
import { WIN_MAX_PATH } from '../../shared/datadir';

export { WIN_MAX_PATH };

/** 每个 git 命令前加的参数：Windows 上开 core.longpaths（其他系统没有这个限制，不加） */
export function gitLongPathArgs(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
}

/** 给 git 的参数前面补上 longpaths（已经带了就不重复） */
export function withLongPaths(args: string[], platform: NodeJS.Platform = process.platform): string[] {
  const pre = gitLongPathArgs(platform);
  if (!pre.length) return args;
  for (let i = 0; i + 1 < args.length; i++) if (args[i] === '-c' && /^core\.longpaths=/i.test(args[i + 1])) return args;
  return [...pre, ...args];
}

/** git ls-tree -r --name-only 的输出里最长的那条路径（字符数，按 Windows 的反斜杠算长度一样） */
export function longestPath(lsTree: string): { length: number; path: string } {
  let best = { length: 0, path: '' };
  for (const line of lsTree.split('\n')) {
    const p = line.replace(/\r$/, '');
    if (p.length > best.length) best = { length: p.length, path: p };
  }
  return best;
}

/** 工作目录里最长的文件会有多长：工作目录本身 + 分隔符 + 仓库里最长的相对路径 */
export function estimateFullPath(worktreeDir: string, longestRel: number): number {
  return worktreeDir.replace(/[\\/]+$/, '').length + 1 + longestRel;
}

/** 数据目录后面那一截有多长：\\wt\\<项目段>\\<16 位会话段>\\<最长文件>（项目段按 worktreePath 的规则截断，传进来） */
export function pathTail(projectSeg: string, longestRel: number): number {
  return 1 + 'wt'.length + 1 + projectSeg.length + 1 + 16 + 1 + longestRel;
}

/** 数据目录换到 target 后最长路径估算 */
export function estimateForDataDir(target: string, tail: number): number {
  return target.replace(/[\\/]+$/, '').length + tail;
}

/** 超过 260 的提醒（日志用）；不超就 undefined */
export function longPathNote(worktreeDir: string, longest: { length: number; path: string }): string | undefined {
  const total = estimateFullPath(worktreeDir, longest.length);
  if (total <= WIN_MAX_PATH) return undefined;
  return `工作目录里最长的路径约 ${total} 个字符（超过 Windows 的 ${WIN_MAX_PATH}）：${longest.path}。已开 core.longpaths；Unity 等工具仍可能打不开，建议把数据目录换到短路径（例如 E:\\Awen）`;
}

export const TOO_LONG_HINT = '路径太长，请到 设置 → 电脑 → 选择电脑 → 硬盘和文件位置 换到短路径（例如 E:\\Awen）';

/**
 * git 报错裁剪：去掉检出进度（Updating files: 3% …，用 \r 刷新的那种），只留 error: / fatal: 行；
 * “Filename too long” 合成一句“N 个文件路径过长”，并给出换短路径的人话提示。
 * 没有 error:/fatal: 行的（不是 git 的报错）原样返回（只去掉进度）。
 */
export function summarizeGitError(raw: string, maxLines = 8): string {
  const lines = raw.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
  const isProgress = (l: string) => /^(Updating files|Checking out files|Preparing worktree|Receiving objects|Resolving deltas|remote: (Counting|Compressing|Enumerating))/i.test(l) || /^[^:]*:\s+\d+% \(\d+\/\d+\)/.test(l);
  const head = lines.length ? lines[0] : '';
  // 前缀（比如“准备工作目录失败：”）可能和第一行进度粘在一起：拆出来保留
  const prefixMatch = head.match(/^(.*?[：:])\s*(Preparing worktree|Updating files|error:|fatal:)/);
  const prefix = prefixMatch && !/^(error|fatal):/i.test(head) ? prefixMatch[1] : '';
  const body = prefix ? [head.slice(prefix.length).trim(), ...lines.slice(1)] : lines;
  // 已经裁过的（路径过长那句人话、“还有 N 行报错”）也算要留的行：runner 和 workspace 都会裁，裁两次要不变
  const errs = body.filter((l) => /^(error|fatal|warning):/i.test(l) || l.startsWith(TOO_LONG_HINT) || /^……还有 \d+ 行报错$/.test(l));
  if (!errs.length) {
    const rest = body.filter((l) => !isProgress(l));
    return (prefix + rest.join('\n')).trim() || raw.trim();
  }
  const tooLong = errs.filter((l) => /Filename too long/i.test(l));
  const others = [...new Set(errs.filter((l) => !/Filename too long/i.test(l) && !/^……还有 \d+ 行报错$/.test(l)))];
  const out: string[] = [];
  if (tooLong.length) {
    const sample = tooLong[0].match(/unable to create file (.*?): Filename too long/i)?.[1];
    out.push(`${TOO_LONG_HINT}。${tooLong.length} 个文件路径过长${sample ? `（例如 ${sample}）` : ''}`);
  }
  const keep = others.slice(0, maxLines);
  out.push(...keep);
  const before = errs.find((l) => /^……还有 \d+ 行报错$/.test(l));
  if (others.length > keep.length) out.push(`……还有 ${others.length - keep.length} 行报错`);
  else if (before) out.push(before);
  return (prefix + out.join('\n')).trim();
}

/** 报错里有没有“路径过长” */
export const isTooLong = (msg: string) => /Filename too long|路径太长|path too long/i.test(msg);
