// 收件箱条目和它转出去的查询 / 事项连起来（12-23）：
// 起因：00:04 分享进来的压缩包，Awen 用只读查询去读，查不完自动转成事项 #497；结果回到聊天时只挂着事项，收件箱那条停在原地，要她事后补去向。
// 现在：
// - 查询记 quick.inbox、事项记 fromInbox（来自哪几条）。quick_query / create_task 的 inbox 参数写明；没写、而这一轮只看着一条时系统自动算上它（originOf）。
// - 开查、转成事项、有了结果，系统都记到那几条的去向上（inbox.ts linked）。
// - 结果回到聊天的那条消息自动带上收件箱卡片（autoCite）；post_message 的 inbox 参数也能自己带。
// - 什么时候算办完（用户 12-23）：专门为它开的事项（含查询自动转成的），事项做完、关了，它自动跟着结；
//   转给早就有的事项，转过去就算办完，不跟着那件事挂着（ownTask 分这两种）。
// - 来源怎么认（12-23 补）：她写明的 → 转话 / 查询里写着那条的 id 或附件路径的（mentioned，只写了 id 的要是这一轮带着的才算，顺嘴提到的不算）→ 这一轮只看着一条的；点的是那条挂的卡、聊的是那条记的待办，也算那条。
//   认不出的不猜，把候选告诉她（originHint）。
// - 事项重新打开，那几条跟着回到在办；转到的事项现在怎样每次现算（InboxItemView.task），不靠回写。
// 只放规则，接线在 inboxhub.ts / server.ts。
import type { QuickInfo, TaskInfo } from '../../shared/protocol';
import type { InboxOutcomeKind, InboxStep } from '../../shared/inbox';
import { briefOf } from './taskresult';

/** 一条消息 / 一个查询最多带几条 */
export const LINK_MAX = 8;

