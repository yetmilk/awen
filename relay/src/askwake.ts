// 「待你处理」的卡片：多久没处理就叫醒 Awen；用户的规矩要求时，她能带着这张卡来聊天喊人（12-24）。
// 默认分流不变（chatroute.ts、chatprocess.ts）：事项中途的话只进事项页，卡片只进「待你处理」。例外只有两种，由系统核对：
//  - 她照抄出用户规矩里的一条（rule），原文在规矩里真有，而且不是产品自带的默认条目；
//  - 用户在这一轮里亲口要的（user）。
// 没定过这类规矩的账号两种都够不上，所以和以前一样。
//
// “多久没处理”记在卡片自己身上（UserAsk.wake / PendingInfo.wake，跟着卡片存盘）：处理了、撤了、换了问题，它就跟着没了；
// 到点由系统核对卡片还在不在，还在才叫醒她一次，不轮询模型。叫过就拿掉，要再等由她再挂。
// 系统直接挂的（有时效的授权、等验收）没经过她，她挂的时候也可能漏写：规矩里有像在说提醒的，叫她看一次；没有就不叫。
//
// 这里只放规则（接线在 server.ts）。
import type { AskWake, UserAsk } from '../../shared/userask';
import type { PendingInfo, SessionEvent } from '../../shared/protocol';
import * as old from './awendefaults';
import { choices, defaults } from './rulelayers';
import { overlap } from './ruledoc';
import { ruleItems, ruleKey, type RuleItem } from './ruleedit';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const ASKWAKE = {
  /** wake_after_min 的一分钟（测试里调短） */
  minuteMs: num('ASKWAKE_MINUTE_MS', 60_000) || 60_000,
  maxMin: 7 * 24 * 60,
  /** 防刷屏：同一张卡最多挂几次、最多在聊天里喊几次；一个账号一小时最多喊几次 */
  maxArms: 10,
  callsPerCard: 5,
  callsPerHour: 10,
  /** 系统直接挂的卡片，多久以内的才叫她看（更早的是老卡片，不翻出来） */
  lookWithinMs: 10 * 60_000,
  /** 执行 AI 停下来问的：先留给她这一轮的判断，过这么久还没经她手才算系统直接挂的 */
  settleMs: num('ASKWAKE_SETTLE_MS', 15_000),
  /** 叫醒的那一轮几次都没跑成：过多久再叫 */
  retryMs: num('ASKWAKE_RETRY_MS', 10 * 60_000),
};

/** 一张正等用户处理的卡片：挂的（UserAsk），或执行 AI 停下来问的（会话的 pending） */
export interface AskCard {
  /** 这一张的标识：换了问题、重新挂的都不一样 */
  key: string;
  /** 给她看的 id（和 list_asks 一样） */
  id: string;
  sessionId: string;
  taskId?: string;
  title: string;
  since: number;
  expiresAt?: number;
  rec: UserAsk | PendingInfo;
}

export const pendingKey = (sessionId: string, p: Pick<PendingInfo, 'since'>) => `s:${sessionId}:${p.since}`;

const own = new Set([...Object.values(defaults), ...Object.values(choices),
  ...Object.values(old).flatMap((v) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []))].map(ruleKey));

/** 用户自己的规矩（产品自带、一字没改的默认条目不算）：通用的和 names 这个项目的 */
const TELL = /提醒|喊|叫|催|通知|找我|敲我|告诉|跟我说|说一声|打扰|聊天|remind|nudge|ping|alert|notify|call|tell me|chat/i;
/** 用户的话里有没有要人提醒他的意思 */
export const wantsRemind = (text: string | undefined) => TELL.test(text ?? '');

const userRules = (doc: string, names: readonly string[]): RuleItem[] => {
  const ok = new Set(names.map((n) => n.toLowerCase()));
  return ruleItems(doc).filter((x) => (x.kind === 'global' || (x.kind === 'project' && ok.has((x.project ?? '').toLowerCase()))) && !own.has(ruleKey(x.text)));
};

/** 她照抄的那条在不在用户的规矩里，返回原文。抄漏几个字的也认，对不上的不认 */
export function citedRule(doc: string, said: unknown, names: readonly string[]): string | undefined {
  const q = String(said ?? '').replace(/^\s*[-*]\s+/, '').trim(), key = ruleKey(q);
  if (key.length < 4) return undefined;
  const items = userRules(doc, names).filter((x) => TELL.test(x.text)); // 和提醒他无关的规矩不能拿来当依据
  return (items.find((x) => ruleKey(x.text) === key)
    ?? (key.length >= 10 ? items.find((x) => ruleKey(x.text).includes(key) || overlap(q, x.text) >= 0.85) : undefined))?.text;
}

const LATE = /没(?:有)?(?:看|处理|点|回|理|动|弄|及时|来得及)|未(?:看|处理|读|及时|点|回)|及时|超过|分钟|小时|还没|一直|马上|立刻|聊天|minute|hour|overdue|unanswered|ignored|still|chat/i;
/** 规矩里有没有像在说“卡片怎么提醒我”的（宁多勿少，说的是不是这张由她读）：只用来决定系统直接挂的卡片要不要叫她看一眼 */
export const remindHint = (doc: string, names: readonly string[]) => userRules(doc, names).some((x) => TELL.test(x.text) && LATE.test(x.text));

