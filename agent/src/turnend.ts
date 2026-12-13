// 交了结果、但工人还有后台任务（后台命令、超时转后台的命令、后台子代理）时：不杀进程，也不让会话一直“运行中”。
//
// 起因（2026-12-09 MacBook Pro，会话 6b23fe81）：工人一条 Bash 超过 600 秒被 Claude Code 转到后台，随后交了结果；
// Claude Code 要等后台任务结束才退出，runner 一直等进程退出，界面一直“运行中”，relay 那边排队的消息也发不过来。
// 而工人故意把构建 / 测试放后台、等完成通知后接着处理是正常用法，不能为了收尾把后台任务杀掉。
//
// 做法：runner 用流式输入跑 Claude Code（进程能接着收消息）。每次交了结果：
//   - 没有后台任务：关输入，进程照常退出（和原来一样）；
//   - 有后台任务：进程留着，会话状态报成结果对应的 idle / error（“停靠”）；relay 发来的下一条消息直接送进这个进程；
//     后台任务结束后 Claude Code 自己开新一轮处理，状态重新报“运行中”，交了结果再按上面判断。
//   - 停靠时后台任务都没了、又过了一段时间没开新一轮：关输入，让进程退出。
//
// 定时唤醒（2026-12-09 MacBook Pro，会话 d52c563c）：工人用 ScheduleWakeup / CronCreate 定了“过一会儿叫醒我”，
// 这不算后台任务（background_tasks_changed 里没有）。只数后台任务时交了结果就关输入：实测进程立刻退出、唤醒丢掉；
// 旧的单条消息模式下 SDK 关了 stdin 进程却不退出，到点自己开的那一轮 PreToolUse 钩子没人答，工具全被取消
// （“The user doesn't want to take this action…”）。所以还有没到点的唤醒（Stop 钩子的 session_crons）也算“还有活”，停靠等它。
// 反复定唤醒时停靠可以一直持续，但电脑端更新 / 重启最多等 PARKED_RESTART_WAIT_MS：从有活开始算，中间不重新计时。

import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

/** 停靠中后台任务都结束了，等 Claude Code 自己开新一轮（处理完成通知）最多等多久，过了就关输入 */
export const PARKED_IDLE_END_MS = 60_000;

/** 电脑端更新 / 重启“等空闲”时，停靠中还有后台任务 / 定时唤醒的会话最多等多久（从有这些活开始算）；过了就不再等 */
export const PARKED_RESTART_WAIT_MS = 30 * 60_000;

/** 可以一边跑一边往里推消息的输入流（交给 query 的 prompt） */
export class InputChannel implements AsyncIterable<SDKUserMessage> {
  private buf: SDKUserMessage[] = [];
  private wake?: () => void;
  private closed = false;

  get ended() {
    return this.closed;
  }

  /** extra：插话时带 priority / uuid（见 inject.ts） */
  push(text: string, extra?: Pick<SDKUserMessage, 'priority' | 'uuid'>): boolean {
    if (this.closed) return false;
    this.buf.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, ...extra });
    this.wake?.();
    return true;
  }

  end() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (this.buf.length) yield this.buf.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = undefined;
    }
  }
}

type Msg = { type: string; subtype?: string; parent_tool_use_id?: string | null; tasks?: { ambient?: boolean }[] };

export type TurnAction =
  /** 这一轮结束、没有后台任务：关输入让进程退出 */
  | 'end'
  /** 这一轮结束、还有后台任务：进程留着，状态报成结果对应的状态 */
  | 'park'
  /** 停靠中 Claude Code 自己开了新一轮（后台任务完成通知等）：状态重新报“运行中” */
  | 'resume'
  /** 停靠中后台任务都结束了：开始等新一轮，超时就关输入 */
  | 'drained'
  | undefined;

/** 看 SDK 消息判断这一轮结束后要不要留着进程。纯状态，方便测试 */
export class TurnTracker {
  /** 正在跑的后台任务数（不算 ambient 的监视器） */
  bg = 0;
  /** 还没到点的定时唤醒数（ScheduleWakeup / CronCreate / loop，来自 Stop 钩子的 session_crons，每轮结束时更新） */
  crons = 0;
  /** 交了结果、进程因为后台任务留着 */
  parked = false;
  /** 已经决定结束（关了输入） */
  ended = false;
  /** 后台任务 / 定时唤醒从没有变成有的时间（都没有时为 undefined）。反复定唤醒时不会清掉 */
  bgSince?: number;

  constructor(private now: () => number = Date.now) {}

  /** 还有后台任务或没到点的定时唤醒 */
  get pending(): boolean {
    return this.bg > 0 || this.crons > 0;
  }

  private touch() {
    if (this.pending) this.bgSince ??= this.now();
    else this.bgSince = undefined;
  }

  /** 更新 / 重启电脑端要不要等它：停靠中、还有后台任务或定时唤醒、开始不到 limitMs */
  holdsRestart(limitMs = PARKED_RESTART_WAIT_MS): boolean {
    return this.parked && !this.ended && this.pending && this.bgSince !== undefined && this.now() - this.bgSince < limitMs;
  }

  /** 停靠中还有后台任务 / 定时唤醒，但已经等过上限 */
  restartWaitExpired(limitMs = PARKED_RESTART_WAIT_MS): boolean {
    return this.parked && !this.ended && this.pending && !this.holdsRestart(limitMs);
  }

  /** Stop 钩子（每轮结束、result 之前）：记下还没到点的定时唤醒 */
  onStop(input: { session_crons?: unknown[] }) {
    if (this.ended) return;
    this.crons = input.session_crons?.length ?? 0;
    this.touch();
  }

  onMessage(msg: Msg): TurnAction {
    if (this.ended) return;
    if (msg.type === 'system' && msg.subtype === 'background_tasks_changed') {
      this.bg = (msg.tasks ?? []).filter((t) => !t.ambient).length;
      this.touch();
      if (this.parked && !this.pending) return 'drained';
      return;
    }
    if ((msg.type === 'assistant' || msg.type === 'user') && !msg.parent_tool_use_id && this.parked) {
      this.parked = false;
      return 'resume';
    }
    if (msg.type === 'result') {
      if (this.pending) {
        this.parked = true;
        return 'park';
      }
      this.ended = true;
      return 'end';
    }
    return;
  }

  /** 停靠时送进一条新消息：算开了新一轮 */
  inject(): boolean {
    if (!this.parked || this.ended) return false;
    this.parked = false;
    return true;
  }

  /** 停靠中等不到新一轮、或要换进程：结束 */
  finish() {
    this.ended = true;
    this.parked = false;
  }
}

/** 停靠提示里“还有什么活”：几个后台任务、几个定时唤醒 */
export function parkWhat(t: { bg: number; crons: number }): string {
  const parts: string[] = [];
  if (t.bg > 0) parts.push(` ${t.bg} 个后台任务在跑`);
  if (t.crons > 0) parts.push(` ${t.crons} 个定时唤醒没到点`);
  return parts.join('、');
}
