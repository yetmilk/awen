// 卡住自动催 + 负责 AI 提问的去重 / 选项：纯逻辑（不碰存储和网络），server.ts 每分钟按事项调用一次 stallStep。
//
// “没进展”按事项的状态分三种（都只看没关闭、有负责 AI、负责 AI 跑过的事项；在等你回答 / 确认、自动推进暂停、做完了待关闭的不算卡住）：
//  - worker_silent：有工人在跑，但它很久（默认 10 分钟，和看板的“已停”一致）没有任何输出、也没声明在等什么
//  - lead_idle：工人都停了（没有在跑、没有在等外部），负责 AI 也很久（默认 5 分钟，和看板的“已停”一致）没接着做（没派活、没问你、没标做完）
//  - external_wait：在等外部结果超时了：系统在执行的合并 / 推送 / 部署（默认 15 分钟）、工人声明在等外部（CI、部署，默认 60 分钟）、
//    求助别的事项（默认 3 小时）
// 发现卡住：叫负责 AI 开一轮（输入里说明卡在哪）；同一个卡点没进展就按 15 分钟、30 分钟、60 分钟……的间隔再催，催满 3 次还没进展，
// 再过一个间隔就通知你一次（说清卡在哪、要你做什么），之后不再催，等有进展。有进展（工人有了新输出、你说了话、换了卡点）就重新计数，
// 但重新计数后离上一次催也至少隔 15 分钟（基础间隔）：不会因为工人一有输出就立刻又催一次“第 1 次”。
// 等外部的卡点（执行、工人声明在等、求助）只认“等的事有了结果 / 你说了话”为进展：工人的输出不算，同一卡点按 1→2→3 递增。
// 工人自己开了新一轮时旧的 waiting 声明作废（见 waitstate.ts）。有工人正在干活（在跑且最近有输出）时不催等外部的卡点。
// 清催办记录（你那边有球、通知过你）时留着上一次催的时间：任何情况下同一事项两次催至少隔一个基础间隔。
import type { TaskInfo, TaskStall } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const STALL = {
  /** 多久查一次 */
  tickMs: num('STALL_TICK_MS', 60_000),
  /** 工人在跑但多久没输出算卡住 */
  workerSilentMs: num('STALL_WORKER_SILENT_MS', 10 * 60_000),
  /** 工人都停了、负责 AI 多久没接着做算卡住 */
  leadIdleMs: num('STALL_LEAD_IDLE_MS', 5 * 60_000),
  /** 系统执行合并 / 推送 / 部署多久没结果算卡住 */
  execMs: num('STALL_EXEC_MS', 15 * 60_000),
  /** 工人声明在等外部（report_status waiting）多久算卡住 */
  waitMs: num('STALL_WAIT_MS', 60 * 60_000),
  /** 求助别的事项多久没结果算卡住 */
  helpMs: num('STALL_HELP_MS', 3 * 3600_000),
  /** 催的间隔：第 n 次催之后等 base × 2^(n-1) */
  nudgeBaseMs: num('STALL_NUDGE_BASE_MS', 15 * 60_000),
  /** 同一个卡点最多催几次，再没进展就通知你 */
  maxNudges: num('STALL_MAX_NUDGES', 3),
  /** 多久以前就没动静的事项不再看（老事项、迁移来的事项不去催） */
  watchMs: num('STALL_WATCH_MS', 24 * 3600_000),
};
export type StallCfg = typeof STALL;

