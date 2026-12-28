// Awen 是经理：事项一开就由她看管（12-21 起不再区分接不接手），从这里到终点由她负责（设计见 docs/manager.md）。
// 这里是不依赖 server 状态的规则；server.ts 负责在这些时机叫醒 Awen、执行她的决定：
//   看管：开事项就按项目默认终点记下（普通对话、别人授权的型号除外）；用户点了“先讨论方案”时她不推进，等用户说开始实施。
//   推进：一轮结束还没到终点、执行会话停下来问、卡住、说做完了 → 叫醒 Awen 判断：接着做 / 问用户 / 已到终点 / 不动。
//   验收：终点是上线或合进主分支的，由系统核对提交和线上版本；其他终点由 Awen 对照记录判断。
// 边界由代码卡：讨论方案期间不推；Awen 只能把话发给执行会话（不带授权，推不了主分支），不能改目标；
// 推多少次算多、多久回头看，照用户的规矩由她自己定（代码只留一个防失控的上限）；用户一开口，Awen 之前的推动作废。
import { parseWatch } from './taskwatch';
import crypto from 'node:crypto';
import type { Coordination, Delivery, Endpoint, Handoff, SessionEvent, TaskInfo } from '../../shared/protocol';
import { ENDPOINT_TEXT } from './ruledoc';
import { cleanSpec, type AwenUserAskSpec } from './awenasks';
import { cleanSpawns, type SpawnSpec } from './managertasks';
import { cleanEditSpec, type TaskEditSpec } from './taskedit';
import { managerAction } from './manageraction';
import { cleanMin } from './askwake';
import { HELD_NOTE, holdForAwen, isUserTalkEvent, starterFact, userParticipatedInTask } from './starter';
import { isDiscussingTask } from './discuss';

export const MANAGER = {
  /** 防失控（不是规矩）：从你上次开口起推了这么多次就停下来找你。推几次算多由她照你的规矩判断 */
  maxTotal: 20,
  /** Awen 负责的事在等条件（等构建、等审核、额度）超过这么久：回头看一次（和 Orca 一样，一段等待只看一次） */
  checkBackMs: 3 * 86400_000,
  /** 一次判断最多等多久 */
  timeoutMs: 60_000,
  /** 巡查（你 12-17 定的）：每隔多久把 Awen 负责的在办事项过一遍（多久回头看由她自己定，look_again_min） */
  patrolMs: Number(process.env.AWEN_PATROL_MS) || 5 * 60_000,
  /** 刚停下的先留给系统自己恢复（断网重试之类），停了这么久还没动才叫她（防抖，不是规矩） */
  patrolStoppedMs: Number(process.env.AWEN_PATROL_STOPPED_MS) || 5 * 60_000,
  /** 刚变的状态先留给这一轮结束时的判断，过了这么久巡查才看（避免两边同时叫她） */
  patrolFreshMs: Number(process.env.AWEN_PATROL_FRESH_MS) || 60_000,
  /** look_again_min 的一分钟（测试里调短） */
  minuteMs: Number(process.env.AWEN_MINUTE_MS) || 60_000,
};

export function handoffOf(endpoint: Endpoint, by: Handoff['by'], note?: string, at = Date.now()): Handoff {
  const extra = String(note ?? '').trim().slice(0, 120);
  return { endpoint, by, at, text: extra && !ENDPOINT_TEXT[endpoint].includes(extra) ? `${ENDPOINT_TEXT[endpoint]}（${extra}）` : ENDPOINT_TEXT[endpoint] };
}

/** 事项里那一行 */
export function handoffLine(h: Handoff, changed = false) {
  return (changed ? '终点改为：' : '终点：') + h.text;
}

/** 终点对应的发布约定：合并、部署都由执行 AI 照项目的规矩做（2026-12-17 起系统不再替做），Awen 对照证据验收；只在本地的不发布 */
export function deliveryFor(endpoint: Endpoint): Delivery {
  return endpoint === 'local' ? { phase: 'local', noPublish: true } : { phase: 'local' };
}

/** 叫醒 Awen 的原因 */
export type WakeKind = 'stopped' | 'claimed' | 'leftover' | 'decision' | 'blocked' | 'ask' | 'owed' | 'talk';

