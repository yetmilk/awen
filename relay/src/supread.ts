// 秘书消息的已读 / 未读（像微信：打开秘书聊天就算读完）。
// - 每个账号一个“已读到第几条”（秘书会话的 seq，存在秘书会话 meta 的 supReadSeq），所有设备共用：
//   哪台设备打开了秘书聊天就上报 sup_read，relay 只许往前挪，再广播 supervisor（带 readSeq / unread）给这个账号的所有设备。
// - 未读数 = seq 大于已读位置的秘书消息（sup_msg）条数；你自己说的话、系统消息不算。
// - 秘书消息推送过的（结果、紧急提醒）记下 tag 和 seq：读到那条以后，手机通知栏里的推送一起清掉。
import type { SessionEvent } from '../../shared/protocol';

/** 秘书说的话里 seq > readSeq 的条数 */
export function countUnread(events: readonly SessionEvent[], readSeq: number): number {
  let n = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.seq <= readSeq) break; // 事件按 seq 递增
    if (e.kind === 'sup_msg') n++;
  }
  return n;
}

/**
 * 网页上报读到了 want（不带 = 全部）：新的已读位置；不往前挪（旧的、重复的、乱填的）返回 null。
 * 不超过 lastSeq（还没发生的消息不能算读过）
 */
export function nextReadSeq(cur: number | undefined, want: unknown, lastSeq: number): number | null {
  const target = want == null ? lastSeq : Number(want);
  if (!Number.isFinite(target)) return null;
  const v = Math.min(Math.floor(target), lastSeq);
  return v > (cur ?? -1) ? v : null;
}

/** 推送过的秘书消息：账号 → tag → 那条消息的 seq（只在内存里；relay 重启后的旧推送照旧由定时清理兜底） */
export class SupPushTags {
  private m = new Map<string, Map<string, number>>();

  note(acc: string, tag: string, seq: number) {
    let t = this.m.get(acc);
    if (!t) this.m.set(acc, (t = new Map()));
    t.set(tag, seq);
  }

  /** 读到 readSeq 了：取出（并忘掉）对应消息已经读过的 tag */
  takeRead(acc: string, readSeq: number): string[] {
    const t = this.m.get(acc);
    if (!t) return [];
    const out: string[] = [];
    for (const [tag, seq] of t) if (seq <= readSeq) out.push(tag);
    for (const tag of out) t.delete(tag);
    if (!t.size) this.m.delete(acc);
    return out;
  }
}
