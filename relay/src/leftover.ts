// 做完了、但分支上还留着没合并 / 没提交的改动：先交回 Awen 判断一次，不直接弹“验收通过”（12-22 你定的）。
// 她能让执行 AI 接着办完、用大白话问用户、或者确认留着没关系照样收尾；同一份改动在他看过之前、之后各最多交一次，她没判断成才退回系统那张确认卡（closeask.ts）。
// 用户验收通过（或点过通过）以后她又让执行 AI 去合并：做完回来不再问第二遍（passed）。
import type { TaskInfo } from '../../shared/protocol';

type Log = NonNullable<TaskInfo['workLog']>;
export type Leftover = NonNullable<Log['leftover']>;

/** 这次收尾要不要先交给 Awen：核对出真留着改动、她看管的、没确认过、同一份没交过 */
export function leftoverTurn(o: { note: string; dirty: boolean; handoff: boolean; confirmed: boolean; seen: boolean; asked?: Pick<Leftover, 'note' | 'accepted' | 'ok'> }): boolean {
  return !!o.note && o.dirty && o.handoff && !o.confirmed && !(o.asked?.note === o.note && (o.asked.ok || o.asked.accepted === o.seen));
}

/** 这份改动已经说好留着：收尾时当没有（别的原因照样请用户看） */
export const leftoverOk = (lo: Leftover | undefined, note: string): boolean => !!lo?.ok && lo.note === note;

/** 用户回了她为这份改动挂的那张卡：点推荐的 = 看过、照办（办完不再请他验收）；点了别的选项 = 就留着，不再为它弹卡；自己写了别的 = 新要求，什么都不记 */
export function leftoverReply(lo: Leftover | undefined, card: string, said: string, o: { options?: string[]; recommend?: string }): 'passed' | 'keep' | undefined {
  if (!lo?.card || lo.card !== card) return;
  const t = said.trim();
  if (o.recommend && t === o.recommend) return 'passed';
  return o.options?.includes(t) ? 'keep' : undefined;
}

/** 有新的话发给执行会话：用户 / 发起人提的新要求就不算看过了。只认“通过”那一次原样发出去的整段：引用了按钮文字的反对、和别的话并成一段的都算新要求 */
export function passedOver(passed: Log['passed'], text: string, source: string | undefined): boolean {
  return !!passed && (!source || ['user', 'secretary', 'delegate', 'share', 'ask-answer', 'supervisor-button'].includes(source)) && text.trim() !== passed.text.trim();
}

/** 给她看的具体情况 */
export const leftoverDetail = (note: string, accepted: boolean) => note + (accepted ? '\n用户看过成品，已经点了“验收通过”。收尾以后没有人会再来合并这些改动'
  : '\n用户还没看过成品。ask 的卡片会带上这次交的截图 / 视频，他点的按钮直接发给执行 AI；done 的话，他要求过亲自看的，系统会再请他验收');
