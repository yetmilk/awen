// 消息引用回复（格式见 shared/quote.ts）：网页只传被引用消息的编号，relay 从这个会话的历史事件里查出原文补全。
// 原消息早就滑出了“最近的聊天”窗口也查得到（按编号直接取那一条）。纯函数 + 一个取事件的回调，方便测试。
import type { SessionEvent } from '../../shared/protocol';
import { ATT_MARK } from '../../shared/attachments';
import { QUOTE_TEXT_MAX, splitQuoted, type QuoteRef, type QuoteRole } from '../../shared/quote';
import { supBody } from './supervisor';

const clipText = (s: string) => (s.length > QUOTE_TEXT_MAX ? s.slice(0, QUOTE_TEXT_MAX) + '…' : s);

/** 用户消息的正文：去掉附件清单、去掉它自己引用的那段（不套娃） */
function userBody(text: string): string {
  const i = text.indexOf(ATT_MARK);
  const words = i < 0 ? text : text.slice(0, i);
  return splitQuoted(words).body.trim() || (i >= 0 ? '（附件）' : '');
}

/** 一条事件能不能被引用、引用时是谁说的、原文是什么；不能引用的（工具调用、状态……）返回 undefined */
export function quoteOf(ev: SessionEvent): QuoteRef | undefined {
  let role: QuoteRole;
  let text = '';
  switch (ev.kind) {
    case 'user':
      role = ev.source && !['user', 'share', 'ask-answer', 'supervisor-button'].includes(ev.source) ? (ev.source === 'lead' || ev.source === 'secretary' || ev.source === 'supervisor' ? 'awen' : 'system') : 'user';
      text = userBody(ev.text);
      break;
    case 'sup_msg':
      if (ev.quick?.state === 'running') return undefined; // 快速查询状态行，不是聊天消息
      role = 'awen';
      text = supBody(ev);
      break;
    case 'lead_msg':
      role = ev.relayed || ev.system ? 'system' : 'awen';
      text = ev.text;
      break;
    case 'text':
      role = 'worker';
      text = ev.text;
      break;
    case 'result':
      role = 'worker';
      text = ev.summary;
      break;
    case 'report':
      role = 'worker';
      text = ev.text;
      break;
    case 'deliver':
      role = 'worker';
      text = `交了 ${ev.items.length} 件成品${ev.items.map((x) => x.title || x.caption || '').filter(Boolean).length ? '：' + ev.items.map((x) => x.title || x.caption || '').filter(Boolean).join('、') : ''}`;
      break;
    case 'notice':
      role = ev.echo ? 'awen' : 'system';
      text = ev.echo?.text ?? ev.text;
      break;
    default:
      return undefined;
  }
  text = String(text ?? '').trim();
  if (!text) return undefined;
  return { seq: ev.seq, role, text: clipText(text), ts: ev.ts, ...(ev.kind === 'user' && ev.source === 'supervisor-button' ? { picked: true as const } : {}) };
}

/** 按编号取被引用的那条：get 取会话里编号为 seq 的事件（没有返回 undefined）。编号无效 / 那条不能引用就不带引用 */
export function resolveQuote(raw: unknown, get: (seq: number) => SessionEvent | undefined): QuoteRef | undefined {
  const seq = Number((raw as { seq?: unknown } | null | undefined)?.seq);
  if (!Number.isInteger(seq) || seq <= 0) return undefined;
  const ev = get(seq);
  return ev && ev.seq === seq ? quoteOf(ev) : undefined;
}

/** 从会话存储里按编号取（store.page 取到 seq 为止的最后一条） */
export function quoteFromStore(store: { page(sessionId: string, limit: number, beforeSeq?: number): { events: SessionEvent[] } }, sessionId: string | undefined, raw: unknown): QuoteRef | undefined {
  if (!sessionId || !raw) return undefined;
  return resolveQuote(raw, (seq) => store.page(sessionId, 1, seq + 1).events.at(-1));
}