const WAKE_TEXT: Record<WakeKind, string> = {
  stopped: '执行会话这一轮结束了，但还没到终点',
  claimed: '执行会话说整件事做完了，请对照终点验收',
  leftover: '你判断到终点了，但系统核对出执行会话的分支上还留着没合并 / 没提交的改动（见 detail），事项还没收尾。done 就照样收尾、改动只留在它的分支上；continue 让它接着办；ask 问用户',
  decision: '执行会话停下来问了一个问题',
  blocked: '执行会话说卡住了',
  ask: '执行会话跑到一半把一件事交给你（ask 是它交来的原样，它还在接着干）',
  owed: '', // 原因由 pageasks.ts 写
  talk: '', // 原因由 pagereview.ts 写
};

export interface ManagerLine { seq: number; who: string; text: string }

/** 给 Awen 看的材料：终点、你的规矩、最近的对话（不读文件和命令输出）。 */
export function managerInput(events: SessionEvent[], o: {
  task: Pick<TaskInfo, 'title' | 'goal' | 'handoff' | 'initiator' | 'starter' | 'discussing' | 'workLog' | 'reopened'>; kind: WakeKind; rules: string; question?: { text: string; options?: string[] };
  pushes: number;
  /** 从用户上次开口起一共推了几次 */
  total?: number;
  /** 这次叫醒她的具体情况（发布卡在哪、巡查看到什么、执行 AI 这轮的总结） */
  detail?: string;
  /** Awen 在这个事项上的账（见 ledger.ts） */
  ledger?: string[];
  /** 系统知道的事实：电脑端进程什么时候起的、跑的哪个提交，线上版本 */
  facts?: string[];
  /** 执行会话交给她的那一件（ask_awen，见 awenasks.ts） */
  ask?: Record<string, unknown>;
  /** 用户本人最新一句、还没让事项改过的原话（edit_task 只能照它改；执行 AI 的汇报不算） */
  userJustSaid?: string;
  /** 这个事项挂在“待你处理”里的（她可以撤掉、更新） */
  asks?: string[];
  /** 用户在事项页说的、执行 AI 只动手没回的（pageasks.ts）：why 接在叫醒的原因后面 */
  page?: { why: string; owed: string[]; did: string[] };
  /** 用户刚在事项页说的（pagereview.ts）：叫醒的原因、他的话、他别的在办事项 */
  talk?: { why: string; justSaid: string[]; others: string[] };
  /** 这个事项里他在事项页说过的话（验收、交差时带上） */
  saidInTask?: string[];
  /** Awen 自起事项里用户本人是否已直接参与对话 */
  userJoined?: boolean;
}) {
  const lines: ManagerLine[] = [];
  for (const e of events) {
    let who: string, text: string;
    if (e.kind === 'user') {
      if (e.coordination || e.source === 'supervisor') { who = 'Awen'; text = e.text; }
      else if (e.source === 'delegate') { who = '发起人'; text = e.text; }
      else if (e.source && !['user', 'secretary', 'share', 'ask-answer', 'supervisor-button'].includes(e.source)) continue;
      else { who = '用户'; text = e.text.split('\n\n📎 附件：')[0]; }
    } else if (e.kind === 'text') { who = '执行 AI'; text = e.text; }
    else if (e.kind === 'report') { who = '执行 AI 汇报'; text = [e.status, e.text, e.tests && '测试：' + e.tests, e.commit && '提交：' + e.commit].filter(Boolean).join(' · '); }
    else if (e.kind === 'deliver') { who = '交付'; text = e.items.map(it => [it.title || it.name, it.caption].filter(Boolean).join(' ')).join('；'); }
    else if (e.kind === 'git') { who = '版本记录'; text = e.text; }
    else if (e.kind === 'notice' && e.handoff) { who = '系统'; text = handoffLine(e.handoff); }
    else continue;
    text = text.trim();
    if (text) lines.push({ seq: e.seq, who, text: text.length > 1600 ? text.slice(0, 800) + '…（截短）…' + text.slice(-800) : text });
  }
  // 同一段输出经流式分段和最终回报重复落盘时，只保留相邻的最后一份。用户原话不合并。
  const recent = lines.slice(-30).filter((line, i, list) =>
    line.who !== '执行 AI' || line.who !== list[i + 1]?.who || line.text !== list[i + 1]?.text);
  const earlier = lines.slice(0, -30).filter(l => l.who === '用户' || l.who === '发起人').slice(-8);
  const userJoined = o.userJoined ?? userParticipatedInTask(o.task, events.some(isUserTalkEvent));
  const heldByAwen = holdForAwen(o.task, {}, userJoined);
  return {
    why: [WAKE_TEXT[o.kind], o.page?.why, o.talk?.why].filter(Boolean).join('。另外：'),
    ...(o.page ? { owed: o.page.owed, did: o.page.did } : {}),
    ...(o.talk ? { ...(o.talk.justSaid.length ? { justSaid: o.talk.justSaid } : {}), ...(o.talk.others.length ? { others: o.talk.others } : {}) } : {}),
    ...(o.saidInTask?.length ? { userSaidInTask: o.saidInTask } : {}),
    ...(o.kind==='claimed'||o.kind==='leftover'?{evidence:deliveryEvidence(events,o.task)}:{}),
    ...(o.detail?.trim() && !recent.some(l => l.who === '执行 AI' && l.text === o.detail?.trim()) ? { detail: o.detail.trim().slice(0, 600) } : {}),
    ...(o.ledger?.length ? { ledger: o.ledger } : {}),
    ...(o.facts?.length ? { facts: o.facts } : {}),
    title: o.task.title,
    ...(o.task.goal ? { goal: o.task.goal } : {}),
    ...(o.task.starter ? { startedBy: starterFact(o.task.starter, userJoined) + (heldByAwen ? HELD_NOTE : '') } : {}),
    ...(o.task.initiator ? { initiator: o.task.initiator.name } : {}),
    ...(isDiscussingTask(o.task) ? { discussing: true } : {}),
    endpoint: o.task.handoff?.text,
    ...(o.question ? { question: o.question } : {}),
    ...(o.ask ? { ask: o.ask } : {}),
    ...(o.asks?.length ? { pendingAsks: o.asks } : {}),
    ...(o.userJustSaid?.trim() ? { userJustSaid: o.userJustSaid.trim().slice(0, 1500) } : {}),
    ...(o.pushes ? { pushedBefore: o.pushes } : {}),
    ...(o.total ? { pushedTotal: o.total } : {}),
    rules: o.rules,
    history: [...earlier, ...recent],
  };
}

