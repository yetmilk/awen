// 删 worktree 之前先拆掉里面指向外部的链接（Windows 目录联接 junction / 符号链接）。
// 原因：git worktree remove（加不加 --force 都一样）在 Windows 上会顺着 junction 进去，把目标目录里的真实文件删掉。
// 2026-12-07 有工人把工作树的 agent\node_modules 联接到主目录，归档清理时主目录的依赖被删了一半，电脑端重启后起不来。
// 这里只删链接本身（不跟进去），目标原样不动。
import fs from 'node:fs';
import path from 'node:path';

/** 不往里找的目录：.git 是 git 自己的；依赖 / Unity 缓存目录本身是链接时照样拆，只是不再往里递归（太大，里面的链接随目录一起删也不会出界） */
const NO_DESCEND = new Set(['.git', 'node_modules', 'Library', 'Temp', 'obj']);
const MAX_DEPTH = 6;

const inside = (root: string, p: string) => {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** 链接指向哪里（解析不出来就当外部，照样拆） */
function linkTarget(p: string): string | undefined {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/** 只删链接本身：Windows 上 junction / 目录符号链接用 rmdir（不会进到目标里），其余 unlink */
function removeLinkOnly(p: string) {
  try {
    fs.unlinkSync(p);
  } catch (err) {
    if (process.platform !== 'win32') throw err;
    fs.rmdirSync(p);
  }
}

/**
 * 找出 dir 里指向 dir 外面的 junction / 符号链接并删掉链接本身，返回删掉的路径。
 * 指向工作树内部的链接不动（删目录时 git 不会因为它删到外面去）。出错的单个链接记下来跳过，不影响其他。
 */
export function removeExternalLinks(dir: string): string[] {
  const removed: string[] = [];
  let root: string;
  try {
    root = fs.realpathSync.native(dir);
  } catch {
    return removed;
  }
  const stack: [string, number][] = [[dir, 0]];
  while (stack.length) {
    const [d, depth] = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        const target = linkTarget(p);
        if (target && inside(root, target)) continue;
        try {
          removeLinkOnly(p);
          removed.push(p);
        } catch (err) {
          console.warn(`[worktree] 拆链接 ${p} 失败：${(err as Error).message}`);
        }
        continue;
      }
      if (st.isDirectory() && depth < MAX_DEPTH && !NO_DESCEND.has(e.name)) stack.push([p, depth + 1]);
    }
  }
  if (removed.length) console.warn(`[worktree] 删除 ${dir} 前拆掉了 ${removed.length} 个指向外部的链接（只删链接，不动目标）：${removed.join('、')}`);
  return removed;
}
