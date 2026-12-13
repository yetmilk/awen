// 看板上每个在办事项的状态：relay 按工人事件实时算（纯函数，不读负责 AI 手写的现状），永远落到确定的一类：
//  - working 在干活：负责 AI 在跑一轮 / 马上要跑，或有工人在跑且最近 10 分钟有真实动作（工具调用 / 输出）
//  - waiting 在等条件：写明等什么（等你回答 / 等你关闭 / 等资源 / 等电脑上线 / 等自动继续 / 工人声明在等的事 / 等合并部署结果 / 等别的事项 / 等负责 AI 跟进）
//  - stopped 已停（红色置顶）：工人在跑但 10 分钟没动作又没声明在等什么；工人做完 / 出错 / 停下后负责 AI 5 分钟没跟进；工人都停了负责 AI 5 分钟没接着做
//  - observing 观察中：负责 AI 标做完时带了观察期（watch.ts），到期没复发自动关闭
// 判不准时不给“需核实”：按上面的规则落到“已停”，同时 stall.ts 的系统催办叫负责 AI 开一轮去核实（server.ts 接线：已停才催）。
// 没有新事件时状态也会按时间降级（server.ts 定时重算），{d} / {t} 由网页按现在的时间换成文字。
import type { TaskBoardState, TaskInfo, TaskStopReason, TaskWaitOn } from '../../shared/protocol';
import { taskParked } from './secretary';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

/** 两个时限默认跟系统催办（stall.ts）的一样：看板一变成“已停”，催办就叫负责 AI 去核实 */
export const TASK_STATE = {
  /** 工人在跑但多久没有任何动作算已停（没声明在等什么时） */
  idleMs: num('TASK_STATE_IDLE_MS', num('STALL_WORKER_SILENT_MS', 10 * 60_000)),
  /** 工人结果出来 / 工人都停了以后，负责 AI 多久没跟进算已停 */
  followMs: num('TASK_STATE_FOLLOW_MS', num('STALL_LEAD_IDLE_MS', 5 * 60_000)),
  /** 多久重算一次（没有新事件时按时间降级） */
  tickMs: num('TASK_STATE_TICK_MS', 30_000),
  /** 只给测试用：算看板状态时把“现在”往后拨多少（截图测试模拟“过了 8 分钟”，阈值照真实的），线上不设 */
  testClockMs: num('TASK_STATE_TEST_CLOCK_MS', 0),
};
export type TaskStateCfg = typeof TASK_STATE;

/** 工人最近一轮的结果（在跑时不看） */
export type WorkerOutcome = 'done' | 'failed' | 'blocked' | 'asking' | 'waiting' | 'stopped' | 'ended';

export interface TSWorker {
  id: string;
  title: string;
  /** 在跑（或已经发给电脑、马上要跑） */
  running: boolean;
  /** 最后一条事件（真实动作）的时间 */
  lastAt: number;
  /** 最近一轮结束的时间 */
  finishedAt?: number;
  /** 最近一轮的结果 */
  outcome?: WorkerOutcome;
  /** 出错 / 卡住时的说明 */
  outcomeText?: string;
  /** 被打断、系统会自动继续（额度 / 网络 API 出错 / 电脑重启）：什么时候继续 */
  resume?: { reason: 'quota' | 'api' | 'restart'; at?: number; since: number };
  /** 等资源（内存快耗尽）排队，资源够了系统自动开始 */
  resWait?: { reason: string; since: number };
  /** 工人声明在等的条件（report_status 的 waiting_for / waiting） */
  waiting?: { reason: string; since: number };
  /** 有排队的消息等着执行 */
  queued?: boolean;
  /** 工人所在电脑在线 */
  online: boolean;
  /** 工人所在电脑的名字（“等「台式机」上线”） */
  machine?: string;
  /** 电脑在线、但排着的活 / 自动继续被别的事挡着发不出去：挡在哪（“同一目录的工人「X」做完”“电脑端重启完”） */
  blockedBy?: string;
}

