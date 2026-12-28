// Awen 翻你们以前的聊天（你 2026-12-18 要的）：她每轮只看到最近 40 条，随口聊了几天才想清楚要开事项时，
// 前面聊过的背景会漏。read_chat 让她按关键词找、或者往前翻一页，开事项前把前情带进去。只读，只看 Awen 聊天本身。
import type { SessionEvent } from '../../shared/protocol';
import { mediaNote } from './chatfiles';

export interface ChatLine { seq: number; time: string; from: '你' | 'Awen'; text: string; hit?: boolean }

const MAX_TEXT = 600;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

/**
 * events：Awen 聊天的全部事件（旧到新）。
 * query：关键词（空格分开，都要出现，不分大小写）；没写就按时间往前翻一页。
 * before：只看这个编号之前的（往前翻页用上次结果里的 next_before）。
 * 有关键词时，每条命中带上前一条（多半是对方说的），方便看懂语境。
 */
export function readChat(events: SessionEvent[], o: { query?: string; before?: number; limit?: number; preview?: boolean; fmt: (ts: number) => string }): { lines: ChatLine[]; matches?: number; next_before?: number } {
  const limit = Math.min(Math.max(Math.floor(o.limit ?? 20), 1), 50);
  const all = events.filter(e => (e.kind === 'user' || e.kind === 'sup_msg') && e.seq < (o.before ?? Infinity));
  const terms = String(o.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const excerpt = (text: string) => {
    if (!o.preview || !terms.length) return clip(text, MAX_TEXT);
    const start = Math.max(0, text.toLowerCase().indexOf(terms[0]) - 32);
    return (start ? '…' : '') + clip(text.slice(start), 180);
  };
  const line = (e: SessionEvent, hit?: boolean): ChatLine => ({
    seq: e.seq, time: o.fmt(e.ts), from: e.kind === 'user' ? '你' : 'Awen',
    text: excerpt(e.kind === 'user' || e.kind === 'sup_msg' ? String(e.text ?? '') : '') + (e.kind === 'sup_msg' ? mediaNote(e.media) : ''), ...(hit ? { hit: true } : {}),
  });
  if (!terms.length) {
    const page = all.slice(-limit);
    return { lines: page.map(e => line(e)), next_before: all.length > page.length ? page[0]?.seq : undefined };
  }
  const textOf = (e: SessionEvent) => (e.kind === 'user' || e.kind === 'sup_msg' ? String(e.text ?? '') : '').toLowerCase();
  const hits: number[] = [];
  for (let i = all.length - 1; i >= 0 && hits.length < limit; i--) {
    const text = textOf(all[i]);
    if (terms.every(t => text.includes(t))) hits.push(i);
  }
  hits.reverse();
  const picked = new Map<number, boolean>();
  for (const i of hits) { if (i > 0 && !picked.has(i - 1)) picked.set(i - 1, false); picked.set(i, true); }
  const lines = [...picked.entries()].sort((a, b) => a[0] - b[0]).map(([i, hit]) => line(all[i], hit));
  const older = hits.length >= limit ? all[hits[0]].seq : undefined;
  return { lines, matches: hits.length, ...(older !== undefined ? { next_before: older } : {}) };
}
