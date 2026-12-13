// 工人“在等外部”的声明（SessionMeta.waiting）什么时候作废：纯逻辑，server.ts 每条工人事件调用一次 waitOnEvent。
//
// 起因（2026-12-08 事项「再做一个新怪物」）：工人 09:48 用 report_status 声明“在等后台代码调研跑完”，这一轮 CLI 结束；
// 3 分钟后后台子任务回来，Claude Code 自己开了新一轮（init，没有用户消息、也没有“停下”状态）接着写代码、跑测试一直到 11:31。
// relay 只在“你发消息”和“一轮结束”时清 waiting，这种自己续上的新一轮没清，旧声明挂了 100 分钟，
// 看板一直显示“在等”，60 分钟后卡住检查按“等外部超时”反复催负责 AI。
//
// 规则：
//  - 工人自己开了新一轮（init）：上一轮的 waiting 作废（它已经在干活了）；但记下最早的 since（waitCarry），
//    这样轮询等待（每次醒来再声明一次 waiting）的累计等待时间不会被清零，等太久照样会被催。
//  - 声明 waiting：since 沿用还挂着的 waiting 或 waitCarry，都没有就用这条事件的时间。
//  - 你发消息、一轮结束时不再是 waiting：waiting 和 waitCarry 都清掉（server.ts 里处理）。
//  - 同一轮里声明 waiting 之后又真正干起活来（见 resumedAfterWait）：waiting 作废，waitCarry 也不留（等的事已经等到了，
//    之后再声明在等是一件新的事，从新声明的时间算起）。
//
// 起因（2026-12-10 事项「归尘持续加怪物」）：工人 23:02 声明“等 Unity 首次导入完成”，按提示词一边轮询一边等
// （每次 PowerShell 循环 sleep 8～9 分钟）；23:24 导入完成，同一轮里直接编译、改代码、跑测试，没开新一轮、也没再声明。
// 只有 init / 一轮结束才清 waiting，看板一直把它归在“在等条件”，说明还是旧的等待原因。
//
// 怎么算“又干起活来”（只看声明之后的工具调用）：
//  - 改文件（Edit / Write / MultiEdit / NotebookEdit）：轮询不会改文件；
//  - 或连续 6 次工具调用、每两次之间不到 20 秒：轮询每次都要 sleep / 等结果，间隔长；查后台任务输出
//    （BashOutput / TaskOutput 之类）和 report_status 本身不算。
// 只是一直在轮询（长命令、每几分钟查一次、偶尔说一句“还在等”）的不清，等太久照样被催。

export interface WaitDecl {
  reason: string;
  since: number;
}

export interface WaitMeta {
  waiting?: WaitDecl;
  /** 上一轮 waiting 的开始时间：工人自己开了新一轮时暂存，再声明 waiting 时接着算 */
  waitCarry?: number;
}

type Ev = { kind: string; ts: number; status?: unknown; waitingFor?: unknown; text?: unknown; name?: unknown };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** 查后台任务 / 声明状态：轮询时也会连着调，不算干活 */
const POLL_TOOL = /^(BashOutput|TaskOutput|KillShell|KillBash|TaskStop|mcp__errand__.*)$/;
export const RESUME = { quickGapMs: 20_000, quickRun: 6 };

/** 这一轮里最后一次声明 waiting 之后，工人是不是又真正干起活来了（事件按时间顺序，通常是 store.turnEvents） */
export function resumedAfterWait(turn: readonly Ev[]): boolean {
  let i = turn.length - 1;
  while (i >= 0 && !(turn[i].kind === 'report' && turn[i].status === 'waiting')) i--;
  if (i < 0) return false;
  let run = 0;
  let prev = 0;
  for (const e of turn.slice(i + 1)) {
    if (e.kind !== 'tool') continue;
    const name = String(e.name ?? '');
    if (POLL_TOOL.test(name)) continue;
    if (EDIT_TOOLS.has(name)) return true;
    run = run && e.ts - prev < RESUME.quickGapMs ? run + 1 : 1;
    prev = e.ts;
    if (run >= RESUME.quickRun) return true;
  }
  return false;
}

/**
 * 这条工人事件之后 waiting / waitCarry 应该是什么；返回 undefined 表示不变。
 * turn：这一轮到目前为止的事件（含这一条），只在挂着 waiting 时来了工具调用才取，用来判断是不是又干起活来了。
 */
export function waitOnEvent(m: WaitMeta, ev: Ev, busy: boolean, turn?: () => readonly Ev[]): { waiting: WaitDecl | undefined; waitCarry: number | undefined } | undefined {
  if (ev.kind === 'init' && m.waiting) return { waiting: undefined, waitCarry: m.waiting.since };
  if (ev.kind === 'tool' && m.waiting && busy && turn && resumedAfterWait(turn())) return { waiting: undefined, waitCarry: undefined };
  if (ev.kind === 'report' && ev.status === 'waiting' && busy) {
    const reason = String(ev.waitingFor || ev.text || '').trim().slice(0, 300);
    return { waiting: { reason, since: m.waiting?.since ?? m.waitCarry ?? ev.ts }, waitCarry: undefined };
  }
  return undefined;
}