export interface TSView {
  now: number;
  task: TaskInfo;
  /** 本事项没归档的工人 */
  workers: TSWorker[];
  /** 负责 AI 正在跑一轮（从什么时候开始） */
  leadRunning?: { since: number };
  /** 负责 AI 有一轮马上要跑（你的消息、工人结果在合批、系统催办） */
  leadQueued: boolean;
  /** 有能跑负责 AI 的电脑在线 */
  leadOnline: boolean;
  /** 负责 AI 上一轮结束的时间（没跑过就是 0） */
  lastRoundAt: number;
  /** 负责 AI 上一轮出错了 */
  lastRoundError?: string;
  /** 系统正在执行的合并 / 推送 / 部署 */
  exec?: { label: string; since: number };
  /** 求助在等的那个事项的标题 */
  helpBy?: string;
  /** 观察期（见 watch.ts）：看板上的一句（“观察中 · 还剩2天 · 复发0次”）和开始时间 */
  observe?: { text: string; since: number };
}

const CONFIRM_LABEL: Record<string, string> = { commit: '提交', merge: '合并到主分支', push: '推送', pr: '开 PR', ship: '一键提交、合并、推送', deploy: '部署' };
const one = (t: unknown, n: number) => {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const q = (t: string) => `「${one(t, 16)}」`;

const st = (kind: TaskBoardState['kind'], text: string, since: number, extra: { on?: TaskWaitOn; reason?: TaskStopReason; at?: number; key: string }): TaskBoardState => ({
  kind,
  text,
  since,
  ...(extra.on ? { on: extra.on } : {}),
  ...(extra.reason ? { reason: extra.reason } : {}),
  ...(extra.at != null ? { at: extra.at } : {}),
  key: `${kind}:${extra.on ?? extra.reason ?? ''}:${extra.key}`,
});
const wait = (on: TaskWaitOn, text: string, since: number, key: string, at?: number) => st('waiting', text, since, { on, key, at });
const stop = (reason: TaskStopReason, text: string, since: number, key: string, at?: number) => st('stopped', text, since, { reason, key, at });

/**
 * 负责 AI 写的现状说它在等用户（问了用户、等用户回复 / 决定 / 提供……），但没用 say(awaitUser) 挂问题。
 * 只在没别的事在动时才这样认（见 deriveTaskState），观察中的事项只认观察开始以后写的现状。
 */
export const ASK_IN_STATUS =
  /(已|在|正在|刚)(问|请示|询问)(过|了)?(用户|你)|等(待)?(用户|你)(的)?(回复|回话|回答|答复|决定|确认|拍板|选|点头|提供|注册|登录|操作|处理|看|验收|测)|(用户|你)(点头|回复|确认|决定|同意)(之)?前/;
export function statusAsksUser(t: Pick<TaskInfo, 'statusText' | 'statusAt'>, after: number): boolean {
  return !!t.statusText && (t.statusAt ?? 0) >= after && ASK_IN_STATUS.test(t.statusText);
}

/** 看板分组（网页 board.js 的 groupOf 一样的分法；改这里也要改那里，board.test.ts 核对两边一致） */
export type BoardGroup = 'stopped' | 'ask' | 'running' | 'waiting' | 'observing' | 'done';
export function boardGroup(b: TaskBoardState | undefined): BoardGroup | undefined {
  if (!b) return undefined;
  if (b.kind === 'stopped') return 'stopped';
  if (b.kind === 'working') return 'running';
  if (b.kind === 'observing') return 'observing';
  if (b.on === 'user') return 'ask';
  if (b.on === 'close') return 'done';
  // 工人刚有结果、负责 AI 几分钟内就跟进：事项在推进，不算在等（超时了会变成“已停”）
  if (b.on === 'lead') return 'running';
  return 'waiting';
}
export const BOARD_GROUP_LABEL: Record<BoardGroup, string> = { stopped: '已停', ask: '等你', running: '在干活', waiting: '在等', observing: '观察中', done: '做完待关闭' };

const VERB: Record<WorkerOutcome, string> = { done: '做完', failed: '出错', blocked: '卡住', asking: '在等回答', waiting: '在等外部', stopped: '被停止', ended: '停下' };

/** 事项现在的状态（关了的不在看板上 → undefined） */
export function deriveTaskState(v: TSView, cfg: TaskStateCfg = TASK_STATE): TaskBoardState | undefined {
  const { now, task: t } = v;
  if (t.status === 'closed') return undefined;

  // 1. 球在你那边（负责 AI 明确交给你的）
  if (taskParked(t)) return wait('parked', '你说先放着', t.parked!.at, String(t.parked!.since));
  if (t.confirm) return wait('user', `要你确认${CONFIRM_LABEL[t.confirm.action] ?? t.confirm.action}：${one(t.confirm.brief || t.confirm.text, 60)}`, t.confirm.at, t.confirm.id);
  if (t.awaiting) return wait('user', one(t.awaiting.brief || t.awaiting.text, 80), t.awaiting.since, `${t.awaiting.id ?? ''}:${t.awaiting.since}`);
  if (t.done) return wait('close', `做完了，等你关闭：${one(t.done.text, 60)}`, t.done.since, t.done.id);
  // 观察中，但负责 AI 在观察开始后写的现状说在等你回复（问了你却没挂问题卡片）：算等你
  if (v.observe && statusAsksUser(t, v.observe.since)) return wait('user', `负责 AI 在等你回复：${one(t.statusText, 70)}`, t.statusAt!, `status:${t.statusAt}`);
  if (v.observe) return st('observing', one(v.observe.text, 80), v.observe.since, { key: String(v.observe.since) });

  const ws = v.workers;
  // 2. 工人在跑但很久没有任何动作、也没声明在等什么：已停（系统会催负责 AI 去核实）
  const hung = ws.filter((w) => w.running && !w.waiting && now - w.lastAt >= cfg.idleMs).sort((a, b) => a.lastAt - b.lastAt)[0];
  if (hung) return stop('idle', `工人${q(hung.title)}在跑，但 {d}没有任何动作，也没声明在等什么`, hung.lastAt, hung.id);

  // 3. 在干活
  if (v.leadRunning) return st('working', '负责 AI 在处理', v.leadRunning.since, { key: 'lead' });
  const active = ws.filter((w) => w.running && !w.waiting);
  if (active.length) {
    const last = Math.max(...active.map((w) => w.lastAt));
    const who = active.length === 1 ? `工人${q(active[0].title)}在干活` : `${active.length} 个工人在干活`;
    return st('working', `${who}，{d}前有动作`, last, { key: active.map((w) => w.id).join(',') });
  }
  if (v.leadQueued) return v.leadOnline ? st('working', '负责 AI 马上接手', now, { key: 'lead-queued' }) : wait('machine', '等电脑上线：负责 AI 有事要做，但能跑它的电脑都不在线', now, 'lead');

  // 负责 AI 最后写的现状说在等你（问了你却没挂问题卡片），之后工人也没再动过：算等你
  if (statusAsksUser(t, Math.max(0, ...ws.map((w) => w.lastAt)))) return wait('user', `负责 AI 在等你回复：${one(t.statusText, 70)}`, t.statusAt!, `status:${t.statusAt}`);

  // 4. 在等条件（系统知道的 + 工人声明的）
  const pc = (w: TSWorker) => (w.machine ? `「${one(w.machine, 12)}」` : '电脑');
  for (const w of ws) {
    if (w.running && w.waiting) return wait('worker', `工人${q(w.title)}在等：${one(w.waiting.reason, 60)}，已等 {d}`, w.waiting.since, w.id);
    if (w.resWait) return wait('resource', `工人${q(w.title)}排队等资源：${one(w.resWait.reason, 60)}，已等 {d}`, w.resWait.since, w.id);
    if (w.resume) {
      const r = w.resume;
      const why = r.reason === 'quota' ? '额度用完被打断' : r.reason === 'api' ? '网络 / API 出错被打断' : '被电脑端重启打断';
      // 电脑不在线：真在等电脑上线，写明是哪台
      if (!w.online) return wait('machine', `等${pc(w)}上线：工人${q(w.title)}${why}，电脑连上后自动继续，已等 {d}`, r.since, w.id);
      if (w.blockedBy) return wait('resume', `工人${q(w.title)}${why}，等${one(w.blockedBy, 40)}后自动继续，已等 {d}`, r.since, w.id);
      if (r.reason === 'quota') return wait('resume', `工人${q(w.title)}额度用完，${r.at ? '{t} 自动继续' : '额度恢复后自动继续'}`, r.since, w.id, r.at);
      if (r.reason === 'api') return wait('resume', `工人${q(w.title)}网络 / API 出错，${r.at ? '{t} 自动重试' : '稍后自动重试'}`, r.since, w.id, r.at);
      // 电脑重启、已经重新连上、没东西挡着：系统几秒内就会让它接着做（不是死等）；过了时限还没续上算已停，催负责 AI 去看
      const due = r.at ?? r.since;
      if (now - due < cfg.followMs) return st('working', `电脑已重新上线，工人${q(w.title)}马上自动接着做`, r.since, { key: `resume:${w.id}` });
      return stop('unhandled', `工人${q(w.title)}被电脑端重启打断，电脑已重新上线，但 {d}没自动续上`, due, `${w.id}:resume`, due);
    }
    if (w.queued) {
      const since = w.finishedAt ?? w.lastAt;
      if (!w.online) return wait('machine', `等${pc(w)}上线：工人${q(w.title)}有活排着，它的电脑不在线，已等 {d}`, since, w.id);
      if (w.blockedBy) return wait('resource', `工人${q(w.title)}有活排着，等${one(w.blockedBy, 40)}，已等 {d}`, since, w.id);
      // 电脑在线、没东西挡着：马上就发出去（几分钟还没开始算已停）
      if (now - since < cfg.followMs) return st('working', `工人${q(w.title)}有活排着，马上开始`, since, { key: `queued:${w.id}` });
      return stop('unhandled', `工人${q(w.title)}有排着的消息，电脑在线，但 {d}没开始`, since, `${w.id}:queued`);
    }
    if (!w.running && w.waiting) return wait('worker', `工人${q(w.title)}在等：${one(w.waiting.reason, 60)}，已等 {d}`, w.waiting.since, w.id);
  }
  if (v.exec) return wait('merge', `等系统执行「${v.exec.label}」的结果，已等 {d}`, v.exec.since, v.exec.label);
  const hw = t.helpWait;
  if (hw?.machine) return wait('machine', `等电脑端${hw.machine.label}，已等 {d}`, hw.since, hw.inboxId);
  if (hw?.by) return wait('task', `等事项${q(v.helpBy ?? '别的事项')}帮忙：${one(hw.text, 40)}，已等 {d}`, hw.since, hw.inboxId);
  if (hw) return wait('help', `求助了，等秘书接手：${one(hw.text, 40)}，已等 {d}`, hw.since, hw.inboxId);
  if (!v.leadOnline) return wait('machine', '等电脑上线：能跑负责 AI 的电脑都不在线', v.lastRoundAt || t.updatedAt, 'lead');

  // 5. 工人的结果负责 AI 还没跟进：5 分钟内算在等负责 AI，过了算已停
  const fresh = ws.filter((w) => !w.running && w.finishedAt && w.finishedAt > v.lastRoundAt).sort((a, b) => b.finishedAt! - a.finishedAt!);
  const u = fresh.find((w) => w.outcome === 'failed') ?? fresh[0];
  if (u) {
    const at = u.finishedAt!;
    const o = u.outcome ?? 'ended';
    if (now - at < cfg.followMs) return wait('lead', `工人${q(u.title)} {t} ${VERB[o]}，等负责 AI 跟进`, at, u.id, at);
    if (o === 'failed') return stop('worker_failed', `工人${q(u.title)} {t} 出错，负责 AI 未收尾${u.outcomeText ? `：${one(u.outcomeText, 50)}` : ''}`, at, `${u.id}:${at}`, at);
    if (o === 'done') return stop('unfollowed', `工人${q(u.title)} {t} 做完，负责 AI 未收尾`, at, `${u.id}:${at}`, at);
    return stop('unhandled', `工人${q(u.title)} {t} ${VERB[o]}，负责 AI 未跟进`, at, `${u.id}:${at}`, at);
  }

  // 6. 工人都停了、负责 AI 跟进过了却没接着做（没派活、没问你、没标做完）
  const last = Math.max(v.lastRoundAt, ...ws.map((w) => w.lastAt), 0) || t.updatedAt;
  if (now - last < cfg.followMs) return wait('lead', '等负责 AI 下一步', last, String(last));
  // 最近一个结束的工人是出错的：算工人崩溃（负责 AI 看过但没处理）
  const lastW = ws.filter((w) => w.finishedAt).sort((a, b) => b.finishedAt! - a.finishedAt!)[0];
  if (lastW?.outcome === 'failed')
    return stop('worker_failed', `工人${q(lastW.title)} {t} 出错后，负责 AI {d}没接着处理${lastW.outcomeText ? `：${one(lastW.outcomeText, 50)}` : ''}`, last, `${lastW.id}:${lastW.finishedAt}`, lastW.finishedAt);
  if (v.lastRoundError) return stop('lead_idle', `负责 AI 上一轮出错（${one(v.lastRoundError, 40)}），之后{d}没有动作`, last, String(last));
  if (!ws.length) return stop('lead_idle', '负责 AI {d}没有动作，没派工人也没问你', last, String(last));
  return stop('lead_idle', '工人都停了，负责 AI {d}没接着做（没派活、没问你、也没标做完）', last, String(last));
}

/** 时长（和网页 board.js 的 span 一致） */
export function span(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时`;
  return `${Math.floor(m / 1440)} 天`;
}

/** 状态的一句话（{d} / {t} 换成文字；推送、给负责 AI 看时用） */
export function stateText(s: TaskBoardState, now: number, fmt: (at: number) => string): string {
  const d = span(now - s.since);
  // “已等 12 分钟”数字前留空格，“已等不到 1 分钟”不留（前面是英文时照留：“负责 AI 不到 1 分钟”）
  return s.text.replace(/ ?\{d\}/g, (m: string, i: number, all: string) => (m.startsWith(' ') && (/^\d/.test(d) || /[A-Za-z0-9]/.test(all[i - 1] ?? '')) ? ' ' : '') + d).replace(/\{t\}/g, s.at != null ? fmt(s.at) : '');
}

/** 要推送的已停：只有“工人做完但负责 AI 未收尾”和“工人崩溃”两种 */
export function pushWorthy(s: TaskBoardState | undefined): boolean {
  return s?.kind === 'stopped' && (s.reason === 'unfollowed' || s.reason === 'worker_failed');
}

/** 把一个工人会话的信息整理成 TSWorker（server.ts 用；单独放这里方便测） */
export function workerOutcome(s: { state: string; queuePaused?: boolean; pending?: { kind: string; text: string; sys?: string }; done?: unknown; waiting?: unknown }): WorkerOutcome {
  if (s.state === 'stopped' || s.queuePaused) return 'stopped';
  if (s.pending) {
    if (s.pending.kind === 'failed') return 'failed';
    if (s.pending.kind === 'blocked') return 'blocked';
    return 'asking';
  }
  if (s.state === 'error') return 'failed';
  if (s.waiting) return 'waiting';
  if (s.done) return 'done';
  return 'ended';
}

/** 时:分（推送里的 {t}） */
export function hhmm(at: number, tz: string): string {
  try {
    return new Date(at).toLocaleTimeString('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return new Date(at).toISOString().slice(11, 16);
  }
}

/**
 * 一轮结束时算数的那条状态声明（server.ts 的 onTurnEnd 用）：一般是这一轮最后一条 report。
 * 但工人一边轮询一边先声明了 waiting（“等内存，每 5 分钟查一次”）、之后又接着调用了工具，最后没再声明就停了
 * （比如工具被取消、显示“用户不想执行，停下等用户”，它就停下等你发话）：那条 waiting 已经过时，不算——
 * 否则看板一直按旧声明显示“在等条件，不用你管”，其实工人已经停了。过时的 waiting 当成没声明（没说清楚，交给负责 AI 跟进）。
 */
export function turnReport<E extends { kind: string; status?: unknown }>(turn: readonly E[]): E | undefined {
  let i = turn.length - 1;
  while (i >= 0 && turn[i].kind !== 'report') i--;
  if (i < 0) return undefined;
  const rep = turn[i];
  if (rep.status === 'waiting' && turn.slice(i + 1).some((e) => e.kind === 'tool')) return undefined;
  return rep;
}