export interface StallWorker {
  id: string;
  title: string;
  /** 在跑（或已经发给电脑、马上要跑） */
  running: boolean;
  /** 最后一条输出的时间 */
  lastAt: number;
  /** 最后一条事件的 seq（进展指纹用） */
  seq: number;
  /** 在等回答（不是额度用完、电脑重启这类系统状态） */
  asking?: boolean;
  /** 一轮结束没声明状态（pending unreported，界面显示“等你（没说清楚）”）：不是在问用户，由负责 AI 处理 */
  unclear?: boolean;
  /** 额度用完、电脑重启这类系统状态：系统会自动继续，不算卡住 */
  sysPending?: boolean;
  /** 被你停止了 */
  stopped?: boolean;
  /** 工人声明在等外部的事（CI、部署、评审） */
  waiting?: { reason: string; since: number };
  /** 上一轮结束的时间（没在跑时）：晚于负责 AI 上一次成功的一轮 = 结果负责 AI 还没处理 */
  finishedAt?: number;
  /** 上一轮怎么结束的（taskstate.ts 的 workerOutcome：done / failed / asking / blocked …） */
  outcome?: string;
}

export interface StallView {
  now: number;
  task: TaskInfo;
  /** 本事项没归档的工人 */
  workers: StallWorker[];
  /** 负责 AI 正在跑一轮 */
  leadRunning: boolean;
  /** 负责 AI 有一轮马上要跑（你的消息、秘书转来的、工人结果在合批） */
  leadQueued: boolean;
  /** 负责 AI 上一轮结束的时间（没有就是 0） */
  lastRoundAt: number;
  /** 负责 AI 跑过（没跑过的老事项不催） */
  leadEverRan: boolean;
  /** 事项聊天里你最后一条消息的 seq（进展指纹用） */
  userSeq: number;
  /** 系统正在执行的合并 / 推送 / 部署 */
  exec?: { label: string; since: number };
  /** 看板上这个事项是不是“已停”（taskstate.ts 算的）。给了 false 时不催“工人没输出 / 负责 AI 没接着做”：看板说在干活 / 在等条件就不催，和看板一致 */
  boardStopped?: boolean;
  /** 负责 AI 上一次成功跑完一轮的时间（出错 / 被电脑断开打断的轮不算处理过）；没给就按 lastRoundAt */
  lastOkRoundAt?: number;
  /** 你在事项里最后一条消息：晚于 lastOkRoundAt 就是负责 AI 还没回复你 */
  lastUser?: { at: number; text: string };
}

export type StallKind = 'worker_silent' | 'lead_idle' | 'external_wait';

export interface Stall {
  kind: StallKind;
  /** 卡点：种类 + 对象（同一个卡点才累计次数） */
  key: string;
  /** 进展指纹：变了就算有进展 */
  sig: string;
  /** 卡在哪（给负责 AI 和你看） */
  where: string;
  /** 通知你时：要你做什么 */
  userTodo: string;
  /** lead_idle：负责 AI 还没处理的工人结果（催的那一轮把这些工人最后一轮的输出再带上） */
  workers?: string[];
}

