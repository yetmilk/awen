import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { noteProgress } from './workprogress';
import type { AutoResume, MessageSource, PendingInfo, QueuedMessage, SessionEvent, SessionEventBody, SessionMeta, SessionState, SupervisorSettings, WorkspaceInfo } from '../../shared/protocol';
import { AUTO_RESUME_TEXT } from '../../shared/protocol';
import type { EffortLevel } from '../../shared/effort';

/** 回复的第一段有内容的文字，去掉 Markdown 符号，最多 120 字 */
function previewOf(text: string): string {
  const line =
    text
      .replace(/```[\s\S]*?(```|$)/g, ' ')
      .split('\n')
      .map((l) => l.replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/[`*_~|]/g, '').trim())
      .find((l) => l && !/^-{3,}$/.test(l)) ?? '';
  return line.length > 120 ? line.slice(0, 120) + '…' : line;
}

const seqOf = (line: string): number => {
  try {
    return Number(JSON.parse(line)?.seq) || 0;
  } catch {
    return 0;
  }
};

/** 压缩归档的历史 + 之后又追加的 .jsonl：jsonl 里只取 seq 比归档里最大的还大的行 */
export function mergeJsonl(packed: string, plain: string): string {
  const base = packed.split('\n').filter(Boolean);
  const max = base.reduce((m, l) => Math.max(m, seqOf(l)), 0);
  const extra = plain.split('\n').filter((l) => l && seqOf(l) > max);
  const all = [...base, ...extra];
  return all.length ? all.join('\n') + '\n' : '';
}

/** 会话元数据存 sessions.json，事件按会话追加到 events/<id>.jsonl（很久没动的压缩成 <id>.jsonl.gz，见 retention.ts）。 */
export class Store {
  readonly sessions = new Map<string, SessionMeta>();
  private events = new Map<string, SessionEvent[]>();
  private metaFile: string;
  private eventsDir: string;
  private saveTimer: NodeJS.Timeout | null = null;

  /** legacyAccountId：升级前的会话（没有账号）归到这个账号 */
  constructor(dir: string, legacyAccountId: string) {
    this.eventsDir = path.join(dir, 'events');
    fs.mkdirSync(this.eventsDir, { recursive: true });
    this.metaFile = path.join(dir, 'sessions.json');
    if (fs.existsSync(this.metaFile)) {
      const list = JSON.parse(fs.readFileSync(this.metaFile, 'utf8')) as SessionMeta[];
      for (const s of list) this.sessions.set(s.id, s);
    }
    // Awen 聊天按 seq 记已读：启动就核对编号（见 load），不等第一次用到
    for (const s of this.sessions.values()) if (s.type === 'supervisor') this.load(s.id);
    for (const s of this.sessions.values()) {
      if (s.accountId) continue;
      s.accountId = legacyAccountId;
      this.scheduleSave();
    }
    // 旧会话没有 preview：从历史里找最后一条回复补上（只在升级后第一次启动时做）
    for (const s of this.sessions.values()) {
      if (s.preview !== undefined) continue;
      const lastText = [...this.load(s.id)].reverse().find((e) => e.kind === 'text');
      s.preview = lastText && lastText.kind === 'text' ? previewOf(lastText.text) : '';
      this.events.delete(s.id); // 不常驻内存
      this.scheduleSave();
    }
  }

  /** 某个账号的工人会话（不含总管、负责 AI） */
  list(accountId: string): SessionMeta[] {
    return [...this.sessions.values()]
      .filter((s) => s.accountId === accountId && s.type !== 'supervisor' && s.type !== 'lead')
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** 按 id 取工人会话，不是这个账号的（或者是总管 / 负责 AI）当作不存在 */
  get(accountId: string, sessionId: string): SessionMeta | undefined {
    const s = this.sessions.get(String(sessionId));
    return s && s.accountId === accountId && s.type !== 'supervisor' && s.type !== 'lead' ? s : undefined;
  }

  /** 按 id 取这个账号的负责 AI 会话 */
  getLead(accountId: string, sessionId: unknown): SessionMeta | undefined {
    const s = this.sessions.get(String(sessionId ?? ''));
    return s && s.accountId === accountId && s.type === 'lead' ? s : undefined;
  }

  /** 新建事项的负责 AI 会话（聊天记录就是它的事件） */
  createLead(accountId: string, taskId: string, title: string): SessionMeta {
    const meta = this.create(accountId, '_lead', title);
    meta.type = 'lead';
    meta.taskId = taskId;
    this.scheduleSave();
    return meta;
  }

  /** 账号的总管会话（每个账号一个）；create 为 true 时没有就建一个 */
  supervisor(accountId: string, create = false): SessionMeta | undefined {
    for (const s of this.sessions.values()) if (s.accountId === accountId && s.type === 'supervisor') return s;
    if (!create) return undefined;
    const meta = this.create(accountId, '_supervisor', 'Awen');
    meta.type = 'supervisor';
    meta.supervisor = { switching: { claude: 'ask', codex: 'ask' } };
    return meta;
  }

  setSupervisorSettings(sessionId: string, settings: SupervisorSettings): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta || meta.type !== 'supervisor') return null;
    meta.supervisor = settings;
    this.scheduleSave();
    return meta;
  }

  create(accountId: string, projectId: string, title: string): SessionMeta {
    const now = Date.now();
    const meta: SessionMeta = {
      id: crypto.randomUUID(),
      accountId,
      projectId,
      title,
      createdAt: now,
      updatedAt: now,
      state: 'idle',
      lastSeq: 0,
    };
    this.sessions.set(meta.id, meta);
    this.events.set(meta.id, []);
    this.trimCache();
    this.scheduleSave();
    return meta;
  }

  append(sessionId: string, body: SessionEventBody): SessionEvent | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    this.load(sessionId); // 编号接着历史里最后一条往下排
    const ev = { ...body, seq: ++meta.lastSeq, ts: Date.now() } as SessionEvent;
    // Awen 判断记账（sup_round）与提示（notice）不算执行会话自身有动作，不能把静默卡死计时清零
    if (body.kind === 'sup_round' || body.kind === 'notice') {
      if (meta.workerAt == null) meta.workerAt = meta.updatedAt;
    } else {
      meta.workerAt = ev.ts;
    }
    meta.updatedAt = ev.ts;
    if (body.kind === 'status') {
      if (meta.state === 'running' && body.state !== 'running') meta.finishedAt = ev.ts;
      meta.state = body.state;
      if (body.state !== 'running') meta.steerTurnId = undefined;
    }
    if (body.kind === 'compression') {
      meta.lastCompression = { at: ev.ts, before: body.before, after: body.after };
      const max = meta.context?.max;
      meta.context = max && body.after != null ? { tokens: body.after, max, percent: Math.round(100 * body.after / max) } : undefined;
    }
    if (body.kind === 'init') {
      if (body.claudeSessionId !== meta.claudeSessionId) meta.context = undefined;
      if (meta.stageTransfer?.activated) meta.stageTransfer.consumed = true;
      meta.peerLeft = undefined;
      meta.steerTurnId = body.steerTurnId;
      meta.claudeSessionId = body.claudeSessionId;
      meta.claudeAccountId = body.claudeAccountId;
      if (body.model) meta.actualModel = body.model;
    }

    if (body.kind === 'text') meta.preview = previewOf(body.text);
    noteProgress(meta, body, ev.ts);
    if (body.kind === 'context') meta.context = { tokens: body.tokens, max: body.max, percent: body.percent };
    if (body.kind === 'workspace') {
      // 新建 / 重建了 worktree（或退回项目目录）：清掉“已清理”的标记；切出分支的 base 以第一次为准
      meta.workspace = {
        mode: body.mode,
        branch: body.branch ?? meta.workspace?.branch,
        base: meta.workspace?.base ?? body.base,
        path: body.path,
      };
      if (body.mode !== 'worktree') meta.workspace.branch = undefined;
    }
    if (body.kind === 'git' && body.url) meta.pr = { url: body.url };
    this.load(sessionId).push(ev);
    this.unpack(sessionId);
    fs.appendFileSync(this.eventFile(sessionId), JSON.stringify(ev) + '\n');
    this.scheduleSave();
    return ev;
  }

  /** 清空底层原生会话 ID（例如 Gemini 媒体超 24MB 锁死兜底，确保下一轮自动开新线程带近期记录续跑） */
  clearNativeSession(sessionId: string): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!meta.claudeSessionId && !meta.claudeAccountId)) return false;
    delete meta.claudeSessionId;
    delete meta.claudeAccountId;
    this.scheduleSave();
    return true;
  }

  /** 设置 / 修改会话的工作目录信息 */
  setWorkspace(sessionId: string, ws: WorkspaceInfo | undefined): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.workspace = ws;
    this.scheduleSave();
    return meta;
  }

  setSwitch(meta: SessionMeta, patch: import('../../shared/protocol').SwitchState) {
    Object.assign(meta, patch);
    this.scheduleSave();
  }

  setModel(sessionId: string, model: string | undefined): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.model = model || undefined;
    this.scheduleSave();
    return meta;
  }

  /** 会话的思考强度（shared/effort.ts）；undefined = 跟随电脑上的设置 */
  setEffort(sessionId: string, effort: EffortLevel | undefined): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    if (effort) meta.effort = effort;
    else delete meta.effort;
    this.scheduleSave();
    return meta;
  }

  /** 按能力分工开的工人：活的种类和画图型号（见 relay/src/routing.ts 的 workerModels） */
  setRole(sessionId: string, role: string | undefined, imageModel: string | undefined): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.role = role || undefined;
    meta.imageModel = imageModel || undefined;
    this.scheduleSave();
    return meta;
  }

  /** 运行中发来的消息加入排队（source：总管转达的标上 supervisor） */
  enqueue(sessionId: string, text: string, source?: MessageSource): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    (meta.queued ??= []).push({ id: crypto.randomUUID(), text, ts: Date.now(), ...(source && source !== 'user' ? { source } : {}) });
    this.scheduleSave();
    return meta;
  }

  /** 取出一条排队的消息（不给 id 就取第一条） */
  takeQueued(sessionId: string, id?: string): QueuedMessage | null {
    const meta = this.sessions.get(sessionId);
    const q = meta?.queued;
    if (!meta || !q?.length) return null;
    const i = id ? q.findIndex((m) => m.id === id) : 0;
    if (i < 0) return null;
    const [m] = q.splice(i, 1);
    if (!q.length) {
      meta.queued = undefined;
      meta.queuePaused = undefined;
      meta.resWait = undefined; // 排队的都没了：不再等资源
    }
    this.scheduleSave();
    return m;
  }

  /** 改一条排队的消息（立即发送的状态、编辑后的文字）；没有这条返回 null */
  patchQueued(sessionId: string, id: string, patch: Partial<Omit<QueuedMessage, 'id' | 'ts'>>): QueuedMessage | null {
    const m = this.sessions.get(sessionId)?.queued?.find((q) => q.id === id);
    if (!m) return null;
    Object.assign(m, patch);
    for (const k of Object.keys(patch) as (keyof QueuedMessage)[]) if (m[k] === undefined) delete m[k];
    this.scheduleSave();
    return m;
  }

  setQueuePaused(sessionId: string, paused: boolean): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.queuePaused = paused && !!meta.queued?.length ? true : undefined;
    this.scheduleSave();
    return meta;
  }

  /** 调整会话状态（例如 Awen 中止卡死轮次后把 stopped 落成 idle，避免被当成用户叫停） */
  setState(sessionId: string, state: SessionState): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta || meta.state === state) return meta ?? null;
    meta.state = state;
    this.scheduleSave();
    return meta;
  }

  /** 用户打开了会话：已读，“做完了”也算知道了；待处理不清除（看过不等于处理完） */
  markRead(sessionId: string): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.readAt = Date.now();
    meta.done = undefined;
    this.scheduleSave();
    return meta;
  }

  /** 设置 / 清除待处理（清除时返回是否有改动） */
  onPendingGone?: (meta: SessionMeta, was: PendingInfo) => void;
  setPending(sessionId: string, pending: PendingInfo | undefined): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!pending && !meta.pending)) return false;
    const was = meta.pending;
    meta.pending = pending;
    if (was && was.since !== pending?.since) this.onPendingGone?.(meta, was);
    this.scheduleSave();
    return true;
  }

  /** 设置 / 清除“做完了” */
  setDone(sessionId: string, done: SessionMeta['done']): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!done && !meta.done)) return false;
    meta.done = done;
    this.scheduleSave();
    return true;
  }

  /** 去掉排队里总管转达的消息（工人在等你回答时，它们不能替你回答），返回去掉了几条 */
  dropQueued(sessionId: string, source: MessageSource): number {
    const meta = this.sessions.get(sessionId);
    const q = meta?.queued;
    if (!meta || !q?.length) return 0;
    const keep = q.filter((m) => m.source !== source);
    const n = q.length - keep.length;
    if (!n) return 0;
    meta.queued = keep.length ? keep : undefined;
    if (!keep.length) {
      meta.queuePaused = undefined;
      meta.resWait = undefined;
    }
    this.scheduleSave();
    return n;
  }

  /** 被打断后自动继续的计划；undefined 清掉（返回是否有改动） */
  setAutoResume(sessionId: string, ar: AutoResume | undefined): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!ar && !meta.autoResume)) return false;
    meta.autoResume = ar;
    this.scheduleSave();
    return true;
  }

  /** 秘书的快速查询（只读工人）的状态（见 quickquery.ts） */
  setQuick(sessionId: string, quick: SessionMeta['quick']): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta) return null;
    meta.quick = quick;
    this.scheduleSave();
    return meta;
  }

  /** 在等资源（内存快耗尽）才开始；undefined 清掉 */
  /** 共用目录的项目里不排队（负责 AI 确认不冲突，见 dirqueue.ts） */
  setDirShare(sessionId: string, on: boolean): void {
    const meta = this.sessions.get(sessionId);
    if (!meta || !!meta.dirShare === on) return;
    meta.dirShare = on || undefined;
    this.scheduleSave();
  }

  setResWait(sessionId: string, resWait: SessionMeta['resWait']): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!resWait && !meta.resWait)) return false;
    meta.resWait = resWait;
    this.scheduleSave();
    return true;
  }

  /** 工人在等外部的事（CI、部署、评审）；undefined 清掉 */
  /** 停靠标记（见 relay/src/waitwake.ts）：只在变了时存 */
  setParked(sessionId: string, parked: SessionMeta['parked']): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!parked && !meta.parked)) return false;
    if (parked) meta.parked = parked;
    else delete meta.parked;
    this.scheduleSave();
    return true;
  }

  /** 留在后台的任务没人接（见 relay/src/waitwake.ts） */
  setBgLost(sessionId: string, lost: SessionMeta['bgLost']): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!lost && !meta.bgLost)) return false;
    if (lost) meta.bgLost = lost;
    else delete meta.bgLost;
    this.scheduleSave();
    return true;
  }

  /** 系统叫醒在等的工人的记录（见 relay/src/waitwake.ts） */
  setWaitWake(sessionId: string, w: SessionMeta['waitWake']): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!w && !meta.waitWake)) return false;
    if (w) meta.waitWake = w;
    else delete meta.waitWake;
    this.scheduleSave();
    return true;
  }

  setWaiting(sessionId: string, waiting: SessionMeta['waiting'], waitCarry?: number): boolean {
    const meta = this.sessions.get(sessionId);
    if (!meta || (!waiting && !meta.waiting && waitCarry == null && meta.waitCarry == null)) return false;
    if (waiting) meta.waiting = waiting;
    else delete meta.waiting;
    if (waitCarry != null) meta.waitCarry = waitCarry;
    else delete meta.waitCarry;
    this.scheduleSave();
    return true;
  }

  /** 这一轮的事件：最后一次“运行中”或最后一条用户消息之后的（没开始运行就出错时只有后者） */
  turnEvents(sessionId: string): SessionEvent[] {
    const list = this.load(sessionId);
    const starts = (e: SessionEvent) => e.kind === 'user' || (e.kind === 'status' && e.state === 'running');
    let i = list.length - 1;
    while (i >= 0 && !starts(list[i])) i--;
    return list.slice(i + 1);
  }

  /** 最近一条不是“自动继续”的用户消息的来源（自动继续接着做被打断的那件事，授权跟着它走） */
  lastUserSource(sessionId: string): MessageSource | undefined {
    const e = this.lastInstruction(sessionId);
    return e && (e.source ?? 'user');
  }

  /** 最近 n 条满足条件的用户消息（从旧到新，不含“自动继续”） */
  recentInstructions(sessionId: string, n: number, keep: (e: Extract<SessionEvent, { kind: 'user' }>) => boolean): Extract<SessionEvent, { kind: 'user' }>[] {
    const list = this.load(sessionId);
    const out: Extract<SessionEvent, { kind: 'user' }>[] = [];
    for (let i = list.length - 1; i >= 0 && out.length < n; i--) {
      const e = list[i];
      if (e.kind === 'user' && e.source !== 'auto-resume' && keep(e)) out.unshift(e);
    }
    return out;
  }

  lastInstruction(sessionId: string): Extract<SessionEvent, { kind: 'user' }> | undefined {
    const list = this.load(sessionId);
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e.kind === 'user' && e.source !== 'auto-resume') return e;
    }
    return undefined;
  }

  /** 原生线程可能停在更早的一轮，且续用时 agent 不读 history。把恢复所需信息直接放进 run.text，
   * 不回写时间线，连续重试也只从原始事件构造一次。 */
  recoveryInput(sessionId: string, text: string, source?: MessageSource) {
    const automatic = source === 'auto-resume' && text === AUTO_RESUME_TEXT;
    const manualRetry = (!source || source === 'user') && text.trim() === '继续';
    if (!automatic && !manualRetry) return;
    const list = this.load(sessionId);
    let i = list.length - 1;
    while (i >= 0 && list[i].kind !== 'user') i--;
    const current = list[i];
    if (current?.kind !== 'user' || current.text !== text ||
        !(automatic ? current.source === 'auto-resume' : current.retryAfterError)) return;

    // 手点继续不能继承旧的系统授权。后台任务重启等其他自动消息也不是中断重试。
    let manual = false;
    for (; i >= 0; i--) {
      const e = list[i];
      if (e.kind !== 'user') continue;
      if (e.retryAfterError) { manual = true; continue; }
      if (e.source === 'auto-resume' && e.text === AUTO_RESUME_TEXT) continue;
      const originalSource = e.source === 'user-confirmed' && manual ? undefined : e.source;
      const context = this.resumeHistory(sessionId, e.seq);
      const progress = this.resumeHistory(sessionId, current.seq, e.seq);
      // 只省已成功结束、且原生 ID 未变的旧轮。被打断这一轮仍保留原话和工具结果索引。
      const prior = list.slice(0, i).reverse();
      const init = prior.find(x => x.kind === 'init');
      const end = prior.find(x => x.kind === 'result' || x.kind === 'user' || x.kind === 'error');
      const covered = init && end?.kind === 'result' && end.ok && end.seq > init.seq &&
        init.claudeSessionId === this.sessions.get(sessionId)?.claudeSessionId;
      return {
        source: originalSource,
        ...(covered && context ? { resumeText: [
          '继续被打断的任务。以下进度仅作背景，工具调用不代表成功。',
          progress, '被打断的最后一条要求（原文）：\n' + e.text,
        ].filter(Boolean).join('\n\n') } : {}),
        text: [
          '继续刚才被打断的任务。以下记录仅作背景，旧会话可能没有收到最后的要求。先核对实际执行结果，已完成的步骤不要重复，结果不明的先查证。只继续未完成的部分。',
          context && '此前的会话记录：\n' + context,
          progress && '收到本次要求后的进度（工具调用不代表成功）：\n' + progress,
          '被打断的最后一条要求（原文）：\n' + e.text,
        ].filter(Boolean).join('\n\n'),
      };
    }
  }

  /** 换用 Claude 账号时，用最近的 Awen 记录接上上下文，当前消息由 agent 单独追加。 */
  resumeHistory(sessionId: string, beforeSeq: number, afterSeq?: number): string | undefined {
    const events = afterSeq === undefined ? this.page(sessionId, 200, beforeSeq).events : this.load(sessionId);
    // 工具密集的长轮次也要留下用户要求和文字进度。不把工具输出（可能含密钥）带入提示。
    const outcomes = new Map<string, boolean>();
    let tools = 0;
    const records: string[] = [];
    let remaining = 12_000;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.seq >= beforeSeq) continue;
      if (afterSeq !== undefined && e.seq <= afterSeq) break;
      if (e.kind === 'user' && ((e.source === 'auto-resume' && e.text === AUTO_RESUME_TEXT) || e.retryAfterError)) continue;
      let text: string;
      switch (e.kind) {
        case 'user':
        case 'text':
        case 'report':
        case 'git':
          text = e.text;
          break;
        case 'tool_result':
          if (tools < 20) outcomes.set(e.id, e.ok);
          continue;
        case 'tool':
          if (++tools > 20) continue;
          text = e.stats?.path ? `${e.name} ${e.stats.path}` : e.name;
          break;
        case 'result':
          text = e.summary;
          break;
        default:
          continue;
      }
      if (typeof text !== 'string') continue;
      const record = JSON.stringify({ kind: e.kind === 'user' && e.coordination ? 'secretary' : e.kind === 'user' && e.source === 'delegate' ? 'initiator' : e.kind, text: text.slice(0, 2000),
        ...(e.kind === 'report' ? { status: e.status, commit: e.commit, tests: e.tests?.slice(0, 500) } : {}),
        ...(e.kind === 'tool' ? { ok: outcomes.get(e.id) } : {}),
        ...(e.kind === 'result' ? { ok: e.ok } : {}) });
      if (record.length + 1 > remaining) break;
      records.push(record);
      remaining -= record.length + 1;
    }
    return records.length ? `[${records.reverse().join(',')}]` : undefined;
  }

  /** 归档 / 取消归档。运行中的会话不能归档。 */
  setArchived(sessionId: string, archived: boolean): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta || (archived && meta.state === 'running')) return null;
    if (!!meta.archivedAt === archived) return null;
    meta.archivedAt = archived ? Date.now() : undefined;
    if (archived) {
      meta.readAt = Math.max(meta.readAt ?? 0, meta.finishedAt ?? 0); // 归档即视为已读
      if (meta.pending) this.onPendingGone?.(meta, meta.pending);
      meta.pending = undefined; // 归档即“不用管了”
      meta.done = undefined;
    }
    this.scheduleSave();
    return meta;
  }

  /** 旧版会话的 projectId 没有电脑前缀，认领到第一台登记了同名项目的电脑上。返回是否有改动。 */
  migrateProject(accountId: string, rawId: string, fullId: string): boolean {
    let changed = false;
    for (const s of this.sessions.values()) {
      if (s.accountId === accountId && s.projectId === rawId) {
        s.projectId = fullId;
        changed = true;
      }
    }
    if (changed) this.scheduleSave();
    return changed;
  }

  /** 改写一个会话里已有的事件（只用于一次性迁移，例如给总管的老消息补上 taskId）：fn 返回新事件或 null（不改）。整个文件原子重写，返回改了几条 */
  rewrite(sessionId: string, fn: (e: SessionEvent) => SessionEvent | null): number {
    const list = this.load(sessionId);
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const next = fn(list[i]);
      if (next && next !== list[i]) {
        list[i] = { ...next, seq: list[i].seq, ts: list[i].ts } as SessionEvent;
        n++;
      }
    }
    if (n) {
      this.unpack(sessionId);
      const file = this.eventFile(sessionId);
      fs.writeFileSync(file + '.tmp', list.map((e) => JSON.stringify(e) + '\n').join(''));
      fs.renameSync(file + '.tmp', file);
    }
    return n;
  }

  /** 秘书会话：已读到第几条（见 supread.ts）。只设秘书会话 */
  setSupRead(sessionId: string, seq: number, seen: number[] = []): SessionMeta | null {
    const meta = this.sessions.get(sessionId);
    if (!meta || meta.type !== 'supervisor') return null;
    meta.supReadSeq = seq;
    meta.supSeen = seen.length ? seen : undefined;
    this.scheduleSave();
    return meta;
  }

  /** 改总管会话的迁移版本号 */
  setSupFiled(sessionId: string, v: number) {
    const meta = this.sessions.get(sessionId);
    if (!meta) return;
    meta.supFiled = v;
    this.scheduleSave();
  }

  after(sessionId: string, afterSeq: number): SessionEvent[] {
    return this.load(sessionId).filter((e) => e.seq > afterSeq);
  }

  /**
   * 取 beforeSeq 之前（不传就是最新）的大约 limit 条事件。
   * 起点尽量对齐到一条用户消息，这样不会从一轮对话的中间开始显示。more 表示更早还有。
   */
  page(sessionId: string, limit: number, beforeSeq = Infinity): { events: SessionEvent[]; more: boolean } {
    const list = this.load(sessionId);
    let end = list.length;
    while (end > 0 && list[end - 1].seq >= beforeSeq) end--;
    let start = Math.max(0, end - limit);
    while (start > 0 && list[start].kind !== 'user' && end - start < limit * 2) start--;
    return { events: list.slice(start, end), more: start > 0 };
  }

  /** 本会话第一个快照，用来计算“本会话的全部改动”。 */
  firstSnapshot(sessionId: string): string | undefined {
    const ev = this.load(sessionId).find((e) => e.kind === 'snapshot' && e.reason === 'task');
    return ev && ev.kind === 'snapshot' ? ev.commit : undefined;
  }

  private load(sessionId: string): SessionEvent[] {
    let list = this.events.get(sessionId);
    if (list) {
      // LRU：用到的挪到最后
      this.events.delete(sessionId);
      this.events.set(sessionId, list);
      return list;
    }
    const text = this.eventsText(sessionId);
    list = text
      ? text
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as SessionEvent)
      : [];
    // 事件是立刻写盘的，sessions.json 晚 300ms：中间异常退出时 lastSeq 会比历史旧，再编号就重复，新消息会被当成看过的那条
    const meta = this.sessions.get(sessionId);
    const last = list.length ? list[list.length - 1].seq : 0;
    if (meta && last > meta.lastSeq) meta.lastSeq = last;
    this.events.set(sessionId, list);
    this.trimCache();
    return list;
  }

  /** 内存里最多缓存多少个会话的历史（LRU，见 retention.ts 的 SESSION_CACHE_MAX）。0 = 不限 */
  cacheMax = Number(process.env.SESSION_CACHE_MAX) >= 0 && process.env.SESSION_CACHE_MAX ? Number(process.env.SESSION_CACHE_MAX) : 50;

  /** 内存里缓存着的会话数（测试 / 日志用） */
  get cachedCount() {
    return this.events.size;
  }

  private trimCache() {
    if (!(this.cacheMax > 0)) return;
    // 写盘和内存是同步的（append 先进内存再追加文件），丢掉缓存只是下次要重新读文件
    for (const id of this.events.keys()) {
      if (this.events.size <= this.cacheMax) break;
      this.events.delete(id);
    }
  }

  private eventFile(sessionId: string) {
    return path.join(this.eventsDir, `${sessionId}.jsonl`);
  }

  private gzFile(sessionId: string) {
    return path.join(this.eventsDir, `${sessionId}.jsonl.gz`);
  }

  /**
   * 会话历史的原始文字（jsonl），压缩归档了的解压出来读。没有就是空串。
   * .jsonl 和 .jsonl.gz 都在（归档到一半被打断，或者回滚到旧版本后旧代码又追加了新事件）：两边合起来，jsonl 里只取 seq 更大的。
   */
  eventsText(sessionId: string): string {
    const file = this.eventFile(sessionId);
    const gz = this.gzFile(sessionId);
    const plain = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (!fs.existsSync(gz)) return plain ?? '';
    const packed = zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8');
    if (plain == null) return packed;
    return mergeJsonl(packed, plain);
  }

  /** 历史文件已经压缩归档了 */
  isArchived(sessionId: string): boolean {
    return fs.existsSync(this.gzFile(sessionId)) && !fs.existsSync(this.eventFile(sessionId));
  }

  /** 历史文件现在占多少字节（压缩的按压缩后算） */
  eventsBytes(sessionId: string): number {
    for (const f of [this.eventFile(sessionId), this.gzFile(sessionId)]) {
      const st = fs.statSync(f, { throwIfNoEntry: false });
      if (st) return st.size;
    }
    return 0;
  }

  /**
   * 把会话历史压缩成 <id>.jsonl.gz（需要时 load / eventsText 照样读得回来；再有新事件时自动解压回 .jsonl）。
   * 返回 { before, after } 字节数；没有 .jsonl（已经归档 / 没有历史）返回 null。dryRun 只算不写
   */
  archiveEvents(sessionId: string, dryRun = false): { before: number; after: number } | null {
    const file = this.eventFile(sessionId);
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) return null;
    const text = this.eventsText(sessionId);
    const packed = zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 });
    if (dryRun) return { before: st.size, after: packed.length };
    const gz = this.gzFile(sessionId);
    fs.writeFileSync(gz + '.tmp', packed);
    fs.renameSync(gz + '.tmp', gz);
    fs.rmSync(file, { force: true });
    this.events.delete(sessionId); // 不常驻内存
    return { before: st.size, after: packed.length };
  }

  /**
   * 删掉会话历史（events/<id>.jsonl 和 .jsonl.gz；sessions.json 里的会话本身留着，以后打开就是空历史）。
   * 返回删掉的字节数；没有历史返回 null。dryRun 只算不删
   */
  purgeEvents(sessionId: string, dryRun = false): number | null {
    const files = [this.eventFile(sessionId), this.gzFile(sessionId)];
    let bytes = 0;
    let found = false;
    for (const f of files) {
      const st = fs.statSync(f, { throwIfNoEntry: false });
      if (st) (found = true), (bytes += st.size);
    }
    if (!found) return null;
    if (dryRun) return bytes;
    for (const f of files) fs.rmSync(f, { force: true });
    this.events.delete(sessionId);
    return bytes;
  }

  /** 要往历史文件里写之前：归档过的先解压回 .jsonl */
  private unpack(sessionId: string) {
    const gz = this.gzFile(sessionId);
    if (!fs.existsSync(gz)) return;
    const file = this.eventFile(sessionId);
    const text = this.eventsText(sessionId);
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
    fs.rmSync(gz, { force: true });
  }

  /** 马上把会话列表写盘（迁移这类一次性操作做完后用，免得进程紧接着退出时丢掉） */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const tmp = this.metaFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify([...this.sessions.values()], null, 1));
    fs.renameSync(tmp, this.metaFile);
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const tmp = this.metaFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...this.sessions.values()], null, 1));
      fs.renameSync(tmp, this.metaFile);
    }, 300);
  }
}
