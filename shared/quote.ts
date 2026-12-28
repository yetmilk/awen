// 消息引用回复（Awen 聊天页、事项页共用）。
// - Awen 聊天：用户消息事件上带结构化的 replyTo（relay 收到 sup_send 时按 seq 从历史里查出原文补全）。
// - 事项页 / 会话页：引用拼进发给执行 AI 的正文最前面（排队、插话、合并都不丢），网页按固定格式拆出来画成引用块。
//   格式（执行 AI 看得懂，网页拆得出）：
//     > 〔用户在回复这条（#123，执行 AI 12-20 14:30 说的）〕
//     > 原文第一行
//     > 原文第二行
//     （空行）
//     用户这次说的话

/** 被引用的那条消息（存在用户消息事件上；text 是原文，最多 QUOTE_TEXT_MAX 字） */
export interface QuoteRef {
  /** 原消息在同一个会话里的编号 */
  seq: number;
  /** 谁说的：用户 / Awen / 执行 AI / 系统 */
  role: QuoteRole;
  text: string;
  /** 原消息的时间 */
  ts?: number;
  /** 引的是这个事项页里的话（不是 Awen 聊天里的）：点了去事项页找那条 */
  taskId?: string;
  /** 不是他打的字，是点按钮发出的 */
  picked?: true;
}

export type QuoteRole = 'user' | 'awen' | 'worker' | 'system';

/** 发给执行 AI 的正文里怎么称呼（执行 AI 看的） */
const WORKER_SEES: Record<QuoteRole, string> = { user: '用户', awen: 'Awen', worker: '你', system: '系统' };
/** Awen 看的 */
const AWEN_SEES: Record<QuoteRole, string> = { user: '用户', awen: '你（Awen）', worker: '执行 AI', system: '系统' };

/** 引用里最多带多少字原文 */
export const QUOTE_TEXT_MAX = 1500;

const HEAD = /^> 〔用户在回复这条（#(\d+)，(.+?)）〕$/;

const clipQuote = (s: string, max: number) => (s.length > max ? s.slice(0, max) + '…' : s);

/** 时间写成“12-20 14:30”（按给的时区） */
export function quoteTime(ts: number | undefined, tz?: string): string {
  if (!ts) return '';
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(new Date(ts))
        .map((x) => [x.type, x.value]),
    );
    return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
  } catch {
    return '';
  }
}

/** 把引用拼进发给执行 AI 的正文最前面 */
export function composeQuoted(q: QuoteRef, body: string, tz?: string): string {
  const at = quoteTime(q.ts, tz);
  const who = `${WORKER_SEES[q.role] ?? '系统'}${at ? ' ' + at : ''} 说的`.replace(/[（）〕\n]/g, ' ');
  const lines = clipQuote(q.text.trim() || '（空）', QUOTE_TEXT_MAX).split('\n').map((l) => '> ' + l);
  return [`> 〔用户在回复这条（#${q.seq}，${who}）〕`, ...lines, '', body].join('\n');
}

/** 从正文里拆出引用（没有引用返回 quote undefined、body 原样） */
export function splitQuoted(text: string): { quote?: { seq: number; role: QuoteRole; text: string }; body: string } {
  if (!text.startsWith('> 〔')) return { body: text };
  const lines = text.split('\n');
  const m = HEAD.exec(lines[0]);
  if (!m) return { body: text };
  const q: string[] = [];
  let i = 1;
  for (; i < lines.length && lines[i].startsWith('> '); i++) q.push(lines[i].slice(2));
  if (i < lines.length && lines[i] === '') i++;
  const who = m[2];
  const role: QuoteRole = who.startsWith('用户') ? 'user' : who.startsWith('Awen') ? 'awen' : who.startsWith('你') ? 'worker' : 'system';
  return { quote: { seq: Number(m[1]), role, text: q.join('\n') }, body: lines.slice(i).join('\n') };
}

/** Awen 那边看的一行：（回复 #123 Awen 12-20 14:30 说的：「……」） */
export function quoteLine(q: QuoteRef, max: number, tz?: string, wrap: (s: string) => string = (s) => s): string {
  const at = quoteTime(q.ts, tz);
  const body = clipQuote(q.text.trim(), max);
  return `（这条是在回复 #${q.seq}，${AWEN_SEES[q.role] ?? '系统'}${at ? ' ' + at : ''} 说的：「${q.role === 'user' ? body : wrap(body)}」）`;
}