const mins = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} 分钟`;
const dur = (ms: number) => (ms >= 2 * 3600_000 ? `${Math.round(ms / 3600_000)} 小时` : mins(ms));
const q = (t: string) => `「${t.length > 30 ? t.slice(0, 29) + '…' : t}」`;

/** 你那边有球：在等你回答 / 确认、自动推进暂停、做完了待关闭、关闭了——都不算卡住，催办记录清掉 */
export function userHasBall(t: TaskInfo): boolean {
  return t.status === 'closed' || !t.leadId || !!t.awaiting || !!t.confirm || !!t.leadHold || !!t.done || (!!t.watch && !t.watch.endedAt); // 观察中：本来就在等，不算卡住
}

/** 整个事项的进展指纹：工人的事件数、工人有哪些、你最后说话的位置 */
function taskSig(v: StallView): string {
  return [v.workers.map((w) => `${w.id}:${w.seq}`).join(','), `u${v.userSeq}`].join('|');
}

/** 现在卡在哪（没卡住就是 undefined） */
export function detectStall(v: StallView, cfg: StallCfg = STALL): Stall | undefined {
  const { now, task: t } = v;
  if (userHasBall(t) || !v.leadEverRan) return undefined;
  if (v.leadRunning || v.leadQueued) return undefined;
  const live = v.workers.filter((w) => !w.stopped);
  const lastActivity = Math.max(v.lastRoundAt, ...v.workers.map((w) => w.lastAt), 0);
  if (now - lastActivity > cfg.watchMs) return undefined;
  const sig = taskSig(v);
  // 有工人正在干活（在跑、最近有输出、没声明在等外部）：不催等外部的卡点——负责 AI 正在让工人推进，催了只会打断它
  //（12-10 事项 e55e4c51：求助超时后负责 AI 派的工人一直在录屏，07:24 / 07:39 仍被按“求助没结果”催）
  const busy = live.some((w) => w.running && !w.waiting && now - w.lastAt < cfg.workerSilentMs);
  // 1. 等外部结果超时
  if (v.exec) {
    if (now - v.exec.since < cfg.execMs || busy) return undefined;
    return {
      kind: 'external_wait',
      key: `exec:${v.exec.label}`,
      // 进展 = 执行有了结果（换了一次执行）或你说了话；工人的输出不算
      sig: `${v.exec.label}:${v.exec.since}|u${v.userSeq}`,
      where: `系统执行「${v.exec.label}」已经 ${dur(now - v.exec.since)} 没有结果`,
      userTodo: `看看执行${v.exec.label}的那台电脑是不是离线或卡住了；没问题的话回一句让负责 AI 接着做`,
    };
  }
  const waitLong = busy ? undefined : live.find((w) => w.waiting && now - w.waiting.since >= cfg.waitMs);
  if (waitLong)
    return {
      kind: 'external_wait',
      key: `wait:${waitLong.id}`,
      // 进展 = 等的事有了结果（声明没了 / 换了一次新的等待）或你说了话；工人轮询时的输出不算（不然每轮询一次就重新从第 1 次催）
      sig: `${waitLong.id}:${waitLong.waiting!.since}|u${v.userSeq}`,
      where: `工人${q(waitLong.title)}说在等外部的事（${waitLong.waiting!.reason.slice(0, 80)}），已经等了 ${dur(now - waitLong.waiting!.since)}`,
      userTodo: `看看它等的事（${waitLong.waiting!.reason.slice(0, 40)}）是不是卡住了，或者告诉负责 AI 不等了`,
    };
  if (t.helpWait && now - t.helpWait.since >= cfg.helpMs && !busy)
    return {
      kind: 'external_wait',
      key: `help:${t.helpWait.inboxId}`,
      // 进展 = 求助有了结果（换了一次求助）或你说了话；工人的输出不算（不然工人一动就又从第 1 次催）
      sig: `${t.helpWait.inboxId}:${t.helpWait.since}|u${v.userSeq}`,
      where: `求助别的事项（${t.helpWait.text.slice(0, 80)}）已经 ${dur(now - t.helpWait.since)} 没有结果`,
      userTodo: '看看帮忙的那件事办得怎么样了（在秘书那里问一句），或者告诉负责 AI 换个办法',
    };
  // 下面两种（工人没输出、负责 AI 没接着做）只在看板也判为“已停”时催：看板上一变成已停，系统就叫负责 AI 去核实
  if (v.boardStopped === false) return undefined;
  // 2. 工人在跑但很久没输出（声明了在等什么的不算）
  const silent = live.filter((w) => w.running && !w.waiting && now - w.lastAt >= cfg.workerSilentMs).sort((a, b) => a.lastAt - b.lastAt)[0];
  if (silent)
    return {
      kind: 'worker_silent',
      key: `silent:${silent.id}`,
      // 只看这个工人自己有没有新输出（别的工人在动不算它有进展）
      sig: `${silent.id}:${silent.seq}|u${v.userSeq}`,
      where: `工人${q(silent.title)}在运行，但已经 ${dur(now - silent.lastAt)}没有任何输出`,
      userTodo: `看一眼工人${q(silent.title)}是不是卡死了（可以停止它，让负责 AI 重新派活）`,
    };
  // 还有工人在正常干活、在等外部（还没超时）、求助还没超时：不算卡住
  if (live.some((w) => w.running || w.waiting) || t.helpWait) return undefined;
  // 额度用完、电脑重启：系统会自动继续
  if (live.some((w) => w.sysPending)) return undefined;
  // 3. 工人都停了，负责 AI 没接着做
  if (now - lastActivity < cfg.leadIdleMs) return undefined;
  const asking = live.filter((w) => w.asking);
  // 负责 AI 还没处理的：上一次成功的一轮之后才做完 / 出错 / 停下来等回答的工人，和之后你发的消息
  //（负责 AI 那一轮出错、被电脑端重启打断、relay 重启丢了，结果就没人处理）。同一个卡点 key（idle），和原来的计数 / 间隔 / 限次共用
  const okAt = v.lastOkRoundAt ?? v.lastRoundAt;
  const unhandled = live.filter((w) => !w.running && w.finishedAt && w.finishedAt > okAt).sort((a, b) => a.finishedAt! - b.finishedAt!);
  const userMiss = v.lastUser && v.lastUser.at > okAt ? v.lastUser : undefined;
  const failedRound = v.lastRoundAt > okAt;
  const parts: string[] = [];
  const unclear = live.filter((w) => w.unclear && !unhandled.includes(w));
  const said = (w: StallWorker) => (w.unclear ? '没说清楚就停了（不是在等用户）' : (OUTCOME[w.outcome ?? ''] ?? '停下了'));
  if (unhandled.length) parts.push(`工人${unhandled.map((w) => `${q(w.title)}${said(w)}`).join('、')}，负责 AI 还没处理它的结果`);
  // 负责 AI 看过了却没让它接着做（以为球在用户那边）：12-12 两个事项都这样停住
  if (unclear.length) parts.push(`工人${unclear.map((w) => q(w.title)).join('、')}这一轮没说清楚就停了（不是在等用户回答，它不会自己再动），负责 AI 没让它接着做`);
  if (userMiss) parts.push(`用户的消息（${userMiss.text.replace(/\s+/g, ' ').slice(0, 60)}）负责 AI 还没回复`);
  const where = parts.length
    ? `${parts.join('；')}（已经 ${dur(now - lastActivity)}${failedRound ? '，负责 AI 上一轮出错或被打断了' : ''}）`
    : `工人都停了，负责 AI 已经 ${dur(now - lastActivity)} 没有接着做（没派活、没问你、也没标做完）` +
      (asking.length ? `；有工人在等回答：${asking.map((w) => q(w.title)).join('、')}` : '');
  return {
    kind: 'lead_idle',
    key: 'idle',
    sig,
    where,
    userTodo: asking.length ? '看看工人在等什么，回答它，或者告诉负责 AI 下一步做什么' : '回一句告诉负责 AI 下一步做什么（做完了就关掉事项）',
    ...(unhandled.length ? { workers: unhandled.map((w) => w.id) } : {}),
  };
}

const OUTCOME: Record<string, string> = { done: '做完了', failed: '出错了', asking: '在等回答', blocked: '卡住了', waiting: '在等外部', stopped: '被停止了', ended: '停下了' };

export type StallAct = { type: 'nudge' | 'notify'; stall: Stall; n: number };

/**
 * 每次检查：返回新的催办记录（undefined 就是清掉）和这次要做的事（催负责 AI / 通知你）。
 * 不卡住时记录留着（负责 AI 刚被催过跑了一轮，过一会儿又停住，还算同一个卡点、接着累计），
 * 只有你那边有球、或者卡点里有了进展（指纹变了）、或者太久没动静时才清掉。
 */
export function stallStep(v: StallView, prev: TaskStall | undefined, cfg: StallCfg = STALL): { next: TaskStall | undefined; act?: StallAct } {
  const { now } = v;
  if (userHasBall(v.task)) return { next: stallCleared(prev, now, cfg) };
  const s = detectStall(v, cfg);
  if (!s) {
    if (prev && (!prev.key || now - prev.since > cfg.watchMs)) return { next: stallCleared(prev, now, cfg) };
    return { next: prev };
  }
  // 换了卡点或有了进展：重新计数；但离上一次催不到一个基础间隔就先不催（负责 AI 刚处理过，给它和工人留出时间）
  const st: TaskStall =
    prev && prev.key === s.key && prev.sig === s.sig
      ? prev
      : { key: s.key, sig: s.sig, count: 0, since: now, nextAt: Math.max(now, (prev?.lastNudgeAt ?? -Infinity) + cfg.nudgeBaseMs), ...(prev?.lastNudgeAt ? { lastNudgeAt: prev.lastNudgeAt } : {}) };
  if (st.notifiedAt || now < st.nextAt) return { next: st };
  // 通知你也记成一次“催”：之后清记录时留着这个时间，通知完不会马上又去催负责 AI
  if (st.count >= cfg.maxNudges) return { next: { ...st, notifiedAt: now, lastNudgeAt: now }, act: { type: 'notify', stall: s, n: st.count } };
  const n = st.count + 1;
  return { next: { ...st, count: n, nextAt: now + cfg.nudgeBaseMs * 2 ** (n - 1), lastNudgeAt: now }, act: { type: 'nudge', stall: s, n } };
}

/**
 * 清掉催办记录：卡点计数作废，但上一次催的时间要留着（key 为空的占位记录），离上一次催满一个基础间隔才真正删掉。
 * 不然负责 AI 被催后问了你一句（你那边有球 → 清记录）、你一回答它又停住，马上就会再催一次“第 1 次”
 *（12-08 事项 2ae40778：22:19 催第 2 次 → 22:23 你回答 → 22:31 又催“第 1 次”，只隔 12 分钟）。
 */
export function stallCleared(prev: TaskStall | undefined, now: number, cfg: StallCfg = STALL): TaskStall | undefined {
  const last = prev?.lastNudgeAt;
  if (last == null || now - last >= cfg.nudgeBaseMs) return undefined;
  return { key: '', sig: '', count: 0, since: last, nextAt: last + cfg.nudgeBaseMs, lastNudgeAt: last };
}

/** 催负责 AI 那一轮输入里的说明 */
export function nudgeText(s: Stall, n: number, cfg: StallCfg = STALL): string {
  return (
    `系统发现这个事项卡住了（第 ${n} 次催，最多 ${cfg.maxNudges} 次）：${s.where}。\n` +
    '看看为什么停住了，能推进就推进：派活、纠正或换工人（read_worker 看它最后在干什么）、request_confirm、mark_done；' +
    '需要用户回答 / 决定的用 say(awaitUser) 问（带 options 按钮）。' +
    '确实只是正常的长时间运行（例如在跑很久的测试），用 update_status 写明在等什么、大概多久。' +
    `催满 ${cfg.maxNudges} 次还没进展，系统会直接通知用户。`
  );
}

/** 通知你的那条（在事项聊天里当成一个等你回答的问题） */
export function notifyText(s: Stall, n: number): { text: string; brief: string; options: string[] } {
  return {
    text: `这个事项卡住了：${s.where}。已经催了负责 AI ${n} 次，还是没有进展。\n需要你：${s.userTodo}。`,
    brief: `事项卡住了，要你看看吗？${s.userTodo}`.slice(0, 60),
    options: ['再等等，接着办', '换个做法', '先停下，我来看'],
  };
}

// ---------- 你不在线、事项停了很久：再叫负责 AI 推一次 ----------
//
// 催满 3 次后系统通知了你（awaiting.stall），之后就一直等你。你一直不在线（离开超过 awayUserMs）、通知也挂了很久（awayStallMs）时，
// 再叫负责 AI 开一轮试着自己推进（卡点可能已经自己好了：电脑回来了、CI 跑完了）。每条通知只推一次（记在 TaskInfo.stallAway），
// 推完通知照样挂着等你，不会重新进入“催 3 次 → 通知”的循环，不会空转。
// 只管系统发的“卡住了”通知：负责 AI 自己问你的问题、要你确认的操作、你说了先放着、自动推进暂停、做完待关闭、观察中、关闭了都不推。

export const STALL_AWAY = {
  /** 你离开（没有网页在前台）多久才算不在线 */
  awayUserMs: num('STALL_AWAY_USER_MS', 60 * 60_000),
  /** “卡住了”的通知挂了多久没人回，才再推一次 */
  awayStallMs: num('STALL_AWAY_MS', 4 * 3600_000),
  /** 通知挂得太久（默认 3 天）就不推了：老事项不去唤醒 */
  awayMaxMs: num('STALL_AWAY_MAX_MS', 3 * 24 * 3600_000),
};
export type StallAwayCfg = typeof STALL_AWAY;

export interface AwayView {
  now: number;
  task: TaskInfo;
  /** 你最后一次在线的时间（现在在线就是 now） */
  userSeenAt: number;
  leadRunning: boolean;
  leadQueued: boolean;
}

/** 这次要不要再叫负责 AI 推一次：要的话返回记下来的 key（每条通知一个） */
export function awayStep(v: AwayView, cfg: StallAwayCfg = STALL_AWAY): { key: string; since: number } | undefined {
  const { now, task: t } = v;
  const a = t.awaiting;
  if (t.status === 'closed' || !t.leadId || !a?.stall) return undefined;
  if (t.confirm || t.leadHold || t.done || t.parked || (t.watch && !t.watch.endedAt)) return undefined;
  if (v.leadRunning || v.leadQueued) return undefined;
  if (now - v.userSeenAt < cfg.awayUserMs) return undefined;
  const age = now - a.since;
  if (age < cfg.awayStallMs || age > cfg.awayMaxMs) return undefined;
  const key = `${a.id ?? ''}:${a.since}`;
  if (t.stallAway?.key === key) return undefined;
  return { key, since: a.since };
}

/** 推的那一轮输入里的说明 */
export function awayText(t: TaskInfo, now: number): string {
  const a = t.awaiting!;
  return (
    `系统 ${dur(now - a.since)}前通知用户这个事项卡住了，用户一直不在线、还没回复（通知原文：${a.text.slice(0, 200)}）。\n` +
    '这是用户不在时系统唯一一次再叫你：先核实卡点现在是不是已经好了（read_worker / list_workers 看工人，电脑可能已经回来、外部的事可能已经有结果），' +
    '能自己推进就推进（派活、纠正工人、mark_done）；还是要用户决定的，不要重复问，update_status 写清楚现在卡在哪、等用户回来做什么就行。'
  );
}

// ---------- 负责 AI 提问：选项、同一问题不重复发 ----------

/** 选项按钮：去空白、去重，2–6 个，每个最多 40 字；不合规就抛错（让负责 AI 改） */
export function normOptions(v: unknown): string[] | undefined {
  if (v == null) return undefined;
  if (!Array.isArray(v)) throw new Error('options 要是字符串数组');
  const out: string[] = [];
  for (const x of v) {
    const s = String(x ?? '').replace(/\s+/g, ' ').trim();
    if (!s) continue;
    if (s.length > 40) throw new Error(`选项最多 40 字：${s.slice(0, 20)}…`);
    if (!out.includes(s)) out.push(s);
  }
  if (!out.length) return undefined;
  if (out.length < 2) throw new Error('选项至少 2 个（只有一个就不用按钮，直接说）');
  if (out.length > 6) throw new Error('选项最多 6 个');
  return out;
}

/** 比较用：去掉空白和标点 */
const norm = (t: string) => String(t ?? '').replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();

/** 和在等回答的问题是不是同一个（文字只差空白 / 标点，选项一样） */
export function sameAsk(cur: { text: string; options?: string[] }, text: string, options?: string[]): boolean {
  if (norm(cur.text) !== norm(text)) return false;
  return (cur.options ?? []).join('\n') === (options ?? []).join('\n');
}
