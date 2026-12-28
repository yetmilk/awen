// 同一事项在“待你处理”里只留一张卡（12-20 #311：事项自己的“在等你” s:会话号 和 Awen 挂的 ua:awen-时间戳 同时出现，
// 你在事项页回复后只清了前一张）。这里只放判断，接线在 server.ts（managerExtras、resolvePending），网页同样的规则在 app.js needsItems。
import type { UserAsk } from '../../shared/userask';

/** 有时效的（授权码、登录链接、倒计时）：等执行 AI 自己撤回或你点完，回复事项时不顺手清 */
export const timedAsk = (a: Pick<UserAsk, 'code' | 'url' | 'expiresAt'>) => !!(a.code || a.url || a.expiresAt);

/** 你在事项页回复 / 点了事项自己的卡片：同一会话里 Awen 挂的、系统原样转的、没时效的卡片一起算处理了 */
export const clearedByReply = (a: UserAsk, sessionId: string) =>
  a.sessionId === sessionId && (a.by === 'awen' || a.by === 'direct') && !timedAsk(a);

/**
 * Awen 写的卡片没指向原件、事项上已经在等你（你看得到的那种）：不再另挂一张。
 * 系统状态（电脑端重启中断、等额度、网络 / API 出错，pending.sys）不是在问你，网页也不当成一张卡显示：
 * 不能因为它把 Awen 新挂的卡丢掉（12-20 #325 你那里一张卡都看不到）。
 * 事项执行 AI 没说清楚（unreported）也不是在问你：网页不列、不推送，归 Awen 判断（unclear.ts），她挂的卡要照挂（12-21）
 */
export const dupOfPending = (hasSrc: boolean, pending: { sys?: string; kind?: string } | undefined | null) =>
  !hasSrc && !!pending && !pending.sys && pending.kind !== 'unreported';

/** 没原件、没写 id 的卡片：一个事项固定一个 id（再挂是更新那一张）；不属于事项的（聊天里挂的）照旧按时间 */
export const awenAskId = (taskId: string | undefined, now: number) => taskId ? `awen-${taskId}` : `awen-${now}`;

/** 你回复事项时算不算你本人开口（Awen 推执行 AI、自动继续这些不算） */
export const userSource = (source?: string) => !source || source === 'user' || source === 'ask-answer' || source === 'user-confirmed';

/**
 * 会话的待处理为什么清（resolvePending）：消息来源，或者不是谁回了话——closed 事项关了、resume 点了“要恢复并发送吗”。
 * 只有你在事项页直接回复（不写来源 / user / user-confirmed）才把同一会话里 Awen 挂的、系统转的卡片一起清；
 * 点了某一张待你处理（ask-answer）只清那一张；关事项、点恢复不算你回了话（12-20 #301：以前这两种被当成你回了，账上写“用户在事项里回了”，还连坐撤掉别的卡）
 */
export type ResolveWhy = string | undefined;
export const clearsSiblings = (why: ResolveWhy) => why !== 'closed' && why !== 'resume' && why !== 'ask-answer' && userSource(why);

/**
 * 事项关了，这个会话还挂着的卡片怎么办：Awen 挂的、系统原样转的、没时效的（常常是要另开事项、后续跟进这类跨事项的事）留着，
 * 解绑成聊天里的卡片（点了交给 Awen）；有时效的（授权码、链接）、执行 AI 自己登记的、等验收的跟着事项一起撤，账上记清楚
 */
export const keptOnClose = (a: UserAsk) => (a.by === 'awen' || a.by === 'direct') && !timedAsk(a) && a.kind !== 'accept';

/** 解绑：不再属于会话（点了交给 Awen），事项 id 留着当来历；id 带上事项号免得和聊天里的卡片撞 */
export const detachOnClose = (a: UserAsk, taskTitle: string, gone = `原事项「${taskTitle}」已关闭`): UserAsk => ({
  ...a, id: a.id.startsWith('awen-') ? a.id : `${a.id}@${a.taskId ?? a.sessionId}`, sessionId: '',
  text: [a.text, `${gone}，点了交给 Awen 接着办`].filter(Boolean).join('\n'),
});