/** 每种决定都可以顺带：在事项里说一句（say）、来聊天里告诉你（tell）、定个时间回头再看（lookAgainMin） */
export type ManagerExtras = {
  /** ask 问的是通过代表发起这个事项的人，不是用户 */
  toInitiator?: true;
  say?: string; tell?: string; lookAgainMin?: number;
  /** 挂进“待你处理”的一件（awenasks.ts 的 userAskFrom） */
  userAsk?: AwenUserAskSpec;
  /** 撤掉“待你处理”里的几件（id） */
  resolveAsks?: string[];
  /** 另开的事项（managertasks.ts） */
  createTasks?: SpawnSpec[];
  /** 要聊天里的她用工具办的事（awentodo.ts） */
  toAwen?: string;
  /** 要把这个事项关掉（用户说停掉 / 被别的事项接手，closedue.ts）；takenBy 被哪个接手 */
  close?: { reason: string; takenBy?: string };
  /** 照用户本人原话改事项的标题 / 目标 / 终点（taskedit.ts；系统核对有新的原话才改） */
  editTask?: TaskEditSpec;
  /** 替用户定了的那件，写给他看的几句（mine.ts） */
  forUser?: ForUser;
  /** 这是哪一类事（together.ts） */
  cls?: string;
  /** 卡片过这么多分钟还没处理就叫醒她；byRule：照抄的那条规矩（askwake.ts） */
  wakeAfterMin?: number; byRule?: string };
export interface ForUser { did: string; why?: string; option?: string }
export type ManagerDecision = ManagerExtras & (
  | { action: 'continue'; text: string; reason: string }
  | { action: 'ask'; question: string; options?: string[]; recommended?: string; effects?: string[]; reason: string }
  | { action: 'done'; reason: string; quiet?: boolean; watch?: import('../../shared/wake').CloseWatch }
  | { action: 'restart_agent'; reason: string }
  | { action: 'none'; reason?: string });

