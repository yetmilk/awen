// 磁盘保护：按每块盘的总量算两条线（shared/resfloor.ts）：预警线 diskWarnBytes（低于它主动收起工作目录）、红线 diskFloorBytes。
// 平时随便开；剩余空间低于红线时：不新建 worktree、新会话先排队，同时清空预备池、紧急收起工作目录（见 reclaim.ts），
// 空间回来后自动开始（不拒绝、不找用户）。偏紧线（兜底线的 TIGHT_FACTOR 倍）只用来显示。
// 检查间隔、每个项目 worktree 上限、关闭后保留天数、闲置天数、总空间上限、自动收起开关可以在设置页改（写进 config.json 的 "disk" 里改，也可以用环境变量覆盖（环境变量优先），见 diskSettings。
// worktree 的回收在 reclaim.ts。

import fs from 'node:fs';
import path from 'node:path';
import type { DiskVolume } from '../../shared/protocol';
import { diskFloorBytes, diskWarnBytes } from '../../shared/resfloor';

const GB = 1024 ** 3;

/** Awen 数据目录（ERRAND_HOME / config.json 的 dataDir / ~/.errand，见 datahome.ts）；磁盘检查看的就是它所在的盘 */
export { awenHome } from './datahome';

/** config.json 里的 "disk"（都可以不写，用默认值）。以前的 worktreeMinFreeGB / worktreeMinFreePct / warnFreeGB / criticalFreeGB 已经不用了（按盘的大小自动算） */
export interface DiskConfig {
  /** 每个项目最多留几个工作目录（默认 5）：超出从闲置最久的开始收起 */
  maxWorktreesPerProject?: number;
  /** 多久检查一次（分钟，默认 5） */
  checkMinutes?: number;
  /** 自动收起工作目录：true 开（默认）、false 关。磁盘低于预警线 / 红线时不管开没开都会收 */
  autoReclaim?: boolean;
  /** 事项关闭（会话归档）后过几天收起工作目录（默认 1；0 = 下次检查就收） */
  closeDays?: number;
  /** 事项开着但多少天没跑过就收起（默认 14；0 = 不按闲置收） */
  idleDays?: number;
  /** 工作目录 + 预备池的实占上限（GB；默认 0 = 自动，盘的 25%） */
  budgetGB?: number;
}

export interface DiskSettings {
  maxWorktrees: number;
  checkMs: number;
  autoReclaim?: boolean;
  /** 关闭后保留多久（毫秒） */
  closeMs: number;
  /** 闲置多久收起（毫秒；0 = 不按闲置收） */
  idleMs: number;
  /** 总空间上限（字节；0 = 自动） */
  budgetBytes: number;
}

/** 总空间上限“自动”时按盘的多少算 */
export const AUTO_BUDGET_RATIO = 0.25;
/** 这块盘上工作目录 + 预备池的实占上限 */
export const budgetFor = (s: DiskSettings, total: number) => s.budgetBytes || Math.round(total * AUTO_BUDGET_RATIO);

const ENV = {
  maxWorktreesPerProject: 'ERRAND_WT_MAX_PER_PROJECT',
  checkMinutes: 'ERRAND_DISK_CHECK_MIN',
  autoReclaim: 'ERRAND_WT_AUTO_RECLAIM',
  closeDays: 'ERRAND_WT_CLOSE_DAYS',
  idleDays: 'ERRAND_WT_IDLE_DAYS',
  budgetGB: 'ERRAND_WT_BUDGET_GB',
} as const;

