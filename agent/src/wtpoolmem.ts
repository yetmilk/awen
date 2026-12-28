// 预备工作目录（wtpool.ts 的 prewarm）看内存：大工程的 git worktree add 能吃掉 4GB 左右，
// 12-15 ～ 12-23 有台 Windows 笔记本每次领走一个预备目录，两分钟后整机内存就被后台补建的 git 吃到见底。
// 预备只是为了下次快一点，不值得和正在干的活抢内存：
// - 开始前：可用内存低于 startLine 就不建（下次磁盘检查时再看）；
// - 途中：每 POLL_MS 看一次，低于 stopLine 就停掉，之后 COOLDOWN_MS 内整台电脑都不再试（免得反复建一半、删掉、再建，或者换个项目接着吃）。
import fs from 'node:fs';
import path from 'node:path';
import type { MemStatus } from '../../shared/protocol';
import { TIGHT_FACTOR, memFloorBytes } from '../../shared/resfloor';
import { readMem } from './memmonitor';

const GB = 1024 ** 3;

/** 给后台 git 留的余量（实际见过 2.8–4.6GB） */
export const PREWARM_RESERVE = 4 * GB;
export const COOLDOWN_MS = 30 * 60_000;

/** 可用内存不低于它才开始预备：兜底线 + 余量（16GB 的机器是 4.5GB），也不低于“偏紧”线 */
export const startLine = (total: number) => Math.max(memFloorBytes(total) + PREWARM_RESERVE, memFloorBytes(total) * TIGHT_FACTOR);
/** 途中低于它就停：兜底线的两倍（16GB 的机器是 1GB），赶在新会话被迫排队之前让出来 */
export const stopLine = (total: number) => memFloorBytes(total) * 2;

/** 测试里替换 */
export const prewarmMem = { read: readMem as () => Promise<Pick<MemStatus, 'total' | 'avail'>>, pollMs: 3000 };

const gb = (n: number) => `${(n / GB).toFixed(1)}GB`;

/** 现在内存够不够开始预备；不够返回原因。读不到内存时不拦 */
export async function prewarmMemProblem(): Promise<string | undefined> {
  try {
    const m = await prewarmMem.read();
    const line = startLine(m.total);
    if (m.avail < line) return `内存不宽裕：可用 ${gb(m.avail)}，要 ${gb(line)} 才在后台预备`;
  } catch {}
  return undefined;
}

/** 预备途中盯着内存，见底时调一次 onLow；返回停止函数 */
export function watchPrewarmMem(onLow: (reason: string) => void): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const next = () => {
    timer = setTimeout(() => void look(), prewarmMem.pollMs);
    timer.unref?.();
  };
  const look = async () => {
    try {
      const m = await prewarmMem.read();
      if (stopped) return;
      if (m.avail < stopLine(m.total)) {
        stopped = true;
        return onLow(`内存快见底（可用 ${gb(m.avail)}），先停下让给正在干的活`);
      }
    } catch {}
    if (!stopped) next();
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** 见底停下的时间记成文件（整台电脑一份，别的进程、电脑端重启后也认）；base 是 wtpool 目录 */
const pauseFile = (base: string) => path.join(base, 'prewarm.paused');
export function pauseForMem(base: string) {
  try {
    fs.writeFileSync(pauseFile(base), `${Date.now()}\n`);
  } catch {}
}
export function memPaused(base: string): boolean {
  try {
    const age = Date.now() - fs.statSync(pauseFile(base)).mtimeMs;
    return age >= 0 && age < COOLDOWN_MS;
  } catch {
    return false;
  }
}
