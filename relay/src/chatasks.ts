// 要你点头的卡片放哪、引用你哪句话。
// 12-23 用户定的：聊天只用来聊想法、同步信息；一件事开了事项，后面要你确认的统一进“待你处理”，不再回聊天。
// 没开事项、正和 Awen 聊着的那一轮挂的，还是直接在聊天里点（一件只在一个地方）：
// userasks.ts 的那件还是唯一的一份，聊天里多一条指向它的消息（sup_msg.uask），网页按 key 找到那一件，画成同一张能点的卡片（relay/public/chatask.js）。
// 处理 / 撤掉 / 过期拿掉时记一条 uask_done，卡片原地变成结果，刷新后还在。码和链接不写进聊天记录：只从还挂着的那一件里读。
// 两边的卡片顶上都引用你当时在聊天里说的那句，点了跳回去（quote / sup_msg.replyTo）。
import type { PendingInfo, SessionEventBody } from '../../shared/protocol';
import type { UserAsk, UserAskOutcome } from '../../shared/userask';
import type { Decision } from './decisions';

/** 哪一轮挂的（SupRound 里用得到的几项） */
export interface AskRound {
  trigger: string;
  background?: boolean;
  turn?: { items: unknown[] };
}

/** 这张卡要不要直接放进聊天：这一轮里有你的话、说的不是已经开了的事项才放；事项的、执行 AI 交来的原件（from）进“待你处理” */
export function askInChat(r: AskRound, o: { from?: string; taskId?: string }): boolean {
  return r.trigger === 'user' && !r.background && !!r.turn?.items.length && !o.from && !o.taskId;
}

/** 你最近在聊天里说这件事的是哪条消息：你自己打的话里写了它的编号，或者你让 Awen 转话给它（账上的 said，ledger.ts）。分享的、点按钮发出的不算你的原话 */
export function chatSaid(events: readonly { kind: string; seq: number; text?: string; source?: string }[], t: { no?: number; workLog?: { ledger?: { by: string; said?: number }[] } }): number | undefined {
  const no = t.no ? new RegExp(`#${t.no}(?!\\d)`) : undefined;
  const typed = no ? events.filter(e => e.kind === 'user' && ownTyped(e.source) && no.test(e.text ?? '')).map(e => e.seq) : [];
  const relayed = (t.workLog?.ledger ?? []).flatMap(l => l.by === 'chat' && l.said ? [l.said] : []);
  const all = [...typed, ...relayed];
  return all.length ? Math.max(...all) : undefined;
}
/** 你自己打的字（不是点按钮、分享进来的） */
export const ownTyped = (source?: string) => !source || source === 'user';
/** 你打的字，或你点的 Awen 按钮 */
export const ownPicked = (source?: string) => ownTyped(source) || source === 'supervisor-button';

/** 12-23 以前放进聊天的事项“等你”有了结果：怎么处理的看决策日志（没记上的就是没等你处理就清掉了） */
export function pendingDone(p: PendingInfo, r: Pick<Decision, 'result' | 'choice'> | undefined): Extract<SessionEventBody, { kind: 'uask_done' }> {
  const outcome: UserAskOutcome = r?.result === 'picked' ? 'choice' : r?.result === 'replied' ? 'replied' : r?.result === 'dismissed' ? 'dismiss' : r?.result === 'expired' ? 'expired' : 'withdrawn';
  const title = p.text.split('\n')[0].slice(0, 120), text = p.text.split('\n').slice(1).join('\n').trim();
  return { kind: 'uask_done', key: p.chatKey!, outcome, title, ...(text ? { text } : {}), ...(outcome === 'choice' && r?.choice ? { choice: r.choice.slice(0, 200) } : {}) };
}

/** 聊天里那条消息：旧网页不认 uask，照普通消息显示标题和说明 */
export function askCard(a: UserAsk, key: string): Extract<SessionEventBody, { kind: 'sup_msg' }> {
  return { kind: 'sup_msg', title: a.title, text: a.text ? `${a.title}\n\n${a.text}` : a.title, uask: { key, kind: a.kind }, ...(a.quote ? { replyTo: a.quote } : {}) };
}

/** 聊天里的卡片有了结果 */
export function askDone(a: UserAsk, outcome: UserAskOutcome, choice?: string): Extract<SessionEventBody, { kind: 'uask_done' }> {
  return { kind: 'uask_done', key: a.chatKey!, outcome, title: a.title, ...(a.text ? { text: a.text } : {}), ...(choice ? { choice: choice.slice(0, 200) } : {}) };
}

/** 同一件又挂了一次：还没发过，或者发过之后你又说了话（那张已经在上面了），就在当前位置再放一张；否则原地更新 */
export function needsNewCard(events: readonly { kind: string; uask?: { key: string } }[], key: string): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].kind === 'user') return true;
    if (events[i].uask?.key === key) return false;
  }
  return true;
}
