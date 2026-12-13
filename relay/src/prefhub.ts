// 偏好与约定的接线（server.ts 里只留几行调用）：设置页的读写、秘书工具（remember / propose_pref / forget_pref / update_pref）、
// “要不要记下来”的按钮、带进秘书 / 负责 AI 输入的一节、后台提炼轮（拼输入、收结果、推进进度）。纯逻辑在 prefs.ts。
import type { PrefItem, PrefsInfo, SessionEvent, SessionEventBody, SupOption } from '../../shared/protocol';
import type { MemoryStore } from './memory';
import {
  PREFS,
  actPref,
  addPref,
  applyExtract,
  askBlocked,
  buildExtractPrompt,
  cleanTopic,
  extractDue,
  needsCompaction,
  oneLine,
  prefsSection,
  selectPrefs,
  staleIds,
  type ExtractMsg,
  type PrefAct,
} from './prefs';

export interface PrefHubDeps {
  memory: MemoryStore;
  /** 在秘书聊天里加一条（问“要不要记下来”、点了按钮之后的回执） */
  appendSup: (acc: string, body: SessionEventBody) => SessionEvent | undefined;
  /** 偏好变了：通知设置页刷新 */
  changed: (acc: string) => void;
}

/** 一次提炼要处理的东西（开轮时定好，提交时按它推进进度） */
export interface ExtractPlan {
  msgs: ExtractMsg[];
  /** 处理完后进度推进到这一条 */
  upto: number;
  compact: boolean;
  history: boolean;
}

const ACT_NOTE: Record<string, string> = { keep: '已记下', skip: '好的，不记' };

/** 你自己打的消息（不算按钮、分享、转达的） */
const typed = (e: SessionEvent): e is Extract<SessionEvent, { kind: 'user' }> => e.kind === 'user' && !e.source && !!e.text.trim();

export class PrefHub {
  constructor(private d: PrefHubDeps) {}

  info(acc: string, now = Date.now()): PrefsInfo {
    const items = this.d.memory.prefs(acc);
    const meta = this.d.memory.prefMeta(acc);
    return {
      items: [...items].sort((a, b) => b.at - a.at),
      stale: staleIds(items, now),
      limitChars: PREFS.injectChars,
      limitItems: PREFS.injectItems,
      ...(meta.extractAt ? { extractAt: meta.extractAt } : {}),
    };
  }

  /** 设置页对一条的操作 */
  act(acc: string, id: string, act: PrefAct, edit?: { text?: unknown; topic?: unknown }): PrefsInfo {
    const now = Date.now();
    this.d.memory.editPrefs(acc, (list) => actPref(list, String(id ?? ''), act, now, edit));
    this.d.changed(acc);
    return this.info(acc, now);
  }

  /** 设置页加一条（直接已确认） */
  add(acc: string, text: unknown, topic?: unknown): PrefsInfo {
    const now = Date.now();
    this.d.memory.editPrefs(acc, (list) => addPref(list, { text, topic, status: 'confirmed', source: 'edit' }, now));
    this.d.changed(acc);
    return this.info(acc, now);
  }

  /** 秘书 remember：你说“记住”，直接已确认（replaces：和哪条矛盾，取代它） */
  remember(acc: string, a: Record<string, unknown>, sourceAt?: number) {
    const now = Date.now();
    const r = this.d.memory.editPrefs(acc, (list) =>
      addPref(list, { text: a.text, topic: a.topic ?? a.section, status: 'confirmed', source: 'user', sourceAt, ...(a.replaces ? { replaces: String(a.replaces) } : {}) }, now),
    );
    this.d.changed(acc);
    return {
      ok: true,
      id: r.item.id,
      note: r.result === 'merged' ? `和已有的一条差不多，合并了：“${r.item.text}”` : `已记下（主题“${r.item.topic}”）：“${r.item.text}”`,
    };
  }

  /** 秘书 propose_pref：问一句“要不要记下来”，带【记下】【不用】按钮（条目先待确认；同一句 / 同主题问过、拒过的不再问） */
  propose(acc: string, a: Record<string, unknown>, sourceAt?: number) {
    const text = oneLine(a.text, PREFS.textMax);
    if (!text) throw new Error('text 不能为空：写一句要记下的偏好或约定');
    const topic = cleanTopic(a.topic);
    const now = Date.now();
    const item = this.d.memory.editPrefs(acc, (list) => {
      const why = askBlocked(list, text, topic);
      if (why) throw new Error(why);
      const replaces = a.replaces ? String(a.replaces) : undefined;
      return addPref(list, { text, topic, status: 'pending', source: 'ask', sourceAt, ...(replaces ? { replaces } : {}) }, now).item;
    });
    const options: SupOption[] = [
      { label: '记下', pref: { id: item.id, act: 'keep' } },
      { label: '不用', pref: { id: item.id, act: 'skip' } },
    ];
    this.d.appendSup(acc, { kind: 'sup_msg', title: '要不要记下来？', detail: text, text: `要不要记下来：${text}`, options });
    this.d.changed(acc);
    return { ok: true, note: '已经在聊天里问用户了（【记下】【不用】按钮），用户点了记下才算数。不要再在回答里重复问' };
  }

