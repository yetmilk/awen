// 电脑端自己的文件放哪：附件、成品、缓存、Awen 的工作目录（.local），随程序带的脚本（scripts）。
// - 源码版：agent/.local、agent/scripts；
// - 安装包版：<agent-home>/local、<程序目录>/scripts。以前安装包版写在程序目录旁边（App 自带的那份在 .app 里面、下载的在
//   agent/versions/.local）：换一次版本目录就变，App 外壳一更新，.app 里的附件和成品就全没了。
// relay 记着这些文件的完整路径，所以换过地方的旧目录要接着能读（oldLocalDirs、localFile）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 按环境算出两个目录（纯函数，方便测试）。ERRAND_PKG_HOME 由 datahome.ts 设；它还没跑时 ERRAND_HOME 就是 agent-home */
export function appDirs(here = HERE, env: NodeJS.ProcessEnv = process.env): { local: string; scripts: string; old: string[] } {
  const home = env.ERRAND_PACKAGED === '1' ? env.ERRAND_PKG_HOME || env.ERRAND_HOME : undefined;
  if (!home) return { local: path.resolve(here, '../.local'), scripts: path.resolve(here, '../scripts'), old: [] };
  const old = [path.join(home, 'agent', 'versions', '.local'), path.resolve(here, '../.local')];
  return { local: path.join(home, 'local'), scripts: path.join(here, 'scripts'), old: [...new Set(old)] };
}

const dirs = appDirs();
export const LOCAL_DIR = dirs.local;
export const SCRIPTS_DIR = dirs.scripts;
/** App 资源目录里的旧 .local（电脑端由 App 当 Node 跑，execPath 就是 App 的可执行文件） */
function bundledLocal(exec = process.execPath): string | undefined {
  if (process.env.ERRAND_PACKAGED !== '1' || process.env.ELECTRON_RUN_AS_NODE !== '1') return undefined;
  return process.platform === 'darwin' ? path.resolve(exec, '../../Resources/.local') : path.join(path.dirname(exec), 'resources', '.local');
}
const old = new Set([...dirs.old, bundledLocal()].filter((d): d is string => !!d));

/** config.json 的 oldLocalDirs（源码版转成安装包版时 App 记下的，见 desktop-app/src/gitconvert.js） */
export function addOldLocalDirs(list: unknown) {
  if (!Array.isArray(list)) return;
  for (const d of list) if (typeof d === 'string' && path.isAbsolute(d) && path.resolve(d) !== LOCAL_DIR) old.add(path.resolve(d));
}

export const oldLocalDirs = () => [...old];

/** 某一类文件现在和以前的目录（uploads、deliverables……），现在的排第一 */
export const localRoots = (name: string) => [LOCAL_DIR, ...old].map((d) => path.join(d, name));

/** App 自带的那份以前写在 .app（安装目录）里，下次换外壳就没了：趁还在，把附件和成品抄一份到新位置（原处不动，记着的路径照样能读） */
export async function rescueBundled(from = bundledLocal(), to = LOCAL_DIR): Promise<number> {
  let n = 0;
  if (!from || path.resolve(from) === path.resolve(to)) return n;
  for (const name of ['uploads', 'deliverables', 'query-files']) {
    const src = path.join(from, name);
    if (!fs.existsSync(src)) continue;
    await fs.promises.cp(src, path.join(to, name), { recursive: true, force: false, preserveTimestamps: true });
    n++;
  }
  return n;
}

/** 以前记下的路径现在在哪：原处还在就是原处；挪走了就换成新位置里的同名文件 */
export function localFile(p: string, roots = [...old], to = LOCAL_DIR): string {
  if (!path.isAbsolute(p) || fs.existsSync(p)) return p;
  for (const d of roots) {
    const rel = path.relative(d, path.resolve(p));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const moved = path.join(to, rel);
    if (fs.existsSync(moved)) return moved;
  }
  return p;
}
