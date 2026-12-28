// 事项：一件跨多个会话、可能持续几天的事。每个账号一个文件 DATA_DIR/tasks/<账号 id>.json（0600）。
// 新事项直接绑定执行会话（direct），旧事项仍由负责 AI 处理（leadId）；旧的计划、步骤、批准已经去掉，旧计划整理成只读的 legacy。
// 一个会话最多属于一个事项：归到新事项时自动从原来的事项里移出。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { TaskInfo, TaskLegacy, TaskStatus } from '../../shared/protocol';

export const TASK_STATUSES: TaskStatus[] = ['planned', 'in_progress', 'closed'];

/** 谁关的事项：done 你一键关闭“做完了”的 / user 你直接关的 / lead 负责 AI / secretary 秘书 / watch 观察期到期没复发、系统自动关的 */
export type TaskCloser = 'done' | 'user' | 'lead' | 'secretary' | 'watch';

/**
 * 旧版存下的字段（计划、批准、进展……）：新代码不再用，迁移时整理进 legacy，文件里先保留原样（回滚到旧版时旧代码还能读），
 * 发给网页、AI 的时候去掉（见 TaskStore.view）
 */
const OLD_FIELDS = ['plan', 'approvedAt', 'approvedVia', 'paused', 'autoUsed', 'proposal', 'relays', 'progress', 'nextStep', 'blocker', 'notesBy', 'notesSource', 'notesAt'] as const;

/** 从旧字段整理出只读的旧计划；没有旧内容就是 undefined */
export function legacyOf(raw: Record<string, any>): TaskLegacy | undefined {
  const steps = Array.isArray(raw.plan?.steps)
    ? raw.plan.steps.map((x: any) => ({
        title: oneLine(x?.title, 80) || '（没有标题）',
        state: String(x?.status ?? 'pending'),
        ...(x?.projectId ? { projectId: String(x.projectId) } : {}),
        ...(x?.sessionId ? { sessionId: String(x.sessionId) } : {}),
        ...(x?.note ? { note: oneLine(x.note, 300) } : {}),
      }))
    : [];
  const text = (k: string) => (typeof raw[k] === 'string' && raw[k].trim() ? multiLine(raw[k], 600) : undefined);
  const l: TaskLegacy = {
    steps,
    ...(typeof raw.approvedAt === 'number' ? { approvedAt: raw.approvedAt } : {}),
    ...(text('progress') ? { progress: text('progress') } : {}),
    ...(text('nextStep') ? { nextStep: text('nextStep') } : {}),
    ...(text('blocker') ? { blocker: text('blocker') } : {}),
  };
  return steps.length || l.progress || l.nextStep || l.blocker ? l : undefined;
}

/** 曾用名最多留几个 */
export const PREV_TITLES_MAX = 10;

/**
 * 改标题后的曾用名：把改之前的旧标题放到最前面；去重（不分大小写、忽略首尾空白），去掉和新标题一样的，最多 PREV_TITLES_MAX 个。
 * 标题没变就原样返回（整理过的）；整理完是空的返回 undefined
 */
export function nextPrevTitles(prev: unknown, oldTitle: string, newTitle: string): string[] | undefined {
  const key = (x: string) => x.trim().toLowerCase();
  const list = [...(oldTitle !== newTitle ? [oldTitle] : []), ...(Array.isArray(prev) ? prev : [])]
    .filter((x): x is string => typeof x === 'string')
    .map((x) => oneLine(x, 80))
    .filter(Boolean);
  const seen = new Set([key(newTitle)]);
  const out = list.filter((x) => !seen.has(key(x)) && !!seen.add(key(x))).slice(0, PREV_TITLES_MAX);
  return out.length ? out : undefined;
}

/** 每个账号最多多少个没关闭的事项（关掉的不占名额） */
export const TASKS_MAX = 500;
/** 一个事项最多关联多少个会话 */
export const TASK_SESSIONS_MAX = 50;

const safeId = (acc: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
  return acc;
};

/**
 * 用户说的事项编号：“12”“#12”“12号”“事项12”“12 号事项”“No.12”→ 12；不是编号写法就是 undefined。
 * 秘书 / 负责 AI 的工具里 taskId 也可以直接写编号（见 TaskStore.find）
 */