/**
 * 执行 AI 交给 Awen、还没办完的（judging / held），会话归档 / 没了、事项关了：照关事项的规矩——
 * 没时效、不是等验收的转成聊天里的卡片（点了交给 Awen）；有时效的（授权码、链接）、等验收的撤掉。两种都记账，不悄悄删
 */
export const awenAskKept = (a: { kind: string; code?: string; url?: string; expiresAt?: number }) => !timedAsk(a) && a.kind !== 'accept';

// ---- 跨事项同工单号查重（12-25 #517 与 #686 同时挂 #2240 撞卡） ----

/** 裸 #数字 前面跟着这些词时是事项号、PR/MR、颜色、端口、版本等，不当成工单号 */
const NON_TICKET_PREFIX = /(?:事项|任务|卡片|会话|项目|步骤|版本|提交|端口|颜色|色号|行|第|awen|task|session|card|pr|mr|commit|port|line|ver|version|step|pull|merge|color|hex)\s*(?:号|编号)?\s*[:：]?\s*$/i;

/**
 * 提取文本中的明确工单号（规范化为 `#2240`）：
 * - 显式工单前缀（`工单 #2240`、`工单2240`、`工单号：2240`、`ticket #2240`、`issue #2240`）无条件认；
 * - 独立 `#\d{3,}`（首位非 0）排除 URL、PR/MR（!123 / PR #123）、颜色值、日期/时间/版本、Awen 事项号（`事项 #686`、`#686「...」` 或在 excludeTaskNos 中）。
 */