export const cleanIds = (raw: unknown): string[] =>
  [...new Set((Array.isArray(raw) ? raw : raw == null ? [] : [raw]).map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, LINK_MAX);

export interface OriginRound {
  /** 这一轮用户亲手发了几条 */
  userMsgs: number;
  /** 系统交给她看的收件箱条目 */
  inbox: string[];
  /** 用户从收件箱点「和 Awen 聊」带着的，或点的卡、聊的待办属于的那几条 */
  talk: string[];
  /** 这一轮交回的每份结果各来自哪几条（不是收件箱来的是空数组） */
  backs: string[][];
  /** 这一轮还有别的叫醒（待办、交办） */
  others: boolean;
}
/** 没写来源时：这一轮只看着一条、没有别的事，就是它；分不清就不猜 */
export function originOf(r: OriginRound): string[] {
  if (r.userMsgs) return r.userMsgs === 1 && !r.inbox.length ? [...r.talk] : [];
  if (r.others || r.backs.some((b) => !b.length)) return [];
  const pool = new Set([...r.inbox, ...r.backs.flat()]);
  return pool.size === 1 ? [...pool] : [];
}

/** 工具参数里写着哪几条：条目 id（ids），那条附件在电脑上的路径（files；文件名会重，只认完整路径） */
export function mentioned(items: readonly { id: string; files: readonly { line?: string }[] }[], args: unknown): { ids: string[]; files: string[] } {
  const texts: string[] = [];
  const walk = (v: unknown, deep: number) => {
    if (typeof v === 'string') texts.push(v);
    else if (v && typeof v === 'object' && deep < 4) for (const x of Object.values(v)) walk(x, deep + 1);
  };
  walk(args, 0);
  const all = texts.join('\n');
  if (!all) return { ids: [], files: [] };
  const words = new Set(all.match(/(?<![0-9a-zA-Z_])ib[0-9a-z]{4,}(?![0-9a-zA-Z_])/g) ?? []);
  const paths = (line = '') => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((p) => p.length > 8 && /[\\/]/.test(p));
  const pick = (on: (x: (typeof items)[number]) => boolean) => items.filter(on).map((x) => x.id).slice(0, LINK_MAX);
  return { ids: pick((x) => words.has(x.id)), files: pick((x) => x.files.some((f) => paths(f.line).some((p) => all.includes(p)))) };
}
/** 没写明来源时认哪几条：写着的里面有这一轮带着的，就是它；只看着一条就是那一条（顺带提到别的不算）；都没有才认写着附件路径的（把原件交出去了） */
export function pickOrigin(said: { ids: string[]; files: string[] }, inRound: string[], sole: string[]): string[] {
  const near = [...new Set([...said.files, ...said.ids])].filter((id) => inRound.includes(id));
  return near.length ? near : sole.length ? sole : said.files;
}
/** 开了事项 / 转了话却没认出来源：把这一轮看过的告诉她，由她写 */
export const originHint = (ids: readonly string[], taskId: string): string =>
  (ids.length ? `；这一轮看过收件箱 ${[...new Set(ids)].slice(0, LINK_MAX).join('、')}，没算成来源。是从哪条转出来的，用 mark_inbox 写 task、ref 写 ${taskId}` : '');

/**
 * 这条消息自动带哪几条：她在说这一轮交回的哪几份结果，就带那几份的来源。
 * tracked：多份回传，系统按 results / tasks 核对，只认写明的；
 * mixed：这一轮还有用户的新消息，标了 handled 的是在回用户那句话，不带（写明了结果的照带）。每条一轮只自动带一次。
 */
export function autoCite(backs: { id: string; inbox: string[] }[], o: { refs: string[]; tracked: boolean; mixed: boolean; handled: boolean; cited: string[] }): string[] {
  const out = new Set<string>();
  for (const b of backs) {
    if (!o.refs.includes(b.id) && (o.tracked || (o.mixed && o.handled))) continue;
    for (const id of b.inbox) if (!o.cited.includes(id)) out.add(id);
  }
  return [...out].slice(0, LINK_MAX);
}

export interface LinkOutcome {
  kind: Extract<InboxOutcomeKind, 'query' | 'task' | 'done' | 'hold'>;
  ref: string;
  text: string;
  /** 是结果：接的是哪几个（查询、它转成的事项）的下文 */
  after?: string[];
}

/** 查询有了结果 */
export function queryResult(id: string, info: QuickInfo): LinkOutcome {
  const answer = briefOf(info.answer ?? '');
  if (info.state === 'done') return { kind: 'done', ref: id, text: answer || '查到了', after: [id] };
  const why = briefOf(info.reason ?? '') || (info.state === 'timeout' ? '到时间没查完' : '出错了');
  return { kind: 'hold', ref: id, text: `没查成：${why}`, after: [id] };
}

/** 事项有了结果。round：只做完一轮，事项还开着，去向仍算在办 */
export function taskResultOutcome(t: { id: string; fromQuick?: string }, r: { summary: string; failed?: boolean; round?: boolean }): LinkOutcome {
  const text = briefOf(r.summary) || (r.failed ? '没办成' : '做完了');
  return { kind: r.failed ? 'hold' : r.round ? 'task' : 'done', ref: t.id, text: r.failed ? `没办成：${text}` : text, after: [t.id, ...(t.fromQuick ? [t.fromQuick] : [])] };
}

/** 事项关了（谁关的都算）：专门为收件箱开的，那几条跟着结 */
export function closedOutcome(t: Pick<TaskInfo, 'id' | 'fromQuick' | 'outcome' | 'statusText' | 'closedResult'>): LinkOutcome {
  if (!t.outcome) return { kind: 'done', ref: t.id, text: briefOf(t.closedResult ?? '') || '事项关了，这条跟着结了', after: [t.id, ...(t.fromQuick ? [t.fromQuick] : [])] };
  return taskResultOutcome(t, { summary: t.outcome.answer || t.closedResult || t.statusText || '', failed: t.outcome.failed });
}

/** 事项重新打开了：那几条跟着回到在办 */
export const reopenedOutcome = (t: { id: string; fromQuick?: string }): LinkOutcome => ({ kind: 'task', ref: t.id, text: '事项重新打开了，接着办', after: [t.id, ...(t.fromQuick ? [t.fromQuick] : [])] });

/**
 * 这个事项是不是专门为这条开的：记着来源，或处理过程里有“开了事项”那一步、有转成它的那次查询。
 * 有处理过程记录之前的老条目：事项比它晚建的算。
 */
export function ownTask(t: Pick<TaskInfo, 'id' | 'fromInbox' | 'fromQuick' | 'createdAt'>, x: { id: string; at: number; trace?: InboxStep[]; traceAt?: number }): boolean {
  if (t.fromInbox?.includes(x.id)) return true;
  if (x.trace?.some((s) => !s.fail && s.ref && ((s.ref.kind === 'task' && s.ref.id === t.id && s.t.startsWith('开了事项')) || (s.ref.kind === 'quick' && s.ref.id === t.fromQuick)))) return true;
  return !x.traceAt && t.createdAt >= x.at;
}

/** 交给 Awen 的结果里标明来自哪几条 */
export const sourceLine = (ids: string[] | undefined): string[] =>
  ids?.length ? [`来自收件箱：${ids.join('、')}（这个结果系统已记到去向上；你发的结果消息会自动带上它的卡片）`] : [];
