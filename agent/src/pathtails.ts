// 数据目录设置页用：各项目工作目录里最长路径“数据目录后面那一截”有多长（Windows），选迁移目标时提示路径会不会超 260。
// 按 HEAD 提交缓存（ls-tree 一个 7 万文件的 Unity 工程要一两秒）。
import type { DataDirPathTail } from '../../shared/datadir';
import type { ProjectConfig } from './config';
import { gitRun } from './git';
import { longestPath, pathTail } from './longpath';
import { safeSeg } from './workspace';

const cache = new Map<string, { head: string; tail: DataDirPathTail }>();

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await gitRun(cwd, args)).trim();
  } catch {
    return null;
  }
}

/** 一个项目的尾巴；不是 git 仓库 / 没有提交返回 undefined */
export async function projectPathTail(p: ProjectConfig): Promise<DataDirPathTail | undefined> {
  if (p.chat) return undefined;
  const head = await tryGit(p.path, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  if (!head) return undefined;
  const hit = cache.get(p.path);
  if (hit && hit.head === head) return hit.tail;
  const out = await tryGit(p.path, ['ls-tree', '-r', '--name-only', head]);
  if (out == null) return undefined;
  const l = longestPath(out);
  const tail: DataDirPathTail = { projectId: p.id, project: p.name, tail: pathTail(safeSeg(p.id, 24), l.length), longest: l.path };
  cache.set(p.path, { head, tail });
  return tail;
}

/** 所有项目的尾巴（只在 Windows 上算；其他系统没有 260 的限制，返回 undefined） */
export async function pathTails(projects: ProjectConfig[], platform: NodeJS.Platform = process.platform): Promise<DataDirPathTail[] | undefined> {
  if (platform !== 'win32') return undefined;
  const out: DataDirPathTail[] = [];
  for (const p of projects) {
    const t = await projectPathTail(p).catch(() => undefined);
    if (t) out.push(t);
  }
  return out.sort((a, b) => b.tail - a.tail);
}
