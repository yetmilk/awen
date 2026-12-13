// 负责 AI 一轮里 errand 工具出了故障（调不动 read_worker / say / mark_done…）：自动重开一轮，重试还不行就提醒用户。
//
// 起因（12-13 事项「归尘“均衡”这批内容做到完成品」）：11:30、11:55、13:26 三轮负责 AI 的工具全报“不可用”
// （Claude Code 的 “No such tool available”），可这三轮都被记成成功（sup_round ok: true），
// 模型只能在最后一段话里说“我这一轮的工具调不起来”，事项收不了尾、看板显示“已停”，要用户自己发现。
//
// 判断依据（纯逻辑，server.ts 在一轮结束时调用）：
//   1. 电脑端报的 sup_done.toolFail（agent/src/suptools.ts 的 ToolWatch 从消息流里认出来的，带报错原文）；
//   2. 老版电脑端不报 toolFail：relay 这一轮一次工具调用都没收到、而负责 AI 的回复里说工具不可用 / 调不起来，也算。
import type { LeadToolFail } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const TOOL_FAIL = {
  /** 一小时内同一个事项因为工具故障最多自动重开几次（之后提醒用户，不空转） */
  retryMax: num('LEAD_TOOLFAIL_RETRY', 2),
  windowMs: 3600_000,
};
export type ToolFailCfg = typeof TOOL_FAIL;

/** 负责 AI 自己说工具用不了（老版电脑端没报 toolFail 时的兜底） */
const CLAIM_RE = /No such tool available|(?:这一轮|我)[^。\n]{0,20}工具[^。\n]{0,40}(?:不可用|用不了|调不起来|调不动|都失败|调用失败|没法用|不能用)/i;

/**
 * 这一轮算不算工具故障。
 * - 电脑端报了 toolFail：工具丢了（missing）一定算；发不到服务器（infra）只在这一轮一次都没调成功时算（调成功过的，模型多半已经绕过去了）。
 * - 没报：relay 一次工具调用都没收到、回复里又说工具不可用，算 missing。
 */
export function leadToolFailure(r: { text?: string; error?: string; toolFail?: LeadToolFail }, relayCalls: number): LeadToolFail | undefined {
  const f = r.toolFail;
  if (f && typeof f === 'object') {
    if (f.kind === 'missing' || !(Number(f.okCalls) > 0)) return { kind: f.kind === 'infra' ? 'infra' : 'missing', tool: String(f.tool ?? '?').slice(0, 64), error: String(f.error ?? '').slice(0, 300), failed: Number(f.failed) || 0, okCalls: Number(f.okCalls) || 0 };
    return undefined;
  }
  const text = String(r.text ?? '');
  if (relayCalls === 0 && CLAIM_RE.test(text)) {
    const line = text.split('\n').find((l) => CLAIM_RE.test(l)) ?? text;
    return { kind: 'missing', tool: '?', error: `负责 AI 说：${line.trim().slice(0, 200)}`, failed: 0, okCalls: 0 };
  }
  return undefined;
}

/** LeadState 里和工具故障有关的部分 */
export interface ToolFailState {
  /** 最近因为工具故障自动重开的时间（限次用） */
  toolFailTimes?: number[];
}

/**
 * 出了一次工具故障：还能自动重开就记一次（retry: true）；一小时内重开太多次了就不再重开（retry: false，要提醒用户）。
 * n：算上这一次，一小时内第几次出故障。
 */
export function toolFailStep(st: ToolFailState, now: number, cfg: ToolFailCfg = TOOL_FAIL): { retry: boolean; n: number } {
  const times = (st.toolFailTimes ?? []).filter((x) => now - x < cfg.windowMs);
  if (times.length >= cfg.retryMax) {
    st.toolFailTimes = times;
    return { retry: false, n: times.length + 1 };
  }
  st.toolFailTimes = [...times, now];
  return { retry: true, n: times.length + 1 };
}

/** 一轮正常跑完（没有工具故障）：清掉计数，下次出故障重新算 */
export function toolFailClear(st: ToolFailState) {
  st.toolFailTimes = undefined;
}

const short = (f: LeadToolFail) => `${f.tool !== '?' ? `${f.tool}：` : ''}${f.error.replace(/<\/?tool_use_error>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)}`;

/** 自动重开时在事项里记的一条（notice） */
export function toolFailRetryNotice(f: LeadToolFail, n: number): string {
  return `负责 AI 这一轮调不动工具（${short(f)}），系统已自动重开一轮（一小时内第 ${n} 次）`;
}

/** 重试还不行：事项聊天里给用户的话、推送 */
export function toolFailAlert(f: LeadToolFail, n: number, machine?: string): { chat: string; title: string; body: string } {
  const where = machine ? `「${machine}」上的` : '';
  return {
    chat:
      `⚠ 负责 AI 一小时内 ${n} 轮都调不动工具（${short(f)}），系统自动重开也没好，这个事项先停在这里。\n` +
      `可以：发一句“继续”让它再试；或者让秘书重启${where}电脑端后再发。问题已经记下来了。`,
    title: '负责 AI 调不动工具',
    body: `${n} 轮都失败，自动重试没好，事项停住了：${short(f)}`.slice(0, 160),
  };
}
