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
//
// 空结果（2026-12-13 MacBook Pro，会话 18ad006d「做 Awen 的下载页」）：续上之前被关掉 / 被重启打断的 Claude 会话（resume）时，
// Claude Code 一启动先吐一条 result（num_turns 0、result 为空、耗时几十毫秒），然后才真正处理我们送进去的消息。
// 以前把它当成这一轮结束：没有后台任务 → 关输入；于是
//   - 真正那一轮放到后台的等待（16:00 `until gh run view …; sleep 20` run_in_background）交结果时 tracker 已经 ended，不停靠，
//     进程退出、后台任务跟着没了，构建跑完没人叫醒工人（16:00 → 16:29 白等）；
//   - 关输入后 PARKED_IDLE_END_MS 的兜底计时到点把还在干活的进程关掉（16:29:24 开始，16:30:26 被关，工人“停在半路”）。
// 所以：这一轮还没出现过任何 assistant 消息就来的“0 轮、空结果”不算这一轮结束（runner 另有兜底：之后一直没有新消息才按它收尾）。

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

/** 空结果之后多久没有任何新消息，就还是按它收尾（万一真是一轮什么都没做的结果，不能一直挂着） */
export const PHANTOM_WAIT_MS = 30_000;

type Msg = {
  type: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  tasks?: { ambient?: boolean; task_id?: string; description?: string; task_type?: string }[];
  task_id?: string;
  status?: string;
  num_turns?: number;
  result?: unknown;
  is_error?: boolean;
};

/** 续上会话时 Claude Code 先吐的“0 轮、空结果”（不是这一轮的结论） */
export function isEmptyResult(msg: Msg): boolean {
  return msg.type === 'result' && msg.subtype === 'success' && !msg.is_error && msg.num_turns === 0 && !String(msg.result ?? '').trim();
}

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

/**
 * 工人系统提示里的长任务约定（12-13「做 Awen 的下载页」：把等 CI 放后台后结束这一轮，没人叫醒、白等半小时）。
 * 系统能追踪的只有 Claude Code 自己的后台任务（run_in_background、超时转后台、后台子代理）：交了结果进程会留着，完成时自动开新一轮；
 * 自己 nohup / & / setsid / Start-Process / WMI 起的进程系统看不见，这一轮结束后不会有人因为它叫醒你。
 */
export const BG_NOTE = `
- 长任务（等 CI / GitHub Actions、打包、跑测试、部署、录屏、下载、等登录授权）尽量在这一轮前台等到结束：用会自己结束的命令（gh run watch <id> --exit-status、前台轮询，每次 sleep 不超过 9 分钟、整体设超时），等到结果接着做完再交结果。
- 真要放后台，只用工具自带的后台（Bash / PowerShell 的 run_in_background、命令超时自动转后台、后台子代理）：系统能追踪，完成时会自动叫醒你接着处理；交结果时用 report_status 的 waiting 写明在等哪个任务。
  Monitor 只在这一轮里盯着用：它不算后台任务，这一轮结束进程退出它就没了。
  不要用 nohup、&、setsid、Start-Process、WMI 之类自己脱离的进程来“等”结果：系统看不到它，这一轮结束后没人会因为它叫醒你（只有过几分钟系统发现你在等、把你叫起来查）。必须让进程脱离会话一直跑（例如登录程序）时，交结果写明它的日志路径和 pid。
- 被系统叫醒（“系统：你上一轮留在后台的…”）或电脑端重启后：先查后台任务的输出 / 它等的东西现在的状态，再接着做，别重复已经做完的步骤。
`;

/** 一个后台任务（报给 relay 的样子） */
export interface BgTask {
  id?: string;
  desc: string;
  type?: string;
  since: number;
  /** 结束了：completed / failed / stopped */
  status?: string;
}

/** 换进程 / 重启前还在跑的后台任务：写进新消息里告诉工人它们停了（要的话重新启动） */
export function bgStoppedNote(tasks: readonly BgTask[]): string {
  if (!tasks.length) return '';
  const list = tasks.map((t) => `「${t.desc || t.type || '后台任务'}」`).join('、');
  return `（系统提示：为了处理这条消息换了一个 Claude Code 进程，你上一轮留在后台的 ${tasks.length} 个任务${list}已经随旧进程停止。需要它的结果就先查一下它停前的输出、必要时重新启动；长任务尽量在前台等到结束。）`;
}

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
  /** 这一轮（上一个 result 之后）出现过主线的 assistant 消息 */
  private spoke = false;
  /** 正在跑的后台任务（不算 ambient）：task_id → 说明、种类、开始时间（停靠时报给 relay，负责 AI 能看到在等哪个后台任务） */
  private live = new Map<string, BgTask>();
  /** 停靠以来结束了的后台任务（带 task_notification 的结果）：停靠中结束了却没开新一轮时报给 relay */
  private done: BgTask[] = [];

  /** 正在跑的后台任务（最多 5 个） */
  bgList(): BgTask[] {
    return [...this.live.values()].slice(0, 5);
  }

  /** 停靠以来结束了的后台任务（最多 5 个） */
  doneList(): BgTask[] {
    return this.done.slice(-5);
  }

  constructor(private now: () => number = Date.now) {}

  /** 这条 result 是续会话时的空结果（这一轮还没说过话、0 轮、空）：不算这一轮结束，runner 跳过它 */
  isPhantom(msg: Msg): boolean {
    return !this.ended && !this.spoke && isEmptyResult(msg);
  }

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
      const cur = (msg.tasks ?? []).filter((t) => !t.ambient);
      this.bg = cur.length;
      const next = new Map<string, BgTask>();
      for (const t of cur) {
        const id = String(t.task_id ?? `#${next.size}`);
        next.set(id, this.live.get(id) ?? { id, desc: String(t.description ?? '').slice(0, 200), ...(t.task_type ? { type: t.task_type } : {}), since: this.now() });
      }
      for (const [id, t] of this.live) if (!next.has(id) && this.parked && !this.done.some((d) => d.id === id)) this.done.push(t);
      this.live = next;
      this.touch();
      if (this.parked && !this.pending) return 'drained';
      return;
    }
    // 停靠中后台任务结束的通知：记下结果（completed / failed / stopped），之后没开新一轮时报给 relay
    if (msg.type === 'system' && msg.subtype === 'task_notification' && this.parked) {
      const id = String(msg.task_id ?? '');
      const t = this.live.get(id) ?? this.done.find((d) => d.id === id) ?? { id, desc: '', since: this.now() };
      this.done = [...this.done.filter((d) => d.id !== id), { ...t, ...(msg.status ? { status: msg.status } : {}) }];
      return;
    }
    if (msg.type === 'assistant' && !msg.parent_tool_use_id) this.spoke = true;
    if ((msg.type === 'assistant' || msg.type === 'user') && !msg.parent_tool_use_id && this.parked) {
      this.parked = false;
      this.done = [];
      return 'resume';
    }
    if (msg.type === 'result') {
      this.spoke = false;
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
    this.done = [];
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