  /** 你点了“要不要记下来”的按钮：relay 自己处理，不交给秘书 */
  option(acc: string, p: NonNullable<SupOption['pref']>) {
    const now = Date.now();
    this.d.memory.editPrefs(acc, (list) => {
      const it = list.find((x) => x.id === p.id);
      if (!it) throw new Error('这条找不到了（可能已经在设置里删了）');
      if (p.act === 'keep') {
        if (it.status === 'confirmed') return it;
        return actPref(list, it.id, 'confirm', now);
      }
      if (it.status === 'pending') return actPref(list, it.id, 'ignore', now);
      if (it.status === 'confirmed') throw new Error('这条已经在设置里确认了，要删请到设置 → 秘书记得的');
      return it;
    });
    this.d.changed(acc);
    return { to: 'pref', note: ACT_NOTE[p.act] ?? '好的' };
  }

  /** 秘书 forget_pref：你说“忘掉……” */
  forget(acc: string, a: Record<string, unknown>) {
    const p = this.d.memory.editPrefs(acc, (list) => actPref(list, String(a.id ?? ''), 'delete', Date.now()));
    this.d.changed(acc);
    return { ok: true, note: `已删掉：“${p.text}”` };
  }

  /** 秘书 update_pref：你说“改成……” */
  update(acc: string, a: Record<string, unknown>) {
    const p = this.d.memory.editPrefs(acc, (list) => actPref(list, String(a.id ?? ''), 'edit', Date.now(), { text: a.text, ...(a.topic != null ? { topic: a.topic } : {}) }));
    this.d.changed(acc);
    return { ok: true, note: `已改成：“${p.text}”` };
  }

  /**
   * 带进输入的一节：只带已确认的（置顶、和 query 相关、最近命中的优先，不超过上限）。
   * markHits：这一轮的话和哪些条目相关就算命中（刷新时间，90 天内不算过时）——只在你发消息的那一轮算。
   */
  section(acc: string, query: string, opts: { tools?: boolean; nonce?: string; markHits?: boolean } = {}): string {
    const list = this.d.memory.prefs(acc);
    const sel = selectPrefs(list, query);
    if (opts.markHits && sel.hits.length) {
      const now = Date.now();
      const hits = new Set(sel.hits);
      // 一天内命中过的不再写盘
      if (list.some((p) => hits.has(p.id) && now - p.at > 24 * 3600_000))
        this.d.memory.editPrefs(acc, (l) => {
          for (const p of l) if (hits.has(p.id)) p.at = now;
        });
    }
    return prefsSection(sel, opts);
  }

  // ---------- 后台提炼 ----------

  /** 现在该不该提炼、这次处理哪些消息（events：秘书聊天的全部事件，按 seq 升序） */
  plan(acc: string, events: SessionEvent[], now = Date.now()): ExtractPlan | undefined {
    const meta = this.d.memory.prefMeta(acc);
    if (meta.failAt && now - meta.failAt < PREFS.extractRetryMs) return undefined; // 上次失败了：隔一阵再试
    const list = this.d.memory.prefs(acc);
    const cursor = meta.extractSeq ?? 0;
    const fresh = events.filter((e) => e.seq > cursor && typed(e)) as Extract<SessionEvent, { kind: 'user' }>[];
    const compact = needsCompaction(list);
    const lastUser = [...events].reverse().find(typed);
    // 第一次（从没提炼过）：以前的聊天整体过一遍，不用等 20 条 / 10 分钟
    const history = meta.extractSeq == null && fresh.length > 0;
    if (!history && !extractDue({ newCount: fresh.length, lastUserAt: lastUser?.ts, now, meta, compact })) return undefined;
    // 你正在说话（最后一条在 10 分钟内）、没到 20 条：不提炼（只有合并时可以）
    const batch = fresh.slice(0, PREFS.extractBatch);
    const msgs = batch.map((e) => ({ seq: e.seq, ts: e.ts, text: e.text }));
    if (!msgs.length && !compact) return undefined;
    // 这批之后还有：进度推到这批最后一条；否则推到聊天的最后一条（中间不是你的消息的也跳过）
    const upto = fresh.length > batch.length ? batch.at(-1)!.seq : Math.max(cursor, events.at(-1)?.seq ?? cursor);
    return { msgs, upto, compact: compact && now - (meta.compactAt ?? 0) >= PREFS.compactEveryMs, history };
  }

  prompt(acc: string, plan: ExtractPlan, now: number, tz: string): string {
    return buildExtractPrompt({ now, tz, msgs: plan.msgs, list: this.d.memory.prefs(acc), compact: plan.compact, history: plan.history });
  }

  /** submit_prefs：写进库、推进进度 */
  submit(acc: string, plan: ExtractPlan, args: Record<string, unknown>) {
    const now = Date.now();
    const r = this.d.memory.editPrefs(acc, (list, meta) => {
      const res = applyExtract(list, { items: args.items, merges: plan.compact ? args.merges : undefined }, plan.msgs, now);
      meta.extractSeq = Math.max(meta.extractSeq ?? 0, plan.upto);
      meta.extractAt = now;
      meta.failAt = undefined;
      if (plan.compact) meta.compactAt = now;
      return res;
    });
    this.d.changed(acc);
    return { ok: true, ...r };
  }

  /** 这一轮没提交（出错、模型没调 submit_prefs）：隔一阵再试，不推进进度 */
  failed(acc: string) {
    this.d.memory.editPrefs(acc, (_l, meta) => {
      meta.failAt = Date.now();
    });
  }

  /** 设置页的“待确认”数（入口上显示） */
  pendingCount(acc: string): number {
    return this.d.memory.prefs(acc).filter((p: PrefItem) => p.status === 'pending').length;
  }
}
