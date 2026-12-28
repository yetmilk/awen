// 事项是谁起的头（12-23 #547）。
// 起因：Awen 在聊天里顺手开了个只读查询，查不完自动转成事项 #547；执行 AI 问“要不要修”时系统叫过 Awen，
// 但给她的材料写着“用户的问题：……”、引用的是用户当时说的另一件事，她就当成用户的事转给了用户，用户完全没印象。
//
// 这里只管记录和流转，不替 Awen 判断：
//  - 记下谁起的：用户的话那一轮由 Awen 在工具里写 by（user / self）；这一轮没有用户的话的，除了接着用户的事往下办，一律算 Awen 自己起的。
//  - Awen 自己起的：执行 AI 停下来问的先记 pending.held（不进“待你处理”、不推送、看板算等 Awen），她决定 ask 才放给用户；
//    叫不醒、先不动的由欠账补叫（ball.ts），一直没人定过 BALL.fallbackMs 才交给用户，不悄悄丢。
//  - 给她看的材料、给用户看的卡片都写明谁起的、因为什么。网页那一行在 relay/public/starter.js。
import type { MessageSource, PendingInfo, TaskInfo } from '../../shared/protocol';
import type { QuoteRef } from '../../shared/quote';
import type { TaskStarter } from '../../shared/starter';

const one = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export const startedByAwen = (t: Pick<TaskInfo, 'starter'> | undefined): boolean => t?.starter?.by === 'awen';

/** 会话里这条消息是不是用户本人直接参与的发言（不含 Awen 自主起单/推进、系统自动消息、外部发起人） */
export function isUserTalkEvent(e: { kind: string; source?: MessageSource; coordination?: unknown }): boolean {
  if (e.kind !== 'user' || e.coordination) return false;
  return !e.source || e.source === 'user' || e.source === 'ask-answer' || e.source === 'secretary' || e.source === 'supervisor-button' || e.source === 'share';
}

/** 事项里是否已有用户本人直接参与过对话（事项页发言、卡片回复、聊天转话、分享或重开） */
export function userParticipatedInTask(
  t: Pick<TaskInfo, 'reopened' | 'workLog'> | undefined,
  hasUserEvent = false,
): boolean {
  if (!t) return false;
  return hasUserEvent || !!t.reopened || !!t.workLog?.pageTalk?.length;
}

/**
 * 这次查询 / 事项是不是由后台唤醒或 Awen 自主发起的（非用户在聊天 / 收件箱 / 事项页主动交代的）：
 * - by === 'awen'：Awen 自己起的（用户没交代过）；
 * - via === 'back'：后台定时唤醒轮起的（无用户新消息、非收件箱）。
 * 用于判断 Awen 正常消化后故意静默（不发聊天、或仅做关项 / 转话）是否算合法静默而不强行兜底。
 */
export const silentStarter = (s: TaskStarter | undefined): boolean => s?.by === 'awen' || s?.via === 'back';

/** 交回 Awen 的事项结果是否允许她正常消化后静默（用户已在事项页说过话或重开过的不算静默巡检） */
export function silentTaskBack(t: Pick<TaskInfo, 'starter' | 'fromQuick' | 'backToAwen' | 'reopened' | 'workLog'> | undefined): boolean {
  if (!t || t.reopened || t.workLog?.pageTalk?.length) return false;
  return !!(t.fromQuick || t.backToAwen) && silentStarter(t.starter);
}

/** 执行 AI 停下来等人定的，先归 Awen 吗：她自己起的、用户还没直接参与对话、有终点（她在看管）、不在和用户讨论方案 */
export function holdForAwen(
  t: Pick<TaskInfo, 'starter' | 'handoff' | 'workLog' | 'reopened' | 'discussing'> | undefined,
  p: Pick<PendingInfo, 'sys'> | undefined,
  hasUserEvent = false,
): boolean {
  return !!p && !p.sys && startedByAwen(t) && !userParticipatedInTask(t, hasUserEvent) && !!t!.handoff && t!.workLog?.delivery?.phase !== 'plan' && !t!.discussing;
}

