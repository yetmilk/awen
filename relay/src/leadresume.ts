// 负责 AI 的一轮被电脑端断开 / 重启打断：把这一轮要处理的东西（你的消息、工人结果、秘书转来的话、催办 / 观察的说明）放回待办，
// 电脑重新连上（或者有别的能跑负责 AI 的电脑）时自动接着跑一轮，不用等你再说话、也不用等 5 分钟后的“卡住了”催办。
// 纯逻辑（不碰存储和网络），server.ts 在一轮结束时调用。
// 限次：同一个事项一小时内最多自动接上 maxPerHour 次（电脑反复掉线时不空转）；超了就照旧算失败，交给 stall.ts 的催办（有自己的间隔和限次）。
import type { SupTrigger } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const LEAD_RESUME = {
  maxPerHour: num('LEAD_RESUME_MAX', 2),
  windowMs: 3600_000,
};
export type LeadResumeCfg = typeof LEAD_RESUME;

/** 上一轮带着图片被电脑断开打断后，接着的轮次不带图片时告诉负责 AI 的话（sup_run.imageNotes） */
export const LEAD_NO_IMAGES_NOTE =
  '上一轮带着这些图片时电脑和服务器的连接断开了（电脑下行慢，大消息会把连接拖断），这一轮先不带图片：先按文字说明（工人的输出、成品说明）接着推进，成品图片可以直接发给用户看';

/** 被打断的那一轮带着的东西 */
export interface RoundInputs {
  trigger: SupTrigger;
  /** 这一轮处理的工人结果 */
  workers: string[];
  /** 秘书转来的话 */
  relays: string[];
  relayHops?: number;
  stall?: string;
  watch?: string;
  /** 你说话的轮次：开这一轮之前“你的消息处理到哪条”（放回去，接上的那一轮照样把这些消息当新消息） */
  userAfter?: number;
}

/** LeadState 里和待办有关的部分 */
export interface ResumeState {
  batch: Set<string>;
  batchDue: boolean;
  relays: string[];
  relayHops?: number;
  stall?: string;
  watch?: string;
  wantUser?: number;
  lastUserSeq?: number;
  /** 最近自动接上的时间（限次用） */
  resumeTimes?: number[];
  /**
   * 自动接上超过限次时，被打断那一轮里秘书转来的话：不马上再开一轮（不空转），但也不丢，
   * 下一次开的轮次（系统催办、你说话、工人结果）一起带上（12-12 事项 47513af0：17:25 秘书转话的那一轮被打断后，这段话就没了）
   */
  heldRelays?: string[];
}

/** 开一轮时把留着的转话取出来（和新来的合在一起，留着的在前） */
export function takeHeldRelays(st: ResumeState, relays: string[]): string[] {
  const held = st.heldRelays ?? [];
  st.heldRelays = undefined;
  return held.length ? [...held, ...relays] : relays;
}

/** 这一轮算不算被电脑断开 / 重启打断（不是负责 AI 自己出错、不是超时） */
export function roundInterrupted(r: { ok: boolean; disconnected?: boolean; machineRestarting?: boolean }): boolean {
  return !r.ok && (!!r.disconnected || !!r.machineRestarting);
}

/** 被打断的一轮有没有要接着处理的东西 */
export function hasInputs(i: RoundInputs): boolean {
  return i.trigger === 'user' || i.workers.length > 0 || i.relays.length > 0 || !!i.stall || !!i.watch;
}

/**
 * 把被打断那一轮的东西放回待办（和这期间新来的合在一起）。返回 resumed=false 时什么都没改（没东西、或者一小时内接上太多次了）。
 */
export function requeueRound(st: ResumeState, i: RoundInputs, now: number, cfg: LeadResumeCfg = LEAD_RESUME): { resumed: boolean; n: number; why?: string } {
  if (!hasInputs(i)) return { resumed: false, n: 0, why: '这一轮没有要接着处理的东西' };
  const times = (st.resumeTimes ?? []).filter((x) => now - x < cfg.windowMs);
  if (times.length >= cfg.maxPerHour) {
    st.resumeTimes = times;
    if (i.relays.length) st.heldRelays = [...i.relays, ...(st.heldRelays ?? [])];
    return { resumed: false, n: times.length, why: `一小时内已经自动接上 ${times.length} 次` };
  }
  st.resumeTimes = [...times, now];
  for (const w of i.workers) st.batch.add(w);
  if (i.workers.length) st.batchDue = true;
  if (i.relays.length) {
    st.relays = [...i.relays, ...st.relays];
    st.relayHops = Math.max(st.relayHops ?? 0, i.relayHops ?? 0) || undefined;
  }
  if (i.stall && !st.stall) st.stall = i.stall;
  if (i.watch && !st.watch) st.watch = i.watch;
  if (i.trigger === 'user') {
    st.wantUser = st.wantUser ?? now;
    // 开那一轮时把“处理到哪条”挪到了最后：挪回去，接上的那一轮还把你那几条消息当新消息
    if (i.userAfter != null) st.lastUserSeq = i.userAfter;
  }
  return { resumed: true, n: st.resumeTimes.length };
}
