// 工人把活留在后台 / 说“在等”之后结束了这一轮：没人会叫醒它时，系统叫醒它接着做。纯逻辑，server.ts 每分钟调用一次。
//
// 起因（2026-12-13 事项「做 Awen 的下载页」，MacBook Pro，工人 18ad006d）：
//   16:00:00 工人把“等 GitHub Release 构建跑完”（until gh run view …; sleep 20）放到后台，16:00:01 声明 waiting，16:00:03 交了结果。
//   电脑端把续会话时 Claude Code 先吐的空结果当成了这一轮结束、关了输入（agent/src/turnend.ts），进程 16:00:47 被关掉，后台等待跟着没了。
//   relay 这边：工人空闲、声明在等 → 看板“在等条件”，卡住检查要 60 分钟才算等外部超时；负责 AI 也没人叫。
//   构建 16:1x 就跑完了，直到 16:29 用户来问才去催，白等近 30 分钟。
//
// 工人什么时候“在等、需要人叫醒”（每分钟看一次，按优先级取一种）：
//  1. 后台任务没人接（bgLost）：停靠中后台任务结束了、Claude Code 却没开新一轮（电脑端报 status.bgLost ended），
//     或进程没了（电脑端重启 / 断开后 hello 里不再列出它，gone）。lostAfterMs（默认 1 分钟）后叫醒，告诉它哪些任务结束 / 停了。
//  2. 停靠着等后台任务（parked，进程留着、任务完成 Claude Code 会自己开新一轮）：正常不用叫；
//     但 parkedAfterMs（默认 15 分钟）一直没动静就叫一次看看（命令可能卡住了）。消息直接送进那个进程，后台任务不受影响。
//     只有定时唤醒（ScheduleWakeup / CronCreate）没有后台任务的不叫：到点它自己会醒。
//  3. 声明了 waiting、没有进程留着（进程退出了、旧版电脑端不报停靠）：afterMs（默认 5 分钟）后叫醒，
//     让它查结果接着做，还没好就在前台轮询等，不要再放后台后结束这一轮。
//     事项上还挂着定时（回头看 follow_up、Awen 的 set_wake，见 timerPending）的不叫：到点会叫 Awen 来看。
//     12-23 #517 等 12-24 09:45 的定时，18:07、18:18 仍被空叫。定时响过、她看完了，再从那时起按 afterMs 算（兜底）。
//     只管这一种；后台任务没人接（1）、停靠太久（2）照叫，那是真有活断了。
// 同一件事（key：bgLost 的时间 / 后台任务开始的时间 / 等待开始的时间）最多叫 maxWakes 次，间隔翻倍；
// 叫满了交给卡住检查（stall.ts：wakeDone 的工人再停住 leadIdleMs 就按“等外部”催负责 AI）。
// 不叫：在跑、在等你回答 / 系统会自动继续（pending、autoResume）、被你停了、有排队的消息、电脑不在线 / 在重启、事项关了（server.ts 算 hold）。
import type { BgTaskInfo } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const WAIT_WAKE = {
  tickMs: num('WAIT_WAKE_TICK_MS', 60_000),
  /** 声明在等、没有进程会自己醒：一轮结束多久后叫醒 */
  afterMs: num('WAIT_WAKE_MS', 5 * 60_000),
  /** 后台任务结束了没人接 / 进程没了：多久后叫醒 */
  lostAfterMs: num('WAIT_WAKE_LOST_MS', 60_000),
  /** 进程停靠着等后台任务：多久没动静就叫一次 */
  parkedAfterMs: num('WAIT_WAKE_PARKED_MS', 15 * 60_000),
  /** 同一件事最多叫几次 */
  maxWakes: num('WAIT_WAKE_MAX', 3),
};
export type WaitWakeCfg = typeof WAIT_WAKE;

