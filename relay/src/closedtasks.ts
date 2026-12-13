// 回查已关闭的事项：事项做完都自动关闭了（不用用户验收），用户之后反馈“某个体验不好 / 某个问题”时，
// 负责 AI 要能查到以前做过、已关闭的事项和它们的结果，比对后重新打开（交给那个事项的负责 AI 接着办，它有当时的上下文）。
// 这里是查找和文字（纯函数，方便测试）；工具的接线在 server.ts（list_closed_tasks / reopen_task）。
import type { TaskInfo } from '../../shared/protocol';
import { parseTaskNo } from './tasks';

export const CLOSED = {
  /** 默认查最近多少天关闭的 */
  defaultDays: 30,
  maxDays: 365,
  /** 默认 / 最多列几个 */
  defaultLimit: 15,
  maxLimit: 40,
  /** 重开原因的字数上限 */
  reasonMax: 500,
  /** 同一个事项多久内只能被重开一次（防止来回开） */
  reopenGapMs: 10 * 60_000,
};

const one = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** 关键词：按空白 / 标点拆开，去掉太短的（单个字母、数字） */
export function keywords(q: unknown): string[] {
  return one(q, 200)
    .toLowerCase()
    .split(/[\s,，、;；。.!！?？/|]+/)
    .filter((w) => w.length >= 2 || /[一-鿿]/.test(w));
}

/** 事项里拿来匹配关键词的文字 */
const hay = (t: TaskInfo) => [t.title, t.goal, t.closedResult, t.statusText].filter(Boolean).join(' ').toLowerCase();

export interface ClosedItem {
  id: string;
  /** 事项编号（用户说“12 号”时对得上） */
  no?: number;
  title: string;
  closedAt: number;
  /** 关闭时的结果（没有就是负责 AI 最后写的现状） */
  result: string;
  goal?: string;
  /** 匹配到几个关键词（没给关键词时是 0） */
  hits: number;
}

/**
 * 最近关闭的事项：days 天内关闭的，有关键词时只要至少匹配一个的（匹配多的在前），否则按关闭时间新的在前。
 * exclude：不列的事项（自己）
 */
export function searchClosed(list: TaskInfo[], o: { query?: unknown; days?: unknown; limit?: unknown; now: number; exclude?: string }): ClosedItem[] {
  const days = Math.min(CLOSED.maxDays, Math.max(1, Number(o.days) || CLOSED.defaultDays));
  const limit = Math.min(CLOSED.maxLimit, Math.max(1, Math.floor(Number(o.limit) || CLOSED.defaultLimit)));
  const since = o.now - days * 24 * 3600_000;
  // 查的是编号（“12”“#12”“12号”）而且有这个编号的已关闭事项：只列它，不限关闭时间；没有就照关键词查
  const qNo = parseTaskNo(o.query);
  const byNo = qNo ? list.find((t) => t.no === qNo && t.status === 'closed' && t.id !== o.exclude) : undefined;
  const kw = byNo ? [] : keywords(o.query);
  const out: ClosedItem[] = [];
  for (const t of list) {
    if (t.status !== 'closed' || t.id === o.exclude) continue;
    if (byNo ? t !== byNo : (t.closedAt ?? 0) < since) continue;
    const h = hay(t);
    const hits = kw.filter((w) => h.includes(w)).length;
    if (kw.length && !hits) continue;
    out.push({
      id: t.id,
      ...(t.no ? { no: t.no } : {}),
      title: t.title,
      closedAt: t.closedAt ?? 0,
      result: one(t.closedResult || t.statusText || '（没有记下结果）', 200),
      ...(t.goal ? { goal: one(t.goal, 120) } : {}),
      hits,
    });
  }
  return out.sort((a, b) => b.hits - a.hits || b.closedAt - a.closedAt).slice(0, limit);
}

/** 能不能重开：要是已关闭的、不是自己、最近没被重开过 */
export function reopenCheck(target: TaskInfo | undefined, selfId: string, now: number): string | undefined {
  if (!target) return '没有这个事项（用 list_closed_tasks 查 id）';
  if (target.id === selfId) return '不能重开自己';
  if (target.status !== 'closed') return `「${target.title}」没有关闭（还在办），用 tell_secretary 告诉秘书转过去`;
  if (target.reopened && now - target.reopened.at < CLOSED.reopenGapMs) return `「${target.title}」刚被重开过`;
  return undefined;
}

/** 重开原因：去掉控制字符，必填 */
export function reopenReason(raw: unknown): string {
  const r = one(raw, CLOSED.reasonMax);
  if (!r) throw new Error('reason 不能为空：写清楚用户反馈了什么、为什么觉得是这个事项没做好');
  return r;
}

/** 被重开的事项聊天里那一条，也是它的负责 AI 这一轮收到的信息 */
export function reopenText(fromTitle: string, reason: string): string {
  return `事项「${fromTitle}」的负责 AI 重新打开了这个事项：${reason}\n看看以前的结果是不是没做好，接着处理；办完再 mark_done（系统会再自动关闭）。`;
}