export function extractTicketIds(text: string | undefined, opts?: { excludeTaskNos?: ReadonlySet<number> }): string[] {
  if (!text) return [];
  const cleaned = text.replace(/https?:\/\/\S+/gi, ' ').replace(/\]\([^)]*\)/g, ']()');
  const explicit = new Set<string>();
  const out: string[] = [];
  const add = (num: string) => {
    const id = '#' + num;
    if (!out.includes(id)) out.push(id);
  };

  // 1) 显式工单/ticket/issue 前缀（不因 excludeTaskNos 跳过）
  const explicitRe = /(?:工单(?:号|编号)?\s*[:：]?\s*#?|(?<![a-zA-Z])(?:ticket|issue)(?:\s*[:：]\s*#?|\s+#?|\s*#))([1-9]\d{2,})(?!\d|[a-fA-F]|[./:-]\d)/gi;
  for (const m of cleaned.matchAll(explicitRe)) {
    const num = m[1];
    explicit.add(num);
    add(num);
  }

  // 2) 独立 #数字（3 位及以上，首位非 0）
  const bareRe = /(?<![a-zA-Z0-9_!#])#([1-9]\d{2,})(?!\d|[a-fA-F]|[./:-]\d|「)/g;
  for (const m of cleaned.matchAll(bareRe)) {
    const num = m[1];
    if (explicit.has(num)) continue;
    const idx = m.index ?? 0;
    const before = cleaned.slice(Math.max(0, idx - 16), idx);
    if (NON_TICKET_PREFIX.test(before)) continue;
    if (opts?.excludeTaskNos?.has(Number(num))) continue;
    add(num);
  }
  return out;
}

/** 优先从卡片自身 title / text 提取工单号；卡片没写工单号时回退参考所属事项标题 */
export function cardTicketIds(
  title: string | undefined,
  text: string | undefined,
  taskTitle?: string,
  excludeTaskNos?: ReadonlySet<number>,
): string[] {
  const direct = extractTicketIds([title, text].filter(Boolean).join('\n'), { excludeTaskNos });
  if (direct.length) return direct;
  return taskTitle ? extractTicketIds(taskTitle, { excludeTaskNos }) : [];
}

export interface CrossTaskIncomingAsk {
  taskId?: string;
  sessionId?: string;
  taskTitle?: string;
  /** 来自执行 AI 的 ask_awen 原件（带 from）不误拦 */
  hasSrc?: boolean;
  kind?: string;
  title?: string;
  text?: string;
  code?: string;
  url?: string;
  expiresAt?: number;
  expiresInSec?: number;
  sys?: string;
  /** 仅显示在聊天里、不进「待你处理」的卡片不拦 */
  chat?: boolean;
}

export interface CrossTaskExistingCard {
  id: string;
  source: 'uask' | 'pending';
  taskId?: string;
  taskNo?: number;
  taskTitle?: string;
  taskStatus?: string;
  sessionId?: string;
  kind?: string;
  title?: string;
  text?: string;
  sys?: string;
  held?: boolean;
  expired?: boolean;
  code?: string;
  url?: string;
  expiresAt?: number;
  chatKey?: string;
  hidden?: boolean;
}

export interface CrossTaskTicketDup {
  ticket: string;
  tickets: string[];
  existing: CrossTaskExistingCard;
}

const SKIP_KINDS = new Set(['auth', 'accept', 'unreported', 'failed']);

/**
 * 跨事项同工单号查重：
 * - 仅对仍在等用户处理、非 pending.sys、非 unreported、非已过期、非 timedAsk（无 code/url/expiresAt）、非 auth/accept 类卡片查重；
 * - 新卡带 from（执行 AI 原件）、聊天内直出卡、有时效/授权/验收卡不误拦；
 * - 新卡涉及的全部工单号都被另一未关闭事项已有卡片覆盖时才判定撞卡，避免把含额外工单的汇总决策悄悄吞掉；
 * - 不放宽审批边界：只返回已有卡片定位信息，由调用方拦截重复挂卡并留痕指回，绝不替用户答复或放行。
 */
export function findCrossTaskTicketDup(
  incoming: CrossTaskIncomingAsk,
  existing: readonly CrossTaskExistingCard[],
  now = Date.now(),
  excludeTaskNos?: ReadonlySet<number>,
): CrossTaskTicketDup | undefined {
  if (incoming.hasSrc || incoming.chat) return undefined;
  if (incoming.sys || (incoming.kind && SKIP_KINDS.has(incoming.kind))) return undefined;
  if (timedAsk(incoming) || (incoming.expiresInSec != null && incoming.expiresInSec > 0)) return undefined;

  const incomingTickets = cardTicketIds(incoming.title, incoming.text, incoming.taskTitle, excludeTaskNos);
  if (!incomingTickets.length) return undefined;

  for (const card of existing) {
    if (!card.taskId || card.taskStatus === 'closed') continue;
    if (incoming.taskId && card.taskId === incoming.taskId) continue;
    if (incoming.sessionId && card.sessionId && card.sessionId === incoming.sessionId) continue;
    if (card.hidden || card.held || card.chatKey || card.expired || card.sys) continue;
    if (card.kind && SKIP_KINDS.has(card.kind)) continue;
    if (timedAsk(card)) continue;
    if (card.expiresAt != null && card.expiresAt <= now) continue;

    const existingTickets = cardTicketIds(card.title, card.text, card.taskTitle, excludeTaskNos);
    if (!existingTickets.length) continue;
    const set = new Set(existingTickets);
    if (incomingTickets.every(id => set.has(id))) {
      return { ticket: incomingTickets[0], tickets: incomingTickets, existing: card };
    }
  }
  return undefined;
}

/** 撞卡留痕与返回提示（含已有卡片 id 与所属事项编号） */
export function crossTaskDupHint(dup: CrossTaskTicketDup): string {
  const c = dup.existing;
  const owner = c.taskNo != null
    ? `#${c.taskNo}${c.taskTitle ? `「${c.taskTitle}」` : ''}`
    : (c.taskTitle ? `「${c.taskTitle}」` : (c.taskId ?? '另一事项'));
  return `工单 ${dup.tickets.join('、')} 已在 ${owner} 挂有待处理卡（${c.id}），未重复挂卡；请直接在该卡处理`;
}