export function parseTaskNo(ref: unknown): number | undefined {
  const m = /^\s*(?:事项\s*)?(?:#|＃|No\.?\s*|编号\s*)?(\d{1,6})\s*(?:号)?\s*(?:事项)?\s*$/i.exec(String(ref ?? ''));
  if (!m) return undefined;
  const n = Number(m[1]);
  return n > 0 ? n : undefined;
}

/** 单行文字：去掉控制字符、合并空白 */
export const oneLine = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
/** 多行文字：统一换行、去掉控制字符 */
export const multiLine = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);

export class TaskStore {
  private dir: string;
  private cache = new Map<string, TaskInfo[]>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'tasks');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.json`);
  }

  /** 发过的最大编号（单独一个小文件：事项将来被删了，编号也不会再发出去） */
  private seqFile(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.seq`);
  }

  private readSeq(acc: string): number {
    try {
      const n = Number(fs.readFileSync(this.seqFile(acc), 'utf8').trim());
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch {
      return 0;
    }
  }

  private writeSeq(acc: string, n: number) {
    const f = this.seqFile(acc);
    fs.writeFileSync(f + '.tmp', String(n), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
  }

  /** 下一个编号：比发过的、现有的都大（同步执行，同一进程里并发开事项也不会重号） */
  private nextNo(acc: string, list: TaskInfo[]): number {
    const n = Math.max(this.readSeq(acc), ...list.map((t) => t.no ?? 0)) + 1;
    this.writeSeq(acc, n);
    return n;
  }

  /**
   * 给还没编号的事项补编号（旧事项、回滚到旧版时开的）：按创建时间从早到晚，接在已有的最大编号后面。
   * 可以重复执行：都有编号了就不动。返回补了几个
   */
  private fillNos(acc: string, list: TaskInfo[]): number {
    const todo = list.filter((t) => !(typeof t.no === 'number' && t.no > 0)).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    if (!todo.length) return 0;
    let n = Math.max(this.readSeq(acc), ...list.map((t) => (typeof t.no === 'number' && t.no > 0 ? t.no : 0)));
    for (const t of todo) t.no = ++n;
    this.writeSeq(acc, n);
    return todo.length;
  }

  /** 有事项文件的账号 */
  accounts(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter((a) => /^[A-Za-z0-9_-]{1,80}$/.test(a));
    } catch {
      return [];
    }
  }

  /** 这个账号的全部事项（最近更新的在前） */
  list(acc: string): TaskInfo[] {
    let l = this.cache.get(acc);
    if (!l) {
      try {
        l = JSON.parse(fs.readFileSync(this.file(acc), 'utf8')) as TaskInfo[];
        if (!Array.isArray(l)) l = [];
      } catch {
        l = [];
      }
      // 老版本在用户选型或秘书按明确要求开事项时写 leadModel，后加的 fixedModel 可能缺失。
      // 运行记录在 sup_round / takeoverModel 中，不据此固定。明确恢复跟随的旧记录优先。
      for (const t of l) {
        // 曾用名：旧数据没有；手改过文件的整理一下（去重、不含当前标题、限个数）
        if (t.prevTitles !== undefined) {
          const p = nextPrevTitles(t.prevTitles, t.title, t.title);
          if (p) t.prevTitles = p;
          else delete t.prevTitles;
        }
        if (t.fixedModel === false) delete t.leadModel;
        if (t.leadModel) t.fixedModel = true;
        else delete t.fixedModel;
      }
      this.cache.set(acc, l);
      if (this.fillNos(acc, l)) this.save(acc);
    }
    return l;
  }

  /** 按编号取事项 */
  byNo(acc: string, no: number): TaskInfo | undefined {
    return this.list(acc).find((t) => t.no === no);
  }

  /** 按 id 或编号（“12”“#12”“12号”）取事项：秘书 / 负责 AI 的工具用（用户常用编号指代事项） */
  find(acc: string, ref: unknown): TaskInfo | undefined {
    const t = this.get(acc, ref);
    if (t) return t;
    const no = parseTaskNo(ref);
    return no ? this.byNo(acc, no) : undefined;
  }

  private save(acc: string) {
    const f = this.file(acc);
    const l = this.list(acc).sort((a, b) => b.updatedAt - a.updatedAt);
    fs.writeFileSync(f + '.tmp', JSON.stringify(l, null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    fs.chmodSync(f, 0o600);
  }

  /** 按 id 取事项，不是这个账号的当作不存在 */
  get(acc: string, id: unknown): TaskInfo | undefined {
    return this.list(acc).find((t) => t.id === String(id ?? ''));
  }

  /** 会话所在的事项 */
  ofSession(acc: string, sessionId: string): TaskInfo | undefined {
    return this.list(acc).find((t) => t.sessionIds.includes(sessionId));
  }

  create(acc: string, input: { title: unknown; goal?: unknown; status?: unknown }, by: 'user' | 'supervisor', opts?: { fromChat?: boolean; direct?: { sessionId: string; machineId: string; project: string; projectKey?: string } }): TaskInfo {
    const title = oneLine(input.title, 80);
    if (!title) throw new Error('事项要有标题');
    const list = this.list(acc);
    if (list.filter((t) => t.status !== 'closed').length >= TASKS_MAX) throw new Error(`没关闭的事项太多了（最多 ${TASKS_MAX} 个）`);
    const status = TASK_STATUSES.includes(input.status as TaskStatus) && input.status !== 'closed' ? (input.status as TaskStatus) : 'in_progress';
    const now = Date.now();
    const goal = multiLine(input.goal, 1000);
    const direct = opts?.direct;
    if (direct && this.ofSession(acc, direct.sessionId)?.direct) throw new Error('不能移走事项的唯一会话');
    const t: TaskInfo = {
      id: crypto.randomUUID(), no: this.nextNo(acc, list), title, ...(goal ? { goal } : {}),
      status, sessionIds: [], createdAt: now, updatedAt: now, createdBy: by,
      ...(direct ? { direct: true, machineId: direct.machineId, project: direct.project } : {}),
      ...(direct?.projectKey ? { projectKey: direct.projectKey } : {}),
      ...(opts?.fromChat ? { fromChat: true } : {}),
    };
    list.unshift(t);
    // link 一次写入归属和事项，避免重启时出现没有会话的单会话事项。
    if (direct) this.link(acc, direct.sessionId, t.id);
    else this.save(acc);
    return t;
  }

  /** 改标题 / 目标（你在界面上改的） */
  edit(acc: string, id: unknown, patch: { title?: unknown; goal?: unknown }): TaskInfo {
    const t = this.must(acc, id);
    if (patch.title !== undefined) {
      const title = oneLine(patch.title, 80);
      if (!title) throw new Error('事项要有标题');
      // 标题真变了：旧标题留作曾用名（用户按记得的旧名还能搜到）
      if (title !== t.title) {
        const p = nextPrevTitles(t.prevTitles, t.title, title);
        if (p) t.prevTitles = p;
        else delete t.prevTitles;
      }
      t.title = title;
    }
    if (patch.goal !== undefined) t.goal = multiLine(patch.goal, 1000) || undefined;
    t.updatedAt = Date.now();
    this.save(acc);
    return t;
  }

  /** by：谁关的 / 重新打开的（摩擦记录用：done 你一键关闭“做完了”的、user 你直接关的、lead 负责 AI、secretary 秘书） */
  /** byUser：是不是你自己关的（一键关闭“做完了”记的是 done，要另外说是你点的） */
  setStatus(acc: string, id: unknown, status: unknown, by?: TaskCloser, byUser = by === 'user'): TaskInfo {
    const t = this.must(acc, id);
    if (!TASK_STATUSES.includes(status as TaskStatus)) throw new Error('状态只能是 planned / in_progress / closed');
    // 旧流程（负责 AI）已经去掉：旧事项只能看，不能重开（2026-12-18）
    if (status !== 'closed' && t.status === 'closed' && t.leadId && !t.direct) throw new Error('这是旧版事项，不能重新打开了；要接着做就开一个新事项');
    // 已经关了再关一次（别的设备先关了）：不动，也不再通知一遍
    if (status === 'closed' && t.status === 'closed') return t;
    const done = t.done, was = t.status;
    t.status = status as TaskStatus;
    if (t.status === 'closed') {
      delete t.switchMode;
      delete t.switchWait;
      delete t.takeoverModel;
      delete t.switchOnce;
    }
    delete t.closeRequest;
    delete t.done; // 旧版“待关闭”留下的标记（12-21 起不再有）：关闭 / 重新打开都清掉
    if (was === 'closed' && t.status !== 'closed') delete t.takenOver; // 重新打开：不算被接手了
    if (t.status !== 'closed') delete t.watch; // 重新打开：观察期也不要了（关闭时留着，记录观察的结论）
    t.closedAt = t.status === 'closed' ? Date.now() : undefined;
    if (t.status === 'closed') t.closedBy = byUser ? 'user' : 'ai';
    else delete t.closedBy;
    t.updatedAt = Date.now();
    this.save(acc);
    if (t.status === 'closed') this.onClosed?.(acc, t, { by, done });
    else if (was === 'closed') this.onReopened?.(acc, t);
    return t;
  }

  /** 关了的事项又打开了（不管从哪打开的） */
  onReopened?: (acc: string, t: TaskInfo) => void;
  /** 事项关闭了（不管是谁关的）：server 用它停掉执行会话。info.done 是关闭前的“做完了”标记 */
  onClosed?: (acc: string, t: TaskInfo, info: { by?: TaskCloser; done?: TaskInfo['done'] }) => void;

  /** 旧流程（负责 AI）的事项转成新流程：绑到一个执行会话上，由 Awen 照看；其他会话不再归它 */
  toDirect(acc: string, id: string, sessionId: string): TaskInfo {
    const t = this.must(acc, id);
    t.direct = true;
    t.sessionIds = [sessionId];
    for (const k of ['leadId', 'leadWait', 'helpWait', 'helpFor', 'helpDepth', 'awaiting', 'confirm', 'leadHold', 'leadNotes', 'leadRun', 'blockedOn', 'watch'] as const) delete (t as unknown as Record<string, unknown>)[k];
    if (t.workLog?.pendingWrite) t.workLog = { ...t.workLog, pendingWrite: undefined };
    t.updatedAt = Date.now();
    this.save(acc);
    return t;
  }

  // ---------- 事项的字段 ----------

  /** 改事项的字段（现状、在等你回答、要你确认、暂停、先放着、做完了待关闭……；名字沿用负责 AI 时期的）。undefined 的字段清掉 */
  lead(acc: string, id: unknown, patch: Partial<Pick<TaskInfo, 'switchMode' | 'takeoverModel' | 'switchWait' | 'switchOnce' | 'fixedModel' | 'workLog' | 'pauseState' | 'takenOver' | 'generation' | 'related' | 'acceptance' | 'blockedOn' | 'leadId' | 'statusText' | 'awaiting' | 'confirm' | 'leadHold' | 'parked' | 'done' | 'closeRequest' | 'lessons' | 'watch' | 'closedResult' | 'reopened' | 'outcome' | 'fromChat' | 'leadModel' | 'leadEffort' | 'engineWait' | 'handoff' | 'fromQuick' | 'backToAwen' | 'resultBack' | 'initiator' | 'fromInbox' | 'starter'>>): TaskInfo {
    const t = this.must(acc, id);
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, unknown][]) {
      if (v === undefined) delete t[k];
      else (t as unknown as Record<string, unknown>)[k] = v;
    }
    if ('statusText' in patch) t.statusAt = Date.now();
    t.updatedAt = Date.now();
    this.save(acc);
    return t;
  }

  /** 收件箱彻底删了几条：来源里去掉，不动事项排序 */
  forgetInbox(acc: string, ids: ReadonlySet<string>): boolean {
    const hit = this.list(acc).filter((t) => t.fromInbox?.some((id) => ids.has(id)));
    for (const t of hit) t.fromInbox = t.fromInbox!.filter((id) => !ids.has(id));
    if (hit.length) this.save(acc);
    return hit.length > 0;
  }

  /** 只撤销原默认型号的等待 / 接手，不动正在跑的轮次和事项排序。 */
  resetLeadWaits(acc: string) {
    let changed = false;
    for (const t of this.list(acc)) {
      if (t.leadModel || !(t.engineWait || t.switchOnce || t.switchWait || t.takeoverModel)) continue;
      delete t.engineWait;
      delete t.switchOnce;
      delete t.switchWait;
      delete t.takeoverModel;
      changed = true;
    }
    if (changed) this.save(acc);
    return changed;
  }

  /** 事项所在的电脑（开事项时记下；不改 updatedAt） */
  setMachine(acc: string, id: unknown, machineId: string | undefined) {
    const t = this.must(acc, id);
    if (machineId) t.machineId = machineId;
    else delete t.machineId;
    this.save(acc);
    return t;
  }

  /** 开事项时写的项目名 */
  /** 事项属于哪个项目（projreg.ts 的 key） */
  setProjectKey(acc: string, id: unknown, key: string | undefined) {
    const t = this.must(acc, id);
    if (key) t.projectKey = key;
    else delete t.projectKey;
    this.save(acc);
    return t;
  }

  setProject(acc: string, id: unknown, project: string | undefined) {
    const t = this.must(acc, id);
    if (project) t.project = project;
    else delete t.project;
    this.save(acc);
    return t;
  }

  /** 把会话归到事项（taskId 为空：不归类）。调用方负责确认会话是这个账号的。返回原来所在的事项 id */
  link(acc: string, sessionId: string, taskId: unknown): string | undefined {
    const to = taskId ? this.must(acc, taskId) : undefined;
    const owner = this.ofSession(acc, sessionId);
    if (owner?.direct && owner !== to)
      throw new Error('不能移走事项的唯一会话');
    if (to?.direct && to.sessionIds.length && !to.sessionIds.includes(sessionId))
      throw new Error('该事项已有会话，不能再关联其他会话');
    if (to?.status === 'closed') throw new Error('事项已关闭，不能再归进会话（先重新打开）');
    if (to && !to.sessionIds.includes(sessionId) && to.sessionIds.length >= TASK_SESSIONS_MAX) throw new Error(`一个事项最多关联 ${TASK_SESSIONS_MAX} 个会话`);
    const now = Date.now();
    let from: string | undefined;
    for (const t of this.list(acc)) {
      if (t === to || !t.sessionIds.includes(sessionId)) continue;
      t.sessionIds = t.sessionIds.filter((x) => x !== sessionId);
      t.updatedAt = now;
      from = t.id;
    }
    if (to && !to.sessionIds.includes(sessionId)) {
      to.sessionIds.push(sessionId);
      to.updatedAt = now;
    }
    this.save(acc);
    return from;
  }

  /**
   * 旧计划整理成只读的 legacy（迁移时调用，可以重复执行：已经有 legacy 的不动）。旧字段在文件里先保留原样。返回整理了几个
   */
  fillLegacy(acc: string): number {
    let n = 0;
    for (const t of this.list(acc)) {
      if (t.legacy) continue;
      const l = legacyOf(t as unknown as Record<string, any>);
      if (!l) continue;
      t.legacy = l;
      n++;
    }
    if (n) this.save(acc);
    return n;
  }

  /** 发给网页 / AI 的样子：去掉旧版的字段 */
  view(t: TaskInfo): TaskInfo {
    const v = { ...t } as Record<string, unknown>;
    for (const k of OLD_FIELDS) delete v[k];
    if (t.direct && t.workLog?.delivery?.phase === 'plan') {
      v.discussing = true;
      if (t.workLog.delivery.release) v.releaseAfterPlan = true;
    }
    delete v.workLog;
    delete v.stall; // 旧流程的催办记账（旧数据）
    delete v.stallAway;
    delete v.outcome; // 完整结果只给秘书 / 负责 AI 用（已经发进秘书聊天了），不随事项列表广播
    return v as unknown as TaskInfo;
  }

  private must(acc: string, id: unknown): TaskInfo {
    const t = this.get(acc, id);
    if (!t) throw new Error(`没有这个事项：${String(id ?? '')}`);
    return t;
  }
}
