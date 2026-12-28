// 执行 AI 收尾时直接问用户的（会话的 pending）带时限的：和待你处理卡片（userasks.ts）同一套——快到期前再提醒一次，过期了标出来。
import type { PendingInfo } from '../../shared/protocol';
import { UASK } from './userasks';

/** 到期时刻：从执行 AI 报的那一刻起算（报完到这一轮结束还有一会儿） */
export function expiryOf(report: { expiresInSec?: number; ts?: number } | undefined, now: number): { expiresAt?: number } {
  const secs = Number(report?.expiresInSec);
  return Number.isFinite(secs) && secs > 0 ? { expiresAt: (report!.ts ?? now) + secs * 1000 } : {};
}

/** 清洗电脑端报上来的秒数；超过 30 天的不当时限 */
export function cleanExpiry(v: unknown): { expiresInSec?: number } {
  const secs = Math.round(Number(v));
  return v != null && Number.isFinite(secs) && secs > 0 && secs <= 30 * 86_400 ? { expiresInSec: secs } : {};
}

/**
 * 到点走一步（就地改 p.expiry）：remind 快到期了再提醒一次；expired 刚过期。
 * 直接问的挂上时不推送（pushpolicy.ts），所以挂上就快到期的也提醒这一次 */
export function expiryStep(p: PendingInfo | undefined, now: number): 'remind' | 'expired' | undefined {
  if (!p?.expiresAt || p.expiry === 'expired') return undefined;
  if (now >= p.expiresAt) { p.expiry = 'expired'; return 'expired'; }
  if (p.held || p.expiry || p.expiresAt - now > UASK.remindBeforeMs) return undefined;
  p.expiry = 'reminded';
  return 'remind';
}

/** 推送正文里的那半句 */
export const leftText = (p: Pick<PendingInfo, 'expiresAt'>, now: number) => p.expiresAt ? `${Math.max(0, Math.round((p.expiresAt - now) / 60_000))} 分钟后过期` : '';
