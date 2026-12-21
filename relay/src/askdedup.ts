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