export interface WakeView {
  now: number;
  waiting?: { reason: string; since: number };
  /** 在跑（或已经发给电脑） */
  busy: boolean;
  /** 电脑上进程停靠着等后台任务 / 定时唤醒 */
  parked?: { bg: number; crons: number; at: number; tasks?: BgTaskInfo[] };
  /** 留在后台的任务没人接 */
  bgLost?: { why: 'ended' | 'gone'; tasks: BgTaskInfo[]; at: number };
  /** 上一轮结束的时间 */
  finishedAt?: number;
  /** 最后一条事件的时间 */
  lastAt?: number;
  waitWake?: { key: number; n: number; at: number };
  /** 事项上有还没响（或响了 Awen 正在看）的定时：到点有人叫，不算没人叫醒 */
  timer?: boolean;
  /** 最近一次看到上面那种定时的时间：定时没了从这时起算 */
  timerAt?: number;
  /** 现在不能 / 不该叫（原因，记日志用） */
  hold?: string;
}

export type WakeKind = 'lost' | 'parked' | 'waiting';

export interface WakeAct {
  kind: WakeKind;
  key: number;
  n: number;
  text: string;
  /** 给负责 AI 的事项记录 */
  note: string;
}

const mins = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} 分钟`;
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const STATUS: Record<string, string> = { completed: '已完成', failed: '失败了', stopped: '被停止了' };

/** 任务清单：「说明」（结果） */
export function taskList(tasks: readonly BgTaskInfo[] | undefined): string {
  return (tasks ?? [])
    .slice(0, 5)
    .map((t) => `「${clip((t.desc || t.type || '后台任务').replace(/\s+/g, ' ').trim(), 80)}」${t.status ? `（${STATUS[t.status] ?? t.status}）` : ''}`)
    .join('、');
}

/** 停靠中的后台任务从什么时候开始（没有就按停靠的时间） */
export function parkedSince(p: NonNullable<WakeView['parked']>): number {
  const s = (p.tasks ?? []).map((t) => t.since).filter((x) => Number.isFinite(x));
  return s.length ? Math.min(...s) : p.at;
}

/** 现在算哪一种“在等”（没有就是 undefined）：种类 + 这件事的 key + 从什么时候开始算 */
export function wakeSubject(v: Pick<WakeView, 'waiting' | 'parked' | 'bgLost' | 'finishedAt'>): { kind: WakeKind; key: number; from: number } | undefined {
  if (v.bgLost) return { kind: 'lost', key: v.bgLost.at, from: v.bgLost.at };
  if (v.parked) {
    if (!v.parked.bg) return undefined; // 只有定时唤醒：到点自己会醒
    const since = parkedSince(v.parked);
    return { kind: 'parked', key: v.waiting?.since ?? since, from: v.parked.at };
  }
  if (v.waiting) return { kind: 'waiting', key: v.waiting.since, from: v.finishedAt ?? v.waiting.since };
  return undefined;
}

/** 这件事已经叫过几次（换了一件就是 0） */
export function wakeCount(v: Pick<WakeView, 'waiting' | 'parked' | 'bgLost' | 'finishedAt' | 'waitWake'>): number {
  const s = wakeSubject(v);
  return s && v.waitWake?.key === s.key ? v.waitWake.n : 0;
}

/** 叫满了：交给卡住检查 */
export function wakeDone(v: Pick<WakeView, 'waiting' | 'parked' | 'bgLost' | 'finishedAt' | 'waitWake'>, cfg: WaitWakeCfg = WAIT_WAKE): boolean {
  return !!wakeSubject(v) && wakeCount(v) >= cfg.maxWakes;
}

/**
 * 这个事项有没有到点会叫人的定时：回头看（followUps）、Awen 挂的定时（wakes，一次性的响过就从表里拿掉，重复的一直有下一次）、
 * 已经到点还没看完的（due）
 */
export function timerPending(taskId: string | undefined, src: { followUps?: readonly unknown[]; wakes: readonly { taskId?: string }[]; due: readonly { taskId?: string }[] }): boolean {
  if (!taskId) return false;
  return !!src.followUps?.length || src.wakes.some((w) => w.taskId === taskId) || src.due.some((d) => d.taskId === taskId);
}

/** 现在要不要叫醒（要的话返回发给工人的话） */
export function waitWakeStep(v: WakeView, cfg: WaitWakeCfg = WAIT_WAKE): WakeAct | undefined {
  if (v.busy || v.hold) return undefined;
  const s = wakeSubject(v);
  if (!s) return undefined;
  if (s.kind === 'waiting' && v.timer) return undefined;
  const n = wakeCount(v);
  if (n >= cfg.maxWakes) return undefined;
  const base = s.kind === 'lost' ? cfg.lostAfterMs : s.kind === 'parked' ? cfg.parkedAfterMs : cfg.afterMs;
  // 停靠：从最后一次有动静算（后台任务在输出 / 刚停靠）；其他：从一轮结束算。叫过了从上一次叫醒算
  const quiet = s.kind === 'parked' ? Math.max(s.from, v.lastAt ?? 0) : s.kind === 'waiting' ? Math.max(s.from, v.timerAt ?? 0) : s.from;
  const from = Math.max(quiet, n ? v.waitWake!.at : 0);
  if (v.now - from < base * 2 ** n) return undefined;
  const tail = `（系统第 ${n + 1} 次叫醒，最多 ${cfg.maxWakes} 次）`;
  const reason = v.waiting ? clip(v.waiting.reason.replace(/\s+/g, ' ').trim() || '外部的事', 120) : '';
  const forWhat = reason ? `你说在等「${reason}」。` : '';
  if (s.kind === 'lost') {
    const list = taskList(v.bgLost!.tasks) || '后台任务';
    const what =
      v.bgLost!.why === 'ended'
        ? `你上一轮留在后台的 ${list} 已经结束了，但你没有接着处理它的结果。`
        : `你上一轮留在后台的 ${list} 已经停了（电脑端重启 / 进程没了，后台命令随之停止）。`;
    return {
      kind: s.kind,
      key: s.key,
      n: n + 1,
      text: `系统：${what}${forWhat}现在查一下结果（看它的输出文件、或直接查它等的东西现在的状态）：好了就接着做原来的任务；` +
        '停了还需要就重新启动——长任务在前台等到结束（例如 gh run watch、前台轮询，每次 sleep 不超过 9 分钟），不要再放到后台后结束这一轮。' + tail,
      note: `${what.replace(/^你/, '事项')}系统已自动叫醒接着处理${tail}`,
    };
  }
  if (s.kind === 'parked') {
    const list = taskList(v.parked!.tasks) || `${v.parked!.bg} 个后台任务`;
    return {
      kind: s.kind,
      key: s.key,
      n: n + 1,
      text: `系统：${forWhat}你留在后台的 ${list} 已经 ${mins(v.now - quiet)}没有动静、也还没把你叫醒。查一下它现在怎样：` +
        '已经有结果就接着做；卡住了就处理掉（必要时结束它）；还在正常进行就在前台轮询等到结果（每次 sleep 不超过 9 分钟），再接着做。' + tail,
      note: `在等后台的 ${list}，${mins(v.now - quiet)}没动静：系统已自动查一下${tail}`,
    };
  }
  const waited = mins(v.now - v.waiting!.since);
  return {
    kind: s.kind,
    key: s.key,
    n: n + 1,
    text: `系统：你上一轮说在等「${reason}」，然后结束了这一轮；但这台电脑上没有留着的进程会叫醒你` +
      '（进程已经退出或电脑端重启过，放到后台的命令 / 等待也随之停了）。' +
      `已经等了 ${waited}。现在马上查它的结果：好了就接着做原来的任务；还没好就在前台轮询等（每次 sleep 不超过 9 分钟，直到有结果），` +
      '不要再放到后台后结束这一轮。' + tail,
    note: `上一轮说在等「${reason}」后结束了，但没有进程会叫醒（已 ${waited}）：系统已自动查结果接着做${tail}`,
  };
}

/** 给负责 AI / 看板看的：这个工人在等什么后台的东西（没有就是 undefined） */
export function bgWaitText(v: Pick<WakeView, 'parked' | 'bgLost'>, fmt: (ts: number) => string): string | undefined {
  if (v.bgLost) return `${v.bgLost.why === 'ended' ? '后台任务结束了、还没接着处理' : '后台任务随进程停了'}：${taskList(v.bgLost.tasks) || '后台任务'}（${fmt(v.bgLost.at)}，系统会自动叫醒）`;
  if (v.parked?.bg) return `在等后台任务：${taskList(v.parked.tasks) || `${v.parked.bg} 个`}（${fmt(parkedSince(v.parked))} 开始，完成后会自动接着做）`;
  return undefined;
}