const str = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : '';


/** Awen 的回答只认这几种，其余一律当作不动 */
export function parseDecision(raw: string): ManagerDecision {
  const d = parseAction(raw);
  const a = lastJson(raw);
  if (!a) return d;
  const say = str(a.say, 300), tell = str(a.tell, 500);
  const n = Number(a.look_again_min);
  const lookAgainMin = Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.round(n), 5), 7 * 24 * 60) : undefined;
  const userAsk = cleanSpec(a.user_ask);
  const resolveAsks = Array.isArray(a.resolve_asks) ? a.resolve_asks.map(x => str(x, 80)).filter(Boolean).slice(0, 10) : [];
  const createTasks = cleanSpawns(a.create_tasks, a.create_task);
  const toAwen = str(a.to_awen, 300);
  const editTask = cleanEditSpec(a.edit_task);
  const c = a.close && typeof a.close === 'object' ? a.close as Record<string, unknown> : undefined;
  const takenBy = str(String(c?.taken_by ?? ''), 80);
  const close = c || a.close === true ? { reason: str(c?.reason, 240) || str(a.reason, 240), ...(takenBy ? { takenBy } : {}) } : undefined;
  const fu = a.for_user && typeof a.for_user === 'object' ? a.for_user as Record<string, unknown> : {};
  const did = str(fu.did, 80), why = str(fu.why, 120), option = str(fu.option, 40);
  const wakeAfterMin = cleanMin(a.wake_after_min), byRule = str(a.rule, 400);
  const forUser: ForUser | undefined = did ? { did, ...(why ? { why } : {}), ...(option ? { option } : {}) } : undefined;
  return { ...d, ...(d.action === 'ask' && a.to === 'initiator' ? { toInitiator: true as const } : {}), ...(toAwen ? { toAwen } : {}), ...(close ? { close } : {}), ...(editTask ? { editTask } : {}), ...(forUser ? { forUser } : {}), ...(str(a.class, 40) ? { cls: str(a.class, 40) } : {}), ...(say ? { say } : {}), ...(tell ? { tell } : {}), ...(lookAgainMin ? { lookAgainMin } : {}), ...(wakeAfterMin ? { wakeAfterMin } : {}), ...(byRule ? { byRule } : {}),
    ...(userAsk ? { userAsk } : {}), ...(resolveAsks.length ? { resolveAsks } : {}), ...(createTasks.length ? { createTasks } : {}) };
}
/** 她回的是能认的决定吗（是 JSON、写了认识的 action） */
export const knownDecision = (raw: string): boolean => !!managerAction(lastJson(raw));

function lastJson(raw: string): Record<string, unknown> | undefined {
  try {
    const s = String(raw ?? '').trim();
    const a = JSON.parse(s.startsWith('{') ? s : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    return a && typeof a === 'object' ? a : undefined;
  } catch { return undefined; }
}
function parseAction(raw: string): ManagerDecision {
  let a: Record<string, unknown>;
  try {
    const s = String(raw ?? '').trim();
    const json = s.startsWith('{') ? s : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1);
    a = JSON.parse(json);
  } catch { return { action: 'none' }; }
  if (!a || typeof a !== 'object') return { action: 'none' };
  const reason = str(a.reason, 240);
  const action = managerAction(a);
  if (action === 'continue') {
    const text = str(a.text, 1500);
    return text ? { action: 'continue', text, reason } : { action: 'none' };
  }
  if (action === 'ask') {
    // 找你时一行问题（140 字内）+ 2~4 个选项 + 标出推荐哪个（和 Orca 的 bot 一样）；要你线下动手的是 1 个按钮
    const question = str(String(a.question ?? '').replace(/\s*\n\s*/g, ' '), 140);
    const raw = Array.isArray(a.options) ? a.options.map(o => str(o, 40)) : [];
    const options = raw.filter(Boolean).slice(0, 4);
    const effects = Array.isArray(a.effects) ? a.effects.map(o => str(o, 160)) : [];
    // 推荐：按原始序号取（过滤空选项前），也认直接写选项原文
    const idx = typeof a.recommended === 'number' ? a.recommended : /^\d+$/.test(String(a.recommended ?? '')) ? Number(a.recommended) : -1;
    const pick = idx >= 0 ? raw[idx] : str(a.recommended, 40);
    const r = options.find(o => o === pick);
    // 一个选项：要用户本人动手后点的按钮（“我已解锁”）
    const rec = r ?? (options.length === 1 ? options[0] : undefined);
    return question ? { action: 'ask', question, ...(options.length ? { options, ...(rec ? { recommended: rec } : {}) } : {}), ...(effects.length && effects.length === options.length && effects.every(Boolean) ? { effects } : {}), reason } : { action: 'none' };
  }
  if (action === 'done') {
    const watch = parseWatch(a.watch);
    return { action: 'done', reason, ...(watch ? { watch } : {}), ...(a.quiet === true ? { quiet: true } : {}) };
  }
  if (action === 'restart_agent') return { action: 'restart_agent', reason };
  return { action: 'none', ...(reason ? { reason } : {}) };
}

