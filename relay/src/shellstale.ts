// 桌面 App 外壳是不是太旧、要提醒去更新一下。外壳平时自己更新，提醒只兜“自己更新不上”的：
// - 装失败了、没法自动装：马上提醒；
// - 自更新修好之前的版本（SHELL_SELF_UPDATE_OK 以下）：自己多半更新不上，落后就提醒（接活程序会代它更新的除外，agent/src/shellassist.ts）；
// - 其他：同一个版本连续落后超过 STALE_AFTER_MS 还没换，才提醒。
export const SHELL_SELF_UPDATE_OK = '2026.1223.2';
export const STALE_AFTER_MS = 48 * 3600_000;

/** 从什么时候开始落后的（记在电脑上，relay 重启也接着算） */
export interface ShellBehind { version: string; since: number }

/** 最近一次报的更新进度（shellpush.ts） */
export interface ShellNote { phase: string; version?: string; detail?: string; at: number }
export const FAILED_PHASES = new Set(['apply_failed', 'install_failed', 'gave_up', 'manual']);

const parts = (v: string) => String(v).split(/[.+-]/).slice(0, 3).map((x) => Number(x) || 0);
export function cmpShell(a: string, b: string) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** 电脑连上时算一次：没落后返回 undefined；换了版本重新计时 */
export function shellBehind(prev: ShellBehind | undefined, current: string | undefined, latest: string | undefined, now: number): ShellBehind | undefined {
  if (!current || !latest || cmpShell(latest, current) <= 0) return undefined;
  return prev?.version === current ? prev : { version: current, since: now };
}

export const shellStale = (b: ShellBehind | undefined, now: number, o: { note?: ShellNote; assisted?: boolean } = {}) =>
  !!b && ((!!o.note && FAILED_PHASES.has(o.note.phase)) || (!o.assisted && cmpShell(b.version, SHELL_SELF_UPDATE_OK) < 0) || now - b.since >= STALE_AFTER_MS);
