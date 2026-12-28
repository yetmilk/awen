// 事项内 Awen 体验策略（纯函数，方便单测；server.ts 只做接线）：
// 1. 共享记忆与外来隔离：
//    - 外部代表发起的事项（hasInitiator）或借用他人模型（isPeer）绝不注入用户个人规矩（workerDoc），
//      也不允许写回用户规矩（canRememberRule）。
//    - 普通对话里无绑定项目的 direct 事项照样带通用一节（workerDoc(doc, undefined)），避免失忆；
//      “# 关于你”继续由 ruledoc.ts 严守仅主聊天可见。
// 2. 轻量纠偏回流冷却：用户在事项里随口纠正时，按冷却窗口提前触发 habits 回看，不增加每轮模型调用。
import { workerDoc } from './ruledoc';

export interface SessionRuleDocInput {
  memoryDoc: string;
  docProject?: string;
  aliases?: string[];
  isDirect: boolean;
  hasDocGroup: boolean;
  supportsRuleDoc: boolean;
  isPeer: boolean;
  hasInitiator: boolean;
}

/** 计算发给事项执行会话的规矩短文：严守外来隔离，补齐无项目事项的通用规矩 */
export function sessionRuleDoc(o: SessionRuleDocInput): string {
  if (!o.supportsRuleDoc || o.isPeer || o.hasInitiator) return '';
  if (!o.isDirect && !o.hasDocGroup) return '';
  if (o.docProject) return workerDoc(o.memoryDoc, o.docProject, o.aliases ?? []);
  return o.isDirect ? workerDoc(o.memoryDoc, undefined, []) : '';
}

/** 该事项是否允许读写用户的个人规矩（外部代表发起与借用模型禁止改写） */
export function canRememberRule(o: { isPeer: boolean; hasInitiator: boolean }): boolean {
  return !o.isPeer && !o.hasInitiator;
}

/** 事项里出现用户纠正信号时，是否达到冷却间隔可以提前标记 habits 回看 */
export const HABIT_BUMP_COOLDOWN_MS = 15 * 60_000;

export function shouldBumpHabits(lastBumpAt: number | undefined, now: number, cooldownMs = HABIT_BUMP_COOLDOWN_MS): boolean {
  return !lastBumpAt || now - lastBumpAt >= cooldownMs;
}
