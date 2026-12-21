// 防回复撞车：你正要回 A、刚发出“可以”，B 早一秒插了进来，Awen 容易以为你在回 B。
// 网页在你开始打字时记下当时画面里最新那条的编号 baseSeq（public/typebase.js），随 sup_send 带上，relay 存进你这条消息；
// 拼给 Awen 的“用户的新消息”里，(baseSeq, 这条) 之间插进来的消息（Awen 说的、事项结果、快查结果）标出来：多半还没看到。
// 追问猜测（followup.ts 的 followTarget）也只认 baseSeq 之前的事项结果。旧网页不带 baseSeq，一切照旧。
import type { SessionEvent } from '../../shared/protocol';

/** 校验网页带来的 baseSeq：正整数，且不晚于聊天里最新一条（lastSeq），否则当没带 */
export function cleanBaseSeq(v: unknown, lastSeq: number): number | undefined {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return undefined;
  if (v > lastSeq) return undefined;
  return v;
}

/** 这条消息开始打字之后、发出之前插进来的、用户画面上看得到的别人的消息（不算你自己的话、点的按钮） */
export function insertedWhileTyping(chat: SessionEvent[], msg: Pick<SessionEvent, 'seq'> & { baseSeq?: number }): SessionEvent[] {
  const base = msg.baseSeq;
  if (!base || base >= msg.seq) return [];
  return chat.filter((e) => e.seq > base && e.seq < msg.seq && (e.kind === 'quick_back' || e.kind === 'sup_msg'));
}

const one = (t: string, n: number) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};

function label(e: SessionEvent, wrap: (s: string) => string): string {
  if (e.kind === 'sup_msg' && e.result) return `#${e.seq} 系统发的事项 [task:${e.result}] 结果`;
  if (e.kind === 'sup_msg' && e.quick && !e.text?.trim()) return `#${e.seq} 快速查询`;
  if (e.kind === 'quick_back') return `#${e.seq} 快速查询的结果`;
  if (e.kind === 'sup_msg') {
    const t = one(e.text || e.title || e.detail || '', 40);
    return t ? `#${e.seq}「${wrap(t)}」` : `#${e.seq}`;
  }
  return `#${e.seq}`;
}

/**
 * “用户的新消息”里这条后面附的提示；没带 baseSeq、期间没插进别的、或者用户已经手动引用回复了某条（replyTo 说得很清楚）时为空。
 */
export function typedBeforeHint(chat: SessionEvent[] | undefined, msg: Pick<SessionEvent, 'seq'> & { baseSeq?: number; replyTo?: unknown }, wrap: (s: string) => string = (s) => s): string {
  if (!chat || !msg.baseSeq || msg.replyTo) return '';
  const ins = insertedWhileTyping(chat, msg);
  if (!ins.length) return '';
  const shown = ins.slice(-5).map((e) => label(e, wrap));
  const more = ins.length > shown.length ? `等 ${ins.length} 条` : '';
  return `（用户开始打这条时画面里最新的是 #${msg.baseSeq}；打字期间又插进了 ${shown.join('、')}${more}，发的时候多半还没看到：这条多半是接着 #${msg.baseSeq} 及之前的话说的，别当成在回插进来的那几条）`;
}