/** 这一轮能看出来的来路（server.ts 收集） */
export interface RoundSource {
  /** 这一轮有用户的话 */
  userTurn: boolean;
  /** 用户说这件事的那句（有 userTurn 时） */
  quote?: QuoteRef;
  /** 这一轮在消化的查询 / 事项各是谁起的（没记过的给 undefined） */
  prev?: (TaskStarter | undefined)[];
  /** 这一轮在看的事项 */
  task?: TaskStarter['task'];
  /** 用户自己存进收件箱的、他点过头的，用户待办到点的：是用户的东西，她写了 by: user 就认 */
  mine?: 'inbox' | 'back';
}

/** 她在工具里写的 by / why + 这一轮的来路 → 谁起的 */
export function starterOf(a: { by?: unknown; why?: unknown }, r: RoundSource, about?: TaskStarter['task']): TaskStarter {
  const self = a.by === 'self', why = one(a.why, 120), task = about ?? r.task;
  const extra = { ...(why ? { why } : {}), ...(task ? { task } : {}) };
  if (r.userTurn) return { by: self ? 'awen' : 'user', via: 'chat', ...extra, ...(r.quote ? { quote: r.quote } : {}) };
  // 没有用户的话：接着手上那几件往下办。有用户起的、或没记过来由的旧事项（照旧算用户的）就算用户的；全是她自己起的才算她的
  const prev = r.prev ?? [], user = prev.find(x => x?.by === 'user'), mine = prev.find(x => x?.by === 'awen');
  if (a.by === 'user' && r.mine) return { by: 'user', via: r.mine, ...extra, ...(user?.quote ? { quote: user.quote } : {}) }; // 同一轮里还有用户自己的东西：信她写的
  if (!self && prev.length) {
    if (user) return { ...user, ...extra };
    if (prev.some(x => !x)) return { by: 'user', via: 'back', ...extra };
    return { ...mine!, ...extra };
  }
  if (!self && r.mine === 'inbox') return { by: 'user', via: 'inbox', ...extra };
  return { by: 'awen', via: 'back', ...extra, ...((user ?? mine)?.quote ? { quote: (user ?? mine)!.quote } : {}) };
}

const taskName = (t: NonNullable<TaskStarter['task']>) => `${t.no ? `#${t.no} ` : ''}「${one(t.title, 40)}」`;

/** 给 Awen 看的一句：只写事实，和系统会怎么做 */
export function starterFact(s: TaskStarter | undefined, userJoined = false): string | undefined {
  if (!s) return;
  const from = [s.why ? `起因：${s.why}` : '', s.quote ? `${s.by === 'awen' ? '当时用户在说' : '用户的原话'}：「${one(s.quote.text, 160)}」` : '', s.task ? `和 ${taskName(s.task)} 有关` : ''].filter(Boolean).join('；');
  if (s.by === 'user') return '用户交代的' + (from ? `。${from}` : '');
  if (userJoined) return `你自己起的${s.quick ? '（先开的只读查询，查不完自动转成事项）' : ''}，用户本人已直接参与对话${from ? `。${from}` : ''}`;
  return `你自己起的${s.quick ? '（先开的只读查询，查不完自动转成事项）' : ''}，用户没交代过，也没看过过程${from ? `。${from}` : ''}`;
}
/** 她判断事项时另外写上：停下来问的归谁 */
export const HELD_NOTE = '。执行 AI 停下来问的先归你：ask 才放进用户的“待你处理”（卡片上写明是你起的、起因）；none 还在你手里，过一阵再叫你';

/** 给用户看的一句（推送、照模板交差时用）；用户自己交代的不写 */
export function starterForUser(s: TaskStarter | undefined): string {
  if (s?.by !== 'awen') return '';
  return `Awen 自己起的${s.why ? `：${s.why}` : ''}${s.task ? `（和 ${taskName(s.task)} 有关）` : ''}`;
}

/** 照模板发给用户的交差消息：Awen 自己起的在最后写一句来由 */
export function withStarter<T extends { text?: unknown; detail?: unknown }>(msg: T, s: TaskStarter | undefined): T {
  const line = starterForUser(s);
  if (!line) return msg;
  return { ...msg, text: `${msg.text ?? ''}\n\n来由：${line}`, detail: [msg.detail, `来由：${line}`].filter(Boolean).join('\n\n') };
}
