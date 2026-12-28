// 语音通话独立高优通道辅助逻辑：
// - 账号的 Awen 轮次拆分为主通道（round：普通聊天 / 后台轮 / 整理记忆）与通话通道（voiceRound：语音通话轮）。
// - 新版电脑端（带 voice_parallel 能力）或跨机器 / 借用型号时，通话轮与主通道并行隔离、0ms 排队；
// - 旧版电脑端同机撞上尚未动手的后台轮时，让后台轮无损让路并在通话结束后补跑；已有副作用或普通聊天轮则安全等待。
import { VOICE_PARALLEL_FEATURE } from '../../shared/protocol';

export interface LaneRoundLike {
  id: string;
  trigger: string;
  machineKey: string;
  background?: boolean;
  voiceCall?: boolean;
  worked?: boolean;
  posted?: boolean;
  creates?: number;
  relays?: number;
  actions?: number;
  confirmed?: boolean | number;
  remembers?: number;
  proposed?: boolean | number;
  acts?: number;
  moved?: number;
}

export interface LaneStateLike<R extends LaneRoundLike = LaneRoundLike> {
  round?: R;
  voiceRound?: R;
}

export function allSupRounds<R extends LaneRoundLike>(st: LaneStateLike<R> | undefined): R[] {
  if (!st) return [];
  const out: R[] = [];
  if (st.round) out.push(st.round);
  if (st.voiceRound) out.push(st.voiceRound);
  return out;
}

export function findSupRound<R extends LaneRoundLike>(st: LaneStateLike<R> | undefined, roundId: string): R | undefined {
  if (!st) return undefined;
  if (st.voiceRound?.id === roundId) return st.voiceRound;
  if (st.round?.id === roundId) return st.round;
  return undefined;
}

export function isSupRoundActive<R extends LaneRoundLike>(st: LaneStateLike<R> | undefined, round: R): boolean {
  return !!st && (st.round === round || st.voiceRound === round);
}

export function clearSupRound<R extends LaneRoundLike>(st: LaneStateLike<R> | undefined, round: R): boolean {
  if (!st) return false;
  if (st.voiceRound === round) {
    st.voiceRound = undefined;
    return true;
  }
  if (st.round === round) {
    st.round = undefined;
    return true;
  }
  return false;
}

/** 尚未产生外部副作用的后台 / 整理轮可以无损让路给语音通话 */
export function canPreemptForVoice(round: LaneRoundLike): boolean {
  const isBg = !!round.background || round.trigger === 'consolidate' || round.trigger === 'extract';
  if (!isBg || round.voiceCall) return false;
  return !(
    round.worked ||
    round.posted ||
    round.creates ||
    round.relays ||
    round.actions ||
    round.confirmed ||
    round.remembers ||
    round.proposed ||
    round.acts ||
    round.moved
  );
}

/**
 * 语音通话轮准备发往 voiceTargetMachine 时，检查与当前主通道轮（mainRound）的兼容策略：
 * - run：直接并行发往独立通话通道
 * - preempt：旧版电脑端同机跑着无副作用的后台轮，先无损取消并延后到通话后补跑，再发通话轮
 * - wait：旧版电脑端同机跑着普通聊天轮或已有副作用的后台轮，安全等待其结束
 */
export function voiceLaneDecision(
  mainRound: LaneRoundLike | undefined,
  voiceTargetMachine: { key: string; features?: string[] } | undefined,
): 'run' | 'preempt' | 'wait' {
  if (!mainRound) return 'run';
  if (!voiceTargetMachine || mainRound.machineKey !== voiceTargetMachine.key) return 'run';
  if (voiceTargetMachine.features?.includes(VOICE_PARALLEL_FEATURE)) return 'run';
  return canPreemptForVoice(mainRound) ? 'preempt' : 'wait';
}
