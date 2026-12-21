// 电脑端重启打断工人后的自动继续（2026-12-18）：以前“重启”这一类连着最多自动继续 2 次，
// 只要中间没正常结束一轮就一直累计。部署扎堆时电脑端几分钟重启一次（13:01、13:05、13:08），
// 工人每次续上后都在正常干活，第 3 次被打断就不再续，停在“已中断”没人管（266 号事项）。
// 现在：续上后干了 RESTART_PROGRESS_MS 以上才又被重启打断的，算新的一次，不累计“连着”的次数；
// 防失控只留总上限 RESTART_TOTAL（一串里因重启自动继续的总次数）。
import type { AutoResume } from '../../shared/protocol';

/** 续上之后干了这么久才又被重启打断：不算连着被打断 */
export const RESTART_PROGRESS_MS = 2 * 60_000;
/** 一串里因电脑端重启自动继续的总上限 */
export const RESTART_TOTAL = 12;

/** 这次重启打断之前，上一次自动继续之后已经干了一阵（重启类） */
export function restartProgressed(prev: AutoResume | undefined, now: number): boolean {
  return !!prev && !prev.off && prev.reason === 'restart' && !!prev.resumedAt && now - prev.resumedAt >= RESTART_PROGRESS_MS;
}

/** 这一串里因重启自动继续的次数（含这一次） */
export function restartCount(prev: AutoResume | undefined, cls: AutoResume['reason']): number {
  const before = prev && !prev.off ? (prev.restarts ?? (prev.reason === 'restart' ? prev.attempt : 0)) : 0;
  return before + (cls === 'restart' ? 1 : 0);
}