/** 挂上 / 改掉“多久没处理就叫醒”；到上限了返回原因 */
export function arm(rec: { wake?: AskWake }, min: number, now: number, user = false): string | undefined {
  const w = rec.wake ?? {};
  // 还没响就改时间的不算新的一次
  const n = (w.n ?? 0) + (w.at ? 0 : 1);
  if (n > ASKWAKE.maxArms) return `这张卡片已经挂过 ${ASKWAKE.maxArms} 次，不再叫醒`;
  rec.wake = { ...w, at: now + min * ASKWAKE.minuteMs, n, seen: true, ...(user ? { user: true as const } : {}) };
  return undefined;
}

export const cleanMin = (v: unknown): number | undefined => {
  const n = Math.round(Number(v));
  return v != null && v !== '' && Number.isFinite(n) && n >= 1 ? Math.min(n, ASKWAKE.maxMin) : undefined;
};

/** 还能不能在聊天里喊：不能的返回原因。次数从聊天记录里数，重启也不会重新算 */
export function callBlocked(chat: readonly SessionEvent[], key: string | undefined, now: number): string | undefined {
  const called = chat.filter((e): e is Extract<SessionEvent, { kind: 'sup_msg' }> => e.kind === 'sup_msg' && !!(e.byRule || e.askCard));
  if (key && called.filter((e) => e.askCard === key).length >= ASKWAKE.callsPerCard) return `这张卡片在聊天里喊过 ${ASKWAKE.callsPerCard} 次了，不再喊`;
  if (called.filter((e) => now - e.ts < 3600_000).length >= ASKWAKE.callsPerHour) return `一小时内在聊天里喊过 ${ASKWAKE.callsPerHour} 次了，先不喊`;
  return undefined;
}

/** 到点走一步：due 该叫醒的（拿掉时间，只叫一次）；look 还没定要不要提醒的、要她看一眼的 */
export function askWakeStep(cards: readonly AskCard[], now: number, o: { quiet: (c: AskCard) => boolean; look: (c: AskCard) => boolean }): { card: AskCard; why: 'late' | 'look' }[] {
  const out: { card: AskCard; why: 'late' | 'look' }[] = [];
  for (const card of cards) {
    const w = card.rec.wake;
    if (o.quiet(card)) continue;
    if (w?.at) {
      if (now < w.at) continue;
      const { at: _, ...rest } = w;
      card.rec.wake = rest;
      out.push({ card, why: 'late' });
    } else if (!w?.seen && now - card.since < ASKWAKE.lookWithinMs && now - card.since >= ('state' in card.rec ? 0 : ASKWAKE.settleMs) && o.look(card)) {
      card.rec.wake = { ...w, seen: true };
      out.push({ card, why: 'look' });
    }
  }
  return out;
}

const N: Record<string, number> = { 半: 0.5, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 十: 10 };
/** 规矩里写的最短一段时间（分钟）；没写的是 undefined */
export function ruleMinutes(rule: string): number | undefined {
  const all = [...rule.matchAll(/(\d+(?:\.\d+)?|[半一两二三四五十])\s*个?\s*(?:多\s*)?(分钟|小时|钟头|min(?:ute)?s?\b|hours?\b)(半)?/gi)]
    .map((m) => ((N[m[1]] ?? Number(m[1])) + (m[3] ? 0.5 : 0)) * (/^(?:分|min)/i.test(m[2]) ? 1 : 60));
  return all.length ? Math.min(...all) : undefined;
}
/** 系统刚直接挂的卡片，规矩写的时间还没到：先问她一次是不是现在就该说，返回要告诉她的 */
export function tooSoon(rule: string, since: number, now: number): string | undefined {
  const need = ruleMinutes(rule), gone = (now - since) / ASKWAKE.minuteMs;
  return need && gone < need - 0.5
    ? `没发：规矩写的是 ${need} 分钟，这张才挂了 ${Math.floor(gone)} 分钟。要等到时间的，用 update_ask 写 id、rule 和 wake_after_min: ${Math.max(1, Math.ceil(need - gone))}，这一轮不说；规矩要求一挂出来就说的，再调一次`
    : undefined;
}

/** 叫醒她那一轮输入里的一行 */
export function askWakeNote(c: AskCard, why: 'late' | 'look', now: number, fmt: (ts: number) => string, calls: number): string {
  const mins = Math.max(1, Math.round((now - c.since) / 60_000));
  return [why === 'late' ? `这张卡片挂了 ${mins} 分钟，用户还没处理` : '刚挂出这张卡片，用户还没来得及处理，还没定要不要、过多久提醒他',
    `：「${c.title.split('\n')[0].slice(0, 120)}」（id：${c.id}，${fmt(c.since)} 挂的${c.expiresAt ? `，${fmt(c.expiresAt)} 过期` : ''}${calls ? `，在聊天里喊过 ${calls} 次` : ''}）`].join('');
}

/** 那一节后面的说明 */
export const ASK_WAKE_HELP = '卡片：照用户的规矩看要不要提醒他。在聊天里说用 post_message，ask 写卡片 id，rule 照抄规矩里要求这么提醒的那条；过一阵再叫你用 update_ask 的 wake_after_min。规矩写了过多久没处理才提醒、现在还没到的，这一轮不说，挂上还差的分钟数。规矩里没要求的什么都不用做。';
