// 等你决定的事放久了再提一次：同一段等待（id + since 不变）开始等后过了 NUDGE.afterMs 还没处理，
// 再推送一次、在 Awen 聊天里再说一次。每段等待只再提一次；处理了 / 换了新问题（since 变了）重新算。
// 夜里（本地 23:00–08:00）先不提，等到早上 8 点再说。记录落盘（relay 重启 / 部署后不重复提）。

export const NUDGE = {
  /** 开始等多久后再提一次（默认 4 小时；0 = 关掉） */
  afterMs: Number(process.env.ASK_NUDGE_MS ?? 4 * 3600_000),
  /** 多久看一次 */
  tickMs: Number(process.env.ASK_NUDGE_TICK_MS) || 5 * 60_000,
  /** 夜里不提（本地小时，[from, to)）；ASK_NUDGE_QUIET=off 关掉 */
  quiet: process.env.ASK_NUDGE_QUIET === 'off' ? undefined : { from: 23, to: 8 },
};

export interface NudgeItem {
  id: string;
  since: number;
}

/** 账号 → 事的 id → 已经再提过的那段等待的 since */
export type NudgeState = Record<string, Record<string, number>>;

export class NudgeTracker {
  private seen = new Map<string, Map<string, number>>();
  dirty = false;
  constructor(state?: NudgeState) {
    for (const [acc, recs] of Object.entries(state ?? {})) this.seen.set(acc, new Map(Object.entries(recs)));
  }
  /** 现在在等你的事里，该再提一次的（等够了、这段等待还没再提过）；不再等的记录顺手清掉 */
  due<T extends NudgeItem>(acc: string, items: T[], now: number, afterMs = NUDGE.afterMs): T[] {
    let m = this.seen.get(acc);
    const ids = new Set(items.map((x) => x.id));
    if (m) for (const id of [...m.keys()]) if (!ids.has(id)) { m.delete(id); this.dirty = true; }
    if (afterMs <= 0) return [];
    return items.filter((x) => now - x.since >= afterMs && m?.get(x.id) !== x.since);
  }
  mark(acc: string, items: NudgeItem[]) {
    let m = this.seen.get(acc);
    if (!m) this.seen.set(acc, (m = new Map()));
    for (const x of items) m.set(x.id, x.since);
    if (items.length) this.dirty = true;
  }
  toJSON(): NudgeState {
    const out: NudgeState = {};
    for (const [acc, m] of this.seen) if (m.size) out[acc] = Object.fromEntries(m);
    return out;
  }
}

/** 现在是不是夜里（不打扰） */
export function quietNow(now: number, tz: string, quiet: { from: number; to: number } | null | undefined = NUDGE.quiet): boolean {
  if (!quiet) return false;
  const h = localHour(now, tz);
  return quiet.from > quiet.to ? h >= quiet.from || h < quiet.to : h >= quiet.from && h < quiet.to;
}

function localHour(ts: number, tz: string): number {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts)));
  } catch {
    return new Date(ts).getUTCHours();
  }
}

/** “等了 4 小时” / “等了 1 天” */
export function waitedText(ms: number): string {
  const h = Math.floor(ms / 3600_000);
  if (h >= 24) return `等了 ${Math.floor(h / 24)} 天`;
  if (h >= 1) return `等了 ${h} 小时`;
  return `等了 ${Math.max(1, Math.floor(ms / 60_000))} 分钟`;
}

/** 再提时标题前面加一句“还在等你（等了 N 小时）”：推送标题和聊天标题都用 */
export function nudgeTitle(title: string, waitedMs: number): string {
  return `还在等你（${waitedText(waitedMs)}）：${title}`;
}
