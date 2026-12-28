// 看板上每个在办事项（一事一会话）的状态：relay 按执行会话的事件实时算（纯函数），永远落到确定的一类：
//  - working 在干活：执行会话在跑且最近 10 分钟有真实动作（工具调用 / 输出）、Awen 在核对
//  - waiting 在等条件：写明等什么（等 Awen 看下一步 / 等你回答 / 等你关闭 / 等资源 / 等电脑上线 / 等自动继续 / 这一轮聊完 / 讨论方案中等你接着说 / 会话声明在等的事 / 等发布结果）
//  - stopped 已停（红色置顶）：会话在跑但 10 分钟没动作又没声明在等什么；会话被停止；执行会话不可用
//  - observing 观察中：旧事项留下的观察期（watch.ts）
// 没有新事件时状态也会按时间降级（server.ts 定时重算），{d} / {t} 由网页按现在的时间换成文字。
import type { TaskBoardState, TaskInfo, TaskStopReason, TaskWaitOn } from '../../shared/protocol';
import { isDismissedIdle } from './dismissed';
import { taskParked } from './secretary';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

/** 看板的时限 */
export const TASK_STATE = {
  /** 工人在跑但多久没有任何动作算已停（没声明在等什么时） */
  idleMs: num('TASK_STATE_IDLE_MS', num('STALL_WORKER_SILENT_MS', 10 * 60_000)),
  /** 排着的活 / 重启后自动继续：多久还没开始算已停 */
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
  switchWait?: TaskInfo['switchWait'];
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
  /** 在等决定的时间 */
  decisionSince?: number;
  /** 出错 / 卡住时的说明 */
  outcomeText?: string;
  /** Awen 自己起的事项里问的，还归她定（starter.ts） */
  held?: boolean;
  /** 停下没声明状态（待处理是“没说清楚”）：Awen 看管的事项算等 Awen，不算等你（unclear.ts） */
  unclear?: boolean;
  /** 被打断、系统会自动继续（额度 / 网络 API 出错 / 电脑重启）：什么时候继续 */
  resume?: { reason: 'quota' | 'api' | 'restart'; at?: number; since: number };
  /** 等资源（内存快耗尽）排队，资源够了系统自动开始 */
  resWait?: { reason: string; since: number; cap?: true };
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
  /** 系统正在执行的合并 / 推送 / 部署 */
  exec?: { label: string; since: number };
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

/** 看板分组（网页 board.js 的 groupOf 一样的分法；改这里也要改那里，board.test.ts 核对两边一致） */
export type BoardGroup = 'stopped' | 'ask' | 'running' | 'waiting' | 'observing';
export function boardGroup(b: TaskBoardState | undefined): BoardGroup | undefined {
  if (!b) return undefined;
  if (b.kind === 'stopped') return 'stopped';
  if (b.kind === 'working') return 'running';
  if (b.kind === 'observing') return 'observing';
  if (b.on === 'user') return 'ask';
  return 'waiting';
}
export const BOARD_GROUP_LABEL: Record<BoardGroup, string> = { stopped: '已停', ask: '等你', running: '在干活', waiting: '在等', observing: '观察中' };

/** 事项现在的状态（关了的、旧流程的事项不在看板上 → undefined） */
export function deriveTaskState(v: TSView, cfg: TaskStateCfg = TASK_STATE): TaskBoardState | undefined {
  const { now, task: t } = v;
  if (t.status === 'closed' || !t.direct) return undefined;

  if (t.takenOver) return wait('parked', `已由 ${t.takenOver.no ? `#${t.takenOver.no} ` : ''}「${one(t.takenOver.title, 24)}」接手`, t.takenOver.at, 'taken');
  if (t.pauseState) return wait('parked', '已暂停，等用户恢复', t.pauseState.at, 'pause');
  if (t.blockedOn && !t.awaiting && !t.confirm && !v.workers.some(w => w.running))
    return wait('parked', t.blockedOn.reason, t.blockedOn.at, 'evidence');
  // 1. 球在你那边
  if (taskParked(t)) return wait('parked', '你说先放着', t.parked!.at, String(t.parked!.since));
  if (t.confirm) return wait('user', `要你确认${CONFIRM_LABEL[t.confirm.action] ?? t.confirm.action}：${one(t.confirm.brief || t.confirm.text, 60)}`, t.confirm.at, t.confirm.id);
  if (t.awaiting) return wait('user', one(t.awaiting.brief || t.awaiting.text, 80), t.awaiting.since, `${t.awaiting.id ?? ''}:${t.awaiting.since}`);
  const modelWait = t.switchWait ?? v.workers.find(w => w.switchWait?.backup)?.switchWait ??
    (!v.workers.some(w => w.running) ? v.workers.find(w => w.switchWait)?.switchWait : undefined);
  if (modelWait) {
    const actor = '事项';
    return wait(modelWait.backup ? 'user' : 'parked', actor + (modelWait.backup ? '等你选择接手模型' : '等待首选模型恢复'), modelWait.since, modelWait.id);
  }
  if (v.observe) return st('observing', one(v.observe.text, 80), v.observe.since, { key: String(v.observe.since) });

  const ws = v.workers;
  // 2. 工人在跑但很久没有任何动作、也没声明在等什么：已停
  const hung = ws.filter((w) => w.running && !w.waiting && now - w.lastAt >= cfg.idleMs).sort((a, b) => a.lastAt - b.lastAt)[0];
  if (hung) return stop('idle', `事项${q(hung.title)}在跑，但 {d}没有任何动作，也没声明在等什么`, hung.lastAt, hung.id);

  // 3. 在干活
  const active = ws.filter((w) => w.running && !w.waiting);
  if (active.length) {
    const last = Math.max(...active.map((w) => w.lastAt));
    const who = active.length === 1 ? `事项${q(active[0].title)}在干活` : `${active.length} 个会话在干活`;
    return st('working', `${who}，{d}前有动作`, last, { key: active.map((w) => w.id).join(',') });
  }

  // 4. 在等条件（系统知道的 + 工人声明的）
  const pc = (w: TSWorker) => (w.machine ? `「${one(w.machine, 12)}」` : '电脑');
  for (const w of ws) {
    if (w.running && w.waiting) return wait('worker', `事项${q(w.title)}在等：${one(w.waiting.reason, 60)}，已等 {d}`, w.waiting.since, w.id);
    if (w.resWait?.cap) return wait('resource', `事项${q(w.title)}排队等 Claude 空位：${one(w.resWait.reason, 60)}，已等 {d}`, w.resWait.since, w.id);
    if (w.resWait) return wait('resource', `事项${q(w.title)}排队等资源：${one(w.resWait.reason, 60)}，已等 {d}`, w.resWait.since, w.id);
    if (w.resume) {
      const r = w.resume;
      const why = r.reason === 'quota' ? '额度用完被打断' : r.reason === 'api' ? '网络 / API 出错被打断' : '被电脑端重启打断';
      // 电脑不在线：真在等电脑上线，写明是哪台
      if (!w.online) return wait('machine', `等${pc(w)}上线：事项${q(w.title)}${why}，电脑连上后自动继续，已等 {d}`, r.since, w.id);
      if (w.blockedBy) return wait('resume', `事项${q(w.title)}${why}，等${one(w.blockedBy, 40)}后自动继续，已等 {d}`, r.since, w.id);
      if (r.reason === 'quota') return wait('resume', `事项${q(w.title)}额度用完，${r.at ? '{t} 自动继续' : '额度恢复后自动继续'}`, r.since, w.id, r.at);
      if (r.reason === 'api') return wait('resume', `事项${q(w.title)}网络 / API 出错，${r.at ? '{t} 自动重试' : '稍后自动重试'}`, r.since, w.id, r.at);
      // 电脑重启、已经重新连上、没东西挡着：系统几秒内就会让它接着做（不是死等）；过了时限还没续上算已停
      const due = r.at ?? r.since;
      if (now - due < cfg.followMs) return st('working', `电脑已重新上线，事项${q(w.title)}马上自动接着做`, r.since, { key: `resume:${w.id}` });
      return stop('unhandled', `事项${q(w.title)}被电脑端重启打断，电脑已重新上线，但 {d}没自动续上`, due, `${w.id}:resume`, due);
    }
    if (w.queued) {
      const since = w.finishedAt ?? w.lastAt;
      if (!w.online) return wait('machine', `等${pc(w)}上线：事项${q(w.title)}有活排着，它的电脑不在线，已等 {d}`, since, w.id);
      if (w.blockedBy) return wait('resource', `事项${q(w.title)}有活排着，等${one(w.blockedBy, 40)}，已等 {d}`, since, w.id);
      // 电脑在线、没东西挡着：马上就发出去（几分钟还没开始算已停）
      if (now - since < cfg.followMs) return st('working', `事项${q(w.title)}有活排着，马上开始`, since, { key: `queued:${w.id}` });
      return stop('unhandled', `事项${q(w.title)}有排着的消息，电脑在线，但 {d}没开始`, since, `${w.id}:queued`);
    }
    if (!w.running && w.waiting) return wait('worker', `事项${q(w.title)}在等：${one(w.waiting.reason, 60)}，已等 {d}`, w.waiting.since, w.id);
  }
  if (v.exec) return wait('merge', `等系统执行「${v.exec.label}」的结果，已等 {d}`, v.exec.since, v.exec.label);
  if (t.workLog?.review && t.workLog.review.generation === t.generation)
    return st('working', 'Awen 正在核对约定', t.workLog.review.at, { key: 'review:' + t.workLog.review.seq });
    const w = ws[0];
    if (!w) return stop('idle', '事项会话不可用', t.updatedAt, t.id);
    const plan = t.workLog?.delivery?.phase === 'plan' || !!t.discussing;
    // 执行 AI 停下没说清楚：Awen 看管的球在她手里（她判断要不要找你，真要你处理的她用 ask_user 登记）；讨论方案中 / 没有终点的等你接着说
    if (w.unclear) {
      if (t.handoff && !plan)
        return wait('awen', t.statusText?.startsWith('Awen 在看') ? t.statusText : '等 Awen 看下一步：这一轮停下没说清楚结果', w.finishedAt ?? w.lastAt, w.id);
      return wait('next', `${plan ? '讨论中，等你接着说' : '等你接着说'}：${one(w.outcomeText || '这一轮没有说明结果', 60)}`, w.lastAt, w.id);
    }
    if (w.held) return wait('awen', `等 Awen 定：${one(w.outcomeText || '', 60)}`, w.decisionSince ?? w.finishedAt ?? w.lastAt, w.id);
    if (w.outcomeText) return wait('user', one(w.outcomeText, 80), w.decisionSince ?? w.lastAt, w.id);
    if (w.outcome === 'stopped') return stop('idle', '已停止', w.lastAt, w.id);
    if (t.workLog?.dismissed && isDismissedIdle(t, { state: w.running ? 'running' : 'idle', queued: w.queued ? [1] : undefined, finishedAt: w.finishedAt }))
      return wait('parked', '已划掉待处理，等你接着说', t.workLog.dismissed.at, `dismissed:${t.workLog.dismissed.at}`);
    // 执行 AI 停了、不在等你也不在等条件：Awen 看管的事项球在 Awen 手里（事项 254，见 ball.ts）。
    // 从执行 AI 停下算起（她每看一次会往会话里记一笔，不能因此把“停了多久”重新算）
    // 讨论方案期间、普通对话（没有终点）：这一轮聊完就是等你接着说，Awen 不推
    // 给网页的事项（tasks.view）去掉了 workLog，讨论中看 discussing
    if (t.handoff && !plan && (w.outcome === 'done' || w.outcome === 'ended'))
      return wait('awen', t.statusText?.startsWith('Awen 在看') ? t.statusText : `等 Awen 看下一步：${one(t.statusText || '这一轮做完了', 60)}`, w.finishedAt ?? w.lastAt, w.id);
    const talk = plan ? '讨论中，等你接着说' : '这一轮做完了，可以接着说';
    return wait('next', w.outcome === 'done' || t.handoff ? `${talk}：${one(t.statusText || '本轮已完成', 60)}` : '等你接着说', w.lastAt, w.id);
}

/** 时长（和网页 board.js 的 span 一致） */
export function span(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return `${m} 分钟`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时`;
  return `${Math.floor(m / 1440)} 天`;
}

/** 状态的一句话（{d} / {t} 换成文字；推送、给秘书看时用） */
export function stateText(s: TaskBoardState, now: number, fmt: (at: number) => string): string {
  const d = span(now - s.since);
  // “已等 12 分钟”数字前留空格，“已等不到 1 分钟”不留（前面是英文时照留：“负责 AI 不到 1 分钟”）
  return s.text.replace(/ ?\{d\}/g, (m: string, i: number, all: string) => (m.startsWith(' ') && (/^\d/.test(d) || /[A-Za-z0-9]/.test(all[i - 1] ?? '')) ? ' ' : '') + d).replace(/\{t\}/g, s.at != null ? fmt(s.at) : '');
}

/** 要推送的已停：只有“工人做完但没人收尾”和“工人崩溃”两种（旧流程的分类，现在的事项不会落到这两种） */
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
 * 否则看板一直按旧声明显示“在等条件，不用你管”，其实工人已经停了。过时的 waiting 当成没声明（没说清楚）。
 */
export function turnReport<E extends { kind: string; status?: unknown }>(turn: readonly E[]): E | undefined {
  let i = turn.length - 1;
  while (i >= 0 && turn[i].kind !== 'report') i--;
  if (i < 0) return undefined;
  const rep = turn[i];
  if (rep.status === 'waiting' && turn.slice(i + 1).some((e) => e.kind === 'tool')) return undefined;
  return rep;
}