/** 改文件的工具（Claude Code 和 Codex 的） */
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|file_change)$/i;

/**
 * 进展指纹：只看实打实的进展——改了几处文件、提交、交付、最后汇报的状态和提交。
 * 不看汇报的文字：换个说法再问一遍不算进展（不然推进次数会被刷掉，一直推下去）。
 */
export function progressKey(events: SessionEvent[]) {
  const edits = events.filter(e => e.kind === 'tool' && EDIT_TOOLS.test(e.name)).length;
  const sig = [edits, ...events.filter(e => e.kind === 'report' || e.kind === 'deliver' || e.kind === 'git').slice(-3)
    .map(e => e.kind === 'report' ? [e.status, e.commit ?? '', e.goalDone ? 1 : 0].join('|') : e.kind === 'deliver' ? e.items.map(i => i.id).join(',') : e.kind === 'git' ? e.text : '')].join('#');
  return crypto.createHash('sha1').update(sig).digest('hex').slice(0, 12);
}

/** 同一个状态上已经推了几次（状态变了从 0 算） */
export function pushCount(prev: { key?: string; pushes: number } | undefined, key: string) {
  return prev?.key === key ? prev.pushes : 0;
}

/** 从你上次开口起一共推了几次 */
export function pushTotal(prev: { total?: number } | undefined) {
  return prev?.total ?? 0;
}

/** 发给执行会话的话（不带授权：推不了主分支、不能代替用户答应新范围） */
export function pushText(d: Extract<ManagerDecision, { action: 'continue' }>, h: Handoff) {
  return `${d.text}\n\n（Awen 负责这件事到终点：${h.text}。合并、部署照这个项目的规矩做；要用户定的事用 needs_decision 说明。）`;
}

export function coordinationOf(d: Extract<ManagerDecision, { action: 'continue' }>, basis: ManagerLine | undefined, userSeq: number): Coordination {
  return {
    action: 'Awen 推进',
    reason: d.reason || '还没到终点，接着做',
    basis: { seq: basis?.seq ?? 0, ts: Date.now(), who: basis?.who ?? '执行 AI', text: (basis?.text ?? '').slice(0, 600) },
    userSeq,
  };
}

// 独立列出本次交付的事实，不把上一段的提交或文案当成本次凭据。
export function deliveryEvidence(events:SessionEvent[],task:Partial<TaskInfo>) {
  const since=task.reopened?.at??task.createdAt??0;
  const current=events.filter(e=>e.ts>=since);
  const reports=current.filter(e=>e.kind==='report');
  return {
    endpoint:task.handoff?.endpoint,
    verified:task.workLog?.delivery?.phase==='verified'?task.workLog.delivery.commit:null,
    commits:reports.flatMap(r=>r.commit?[r.commit]:[]).slice(-3),
    tests:reports.flatMap(r=>r.tests?[r.tests.slice(0,600)]:[]).slice(-2),
    files:current.flatMap(e=>e.kind==='deliver'?e.items.map(i=>({id:i.id,name:i.name})):[]).slice(-8),
    versions:current.flatMap(e=>e.kind==='git'?[e.text.slice(0,300)]:[]).slice(-3)
  };
}
