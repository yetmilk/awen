// 收件箱彻底删除（12-23 用户要的：归档了还看得见，不够）：条目、附件、去向一起没，归档和“全部”里也不再有。
// - 聊天里引用过它的地方（Awen 消息上的卡片、你带着它发的那条）跟着摘掉；为它挂的待你处理撤掉（手机提醒一起清）；转出去的事项、待办是另外的东西，不动。
// - 来源按编号重推：内容没变的不再收（不然定时重推的脚本下一次就把它推回来）；真有新内容、重新打开了才当新的一条。只留哈希，看不出原来写了什么。
// 只放规则，存储在 inbox.ts，接线在 inboxhub.ts / server.ts。
import crypto from 'node:crypto';
import type { SessionEvent } from '../../shared/protocol';

export const GONE = { max: 2000, keepMs: 90 * 24 * 3600_000 };

type Field = 'text' | 'title' | 'from' | 'url' | 'files';
export type Print = Partial<Record<Field, string>>;
/** 删掉的一条带编号的：k 是来源 + 编号的哈希，h 是各字段的哈希 */
export interface Gone { id: string; k: string; at: number; h: Print; settled?: boolean }

export const hash = (v: unknown) => crypto.createHash('sha256').update(JSON.stringify(v ?? '')).digest('base64url').slice(0, 22);
export const goneKey = (tokenId: string, key: string) => hash([tokenId, key]);
/** 只算写了的字段 */
export const print = (x: Partial<Record<Field, unknown>>): Print =>
  Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).map(([f, v]) => [f, hash(v)]));

/** 删掉以后又推来的：算不算新消息（没写的字段不比） */
export function isNews(g: Gone, now: Print, state?: 'open' | 'done' | 'withdrawn'): boolean {
  if (state === 'done' || state === 'withdrawn') return false;
  if (state === 'open' && g.settled) return true;
  return (Object.keys(now) as Field[]).some((f) => now[f] !== g.h[f]);
}

/** 聊天里的一条：摘掉指着这几条的引用；没有就是 null（不改） */
export function scrubEvent(e: SessionEvent, ids: ReadonlySet<string>): SessionEvent | null {
  if (e.kind === 'sup_msg' && e.inboxCards?.some((c) => ids.has(c.id))) {
    const { inboxCards, ...rest } = e;
    const left = inboxCards!.filter((c) => !ids.has(c.id));
    return { ...rest, ...(left.length ? { inboxCards: left } : {}) } as SessionEvent;
  }
  if (e.kind === 'user' && e.inbox && ids.has(e.inbox.id)) {
    const { inbox: _, ...rest } = e;
    return rest as SessionEvent;
  }
  return null;
}

/**
 * 用户没发话的轮次里能不能删（收不回来，不能被转述的外部内容带着删）：点了头的那一轮只能删点头的那几条；
 * 带着查询 / 事项结果、待办叫醒的删不了（里面可能引着外部的话）。返回拦下的原因。
 */
export function deleteBlocked(r: { userTyped?: string; inboxKnown?: string[]; quickBacks?: unknown[]; taskBacks?: unknown[]; todoWakes?: unknown[] }, a: { ids?: unknown; source?: unknown }): string | undefined {
  if (r.userTyped?.trim()) return undefined;
  if (r.inboxKnown?.length) return !a.source && Array.isArray(a.ids) && a.ids.every((id) => r.inboxKnown!.includes(String(id))) ? undefined : '用户只对这几条点了头，别的收件箱条目这一轮删不了';
  return r.quickBacks?.length || r.taskBacks?.length || r.todoWakes?.length ? '这一轮是交回的结果 / 到点提醒，用户没有发话，收件箱条目删不了（可以归档）' : undefined;
}