/** 合并默认值、config.json、环境变量（环境变量优先）；不合法的值（负数、非数字）忽略 */
export function diskSettings(cfg: DiskConfig | undefined, env: NodeJS.ProcessEnv = process.env): DiskSettings {
  const num = (key: Exclude<keyof DiskConfig, 'autoReclaim'>, def: number) => {
    for (const raw of [env[ENV[key]], cfg?.[key]]) {
      if (raw === undefined || raw === null || raw === '') continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return def;
  };
  let autoReclaim: boolean | undefined = typeof cfg?.autoReclaim === 'boolean' ? cfg.autoReclaim : undefined;
  const ea = env[ENV.autoReclaim];
  if (ea && /^(1|true|on|yes)$/i.test(ea)) autoReclaim = true;
  else if (ea && /^(0|false|off|no)$/i.test(ea)) autoReclaim = false;
  return {
    maxWorktrees: Math.max(1, Math.floor(num('maxWorktreesPerProject', 5))),
    checkMs: Math.max(1, num('checkMinutes', 5)) * 60_000,
    closeMs: Math.min(365, num('closeDays', 1)) * 86_400_000,
    idleMs: Math.min(365, num('idleDays', 14)) * 86_400_000,
    budgetBytes: Math.round(num('budgetGB', 0) * GB),
    ...(autoReclaim !== undefined ? { autoReclaim } : {}),
  };
}

let settings: DiskSettings = diskSettings(undefined);
export const getDiskSettings = () => settings;
export function setDiskSettings(s: DiskSettings) {
  settings = s;
}

export const fmtGB = (bytes: number) => `${(bytes / GB).toFixed(bytes < 10 * GB ? 1 : 0)}GB`;

/** 这块盘的各级线：critical = 红线（停新建、紧急收起），warn = 预警线（主动收起），见 shared/resfloor.ts */
export function diskThresholds(total: number): { warnBytes: number; criticalBytes: number } {
  return { warnBytes: diskWarnBytes(total), criticalBytes: diskFloorBytes(total) };
}

/** 剩余空间的级别 */
export function diskLevel(free: number, total: number): DiskVolume['level'] {
  const t = diskThresholds(total);
  if (free < t.criticalBytes) return 'critical';
  if (free < t.warnBytes) return 'warn';
  return 'ok';
}

/** 能不能建 worktree：剩余空间低于兜底线时返回给人看的原因 */
export function worktreeSpaceError(free: number, total: number, where: string): string | undefined {
  const floor = diskFloorBytes(total);
  if (free >= floor) return undefined;
  return (
    `磁盘快写满了，没有新建 worktree：${where} 所在的盘只剩 ${fmtGB(free)}（共 ${fmtGB(total)}，红线 ${fmtGB(floor)}）。` +
    `系统会自动收起闲置的工作目录腾空间，空间回来后重新开始这个会话就行`
  );
}

/** 目录（不存在就往上找存在的那层）所在盘的剩余 / 总空间；读不到返回 undefined */
export function freeSpace(dir: string): { free: number; total: number; dev: number } | undefined {
  let cur = path.resolve(dir);
  for (;;) {
    try {
      const st = fs.statSync(cur);
      const fsInfo = fs.statfsSync(cur);
      return { free: Number(fsInfo.bavail) * Number(fsInfo.bsize), total: Number(fsInfo.blocks) * Number(fsInfo.bsize), dev: st.dev };
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return undefined;
      cur = up;
    }
  }
}

/** 可以中途停下的 sleep（停了马上返回，不留监听） */
const abortableSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/** 读剩余空间 / 等待的入口（测试里换掉，模拟盘快写满） */
export const diskProbe = { freeSpace, sleep: abortableSleep };

/** 建 worktree 前检查（dir：要建的 worktree 目录）；空间不够时返回原因，不动任何文件 */
export function worktreeSpaceProblem(dir: string): string | undefined {
  const info = diskProbe.freeSpace(dir);
  if (!info) return undefined; // 读不到磁盘信息时不拦（老系统 / 网络盘），照旧建
  return worktreeSpaceError(info.free, info.total, path.dirname(dir));
}

/** 建 worktree 前：盘快写满就等（先自动回收可以安全删除的 worktree），空间回来接着建；不超时、不拒绝，会话停了才抛错 */
export async function waitWorktreeSpace(
  dir: string,
  a: { signal?: AbortSignal; notify?: (text: string) => void; onWait?: (waiting: boolean) => void } = {},
): Promise<void> {
  let told = false;
  let lastRelief = 0;
  for (;;) {
    a.signal?.throwIfAborted();
    const why = worktreeSpaceProblem(dir);
    if (!why) {
      if (told) {
        a.notify?.('磁盘空间回来了，接着建工作目录');
        a.onWait?.(false);
      }
      return;
    }
    if (relief && Date.now() - lastRelief >= RELIEF_GAP_MS) {
      lastRelief = Date.now();
      try {
        await relief();
      } catch {}
      if (!worktreeSpaceProblem(dir)) continue;
    }
    if (!told) {
      a.onWait?.(true);
      a.notify?.(`排队中：${why.replace(/。系统会自动收起.*$/, '')}。系统正在收起闲置的工作目录腾空间，空间回来后自动接着建，不用处理`);
      told = true;
    }
    await diskProbe.sleep(DISK_POLL_MS, a.signal);
  }
}

/** 这几个目录所在的盘（同一块盘只算一次），按剩余空间从少到多 */
export function volumes(dirs: string[]): DiskVolume[] {
  const seen = new Map<number, DiskVolume>();
  for (const d of dirs) {
    const info = freeSpace(d);
    if (!info || seen.has(info.dev)) continue;
    seen.set(info.dev, { path: d, free: info.free, total: info.total, level: diskLevel(info.free, info.total) });
  }
  return [...seen.values()].sort((a, b) => a.free - b.free);
}

const RANK = { ok: 0, warn: 1, critical: 2 } as const;
export const worstLevel = (vs: DiskVolume[]): DiskVolume['level'] => vs.reduce<DiskVolume['level']>((w, v) => (RANK[v.level] > RANK[w] ? v.level : w), 'ok');

/** 磁盘低于红线时开新会话要排队的原因（不满返回 undefined）。每次现查，空间恢复后自动解除 */
export function newWorkerBlocked(dirs: string[], vols: (dirs: string[]) => DiskVolume[] = volumes): string | undefined {
  const v = vols(dirs).find((x) => x.level === 'critical');
  if (!v) return undefined;
  return `${v.path} 所在的盘只剩 ${fmtGB(v.free)}（快写满了，红线 ${fmtGB(diskFloorBytes(v.total))}）`;
}

/** 磁盘快写满时怎么腾空间（main.ts 接上 DiskMonitor：马上回收可以安全删除的 worktree） */
let relief: (() => Promise<void>) | undefined;
export function setDiskRelief(fn: () => Promise<void>) {
  relief = fn;
}
export const getDiskRelief = () => relief;

export interface DiskWaitArgs {
  signal?: AbortSignal;
  notify: (text: string) => void;
  /** 测试用 */
  vols?: (dirs: string[]) => DiskVolume[];
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  relieve?: () => Promise<void>;
}

/** 回收之间至少隔多久（回收要扫 git 状态，不每次轮询都做） */
const RELIEF_GAP_MS = 5 * 60_000;
const DISK_POLL_MS = 30_000;

/**
 * 开新会话前：磁盘低于红线就排队（先自动回收可以安全删除的 worktree），空间回来自动开始。
 * 不超时、不拒绝：返回 undefined 表示可以开始，返回字符串只有会话停了这一种。
 */
export async function waitForDisk(dirs: string[], a: DiskWaitArgs): Promise<string | undefined> {
  const sleep = a.sleep ?? diskProbe.sleep;
  const relieve = a.relieve ?? relief;
  let told = false;
  let lastRelief = 0;
  for (;;) {
    if (a.signal?.aborted) return '会话已停止';
    const why = newWorkerBlocked(dirs, a.vols);
    if (!why) {
      if (told) a.notify('磁盘空间回来了，开始干活');
      return undefined;
    }
    if (relieve && Date.now() - lastRelief >= RELIEF_GAP_MS) {
      lastRelief = Date.now();
      try {
        await relieve();
      } catch {}
      if (!newWorkerBlocked(dirs, a.vols)) continue;
    }
    if (!told) {
      a.notify(`排队中：${why}。系统正在收起闲置的工作目录腾空间，空间回来后自动开始，不用处理`);
      told = true;
    }
    await sleep(DISK_POLL_MS, a.signal);
  }
}

/** 磁盘状态一句话 */
export function diskText(vs: DiskVolume[]): string {
  if (!vs.length) return '读不到磁盘信息';
  const v = vs[0];
  const where = `${v.path} 所在的盘剩 ${fmtGB(v.free)}（共 ${fmtGB(v.total)}）`;
  if (v.level === 'critical') return `${where}，低于红线：新会话排队，正在收起闲置的工作目录`;
  if (v.level === 'warn') return `${where}，低于预警线：正在收起闲置的工作目录`;
  return where;
}
