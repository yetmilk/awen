// 秘书消息的已读 / 未读。
// - 每个账号一个“已读到第几条”（秘书会话的 seq，存在秘书会话 meta 的 supReadSeq），所有设备共用：
//   哪台设备看到了就上报 sup_read，relay 只许往前挪，再广播 supervisor（带 readSeq / seen / unread）给这个账号的所有设备。
// - 跳着看过的（下面的看了、上面的还没看）单独记在 supSeen，前面的补齐了就并进已读位置。以前只有那台设备自己知道，
//   离开聊天 / 换台设备数字又跳回去（2026-12-22）。
// - 未读数 = 已读位置之后、没单独看过的 Awen 的话（unreadable）；你自己说的话、系统消息不算。
// - 秘书消息推送过的（结果、紧急提醒）记下 tag 和 seq：读到那条以后，手机通知栏里的推送一起清掉。
import type { SessionEvent } from '../../shared/protocol';

/**
 * 这一条要不要算未读（网页 relay/public/supread.js 的 countable 是同一套，supread.test.ts 核对两边一致）。
 * 聊天里的确认卡要算：它只在聊天里，不在「待你处理」（chatasks.ts）。不算的：
 * - “正在查…”状态行：查到的结果会另发一条，以前一次查询算两条
 * - 系统动作的一行灰字回执（chatweight.js 的 isSysAct）：点进去没有对应的消息
 */
export function unreadable(e: SessionEvent): boolean {
  if (e.kind !== 'sup_msg' || e.quick?.state === 'running') return false;
  if (e.cards?.length || e.taskCards?.length || e.options?.length || e.machineCards?.length || e.doneCards?.length || e.confirmId || e.result) return true;
  const text = String(e.text ?? '').trim();
  return !(/^自动执行：/.test(text) || (!e.title && /^✓\s/.test(text) && !text.includes('\n')));
}

/** 秘书说的话里 seq > readSeq、也没单独看过的条数 */
export function countUnread(events: readonly SessionEvent[], readSeq: number, seen: readonly number[] = []): number {
  let n = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.seq <= readSeq) break; // 事件按 seq 递增
    if (unreadable(e) && !seen.includes(e.seq)) n++;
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

export interface SupReadState {
  readSeq: number;
  /** 已读位置之后单独看过的（升序） */
  seen: number[];
}

/**
 * 网页上报：读到了 want，另外还看过 seen 这几条。返回新的状态；没有变化返回 null。
 * tail：已读位置之后的事件。前面都看过了就把已读位置往前挪（全看过 = 读到最后一条）。
 */
export function applyRead(cur: SupReadState, want: unknown, seen: unknown, lastSeq: number, tail: readonly SessionEvent[]): SupReadState | null {
  const list = Array.isArray(seen) ? seen.slice(0, 1000).map(Number) : [];
  let readSeq = (want == null && list.length ? null : nextReadSeq(cur.readSeq, want, lastSeq)) ?? cur.readSeq;
  const known = new Set(tail.filter(unreadable).map((e) => e.seq));
  const all = new Set([...cur.seen, ...list.filter((x) => known.has(x))]);
  if (readSeq === cur.readSeq && all.size === cur.seen.length) return null;
  const left = tail.find((e) => e.seq > readSeq && unreadable(e) && !all.has(e.seq));
  readSeq = Math.max(readSeq, left ? left.seq - 1 : lastSeq);
  return { readSeq, seen: [...all].filter((x) => x > readSeq).sort((a, b) => a - b) };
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
