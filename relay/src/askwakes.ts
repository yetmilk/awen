// 「待你处理」没处理就叫醒 Awen、照规矩来聊天喊用户：接到 server.ts 上（规则在 askwake.ts）。
import type { SessionEvent, SessionEventBody, SessionMeta, TaskInfo } from '../../shared/protocol';
import type { UserAsk } from '../../shared/userask';
import { ASKWAKE, arm, askWakeNote, askWakeStep, callBlocked, citedRule, pendingKey, remindHint, type AskCard } from './askwake';
import { timedAsk } from './askdedup';
import type { TodoWakes, WakeDue } from './todowake';
import type { UserAsks } from './userasks';

export interface AskWakesDeps {
  asks: UserAsks;
  wakes: TodoWakes;
  accounts(): string[];
  sessions(acc: string): SessionMeta[];
  taskOf(acc: string, s: SessionMeta): TaskInfo | undefined;
  task(acc: string, id: string): TaskInfo | undefined;
  /** 执行 AI 停下来问的，正摆在用户面前（不在 Awen 手里、不是系统状态） */
  shown(acc: string, s: SessionMeta): boolean;
  /** Awen 正在判断这个事项 */
  judging(t: TaskInfo): boolean;
  key(a: UserAsk): string;
  doc(acc: string): string;
  /** 这张卡所在的项目在规矩里的几个叫法 */
  names(acc: string, sessionId: string, taskId?: string): string[];
  chat(acc: string): SessionEvent[];
  /** Awen 的电脑认得这几个新字段（旧的叫醒了也说不出来） */
  ready(acc: string): boolean;
  fmt(acc: string, ts: number): string;
  saveSessions(): void;
  start(acc: string): void;
}

export class AskWakes {
  constructor(private d: AskWakesDeps) {}

  /** 正等用户处理的卡片。同一事项的执行 AI 已经在等用户时，页面上只有那一张（needslist.ts），挂着的没时效的不算 */
  cards(acc: string, hidden = false): AskCard[] {
    const out: AskCard[] = [], asking = new Set<string>();
    for (const s of this.d.sessions(acc)) {
      const p = s.pending;
      if (!p || s.archivedAt || p.sys || p.expiry === 'expired' || (!hidden && !this.d.shown(acc, s))) continue;
      const t = this.d.taskOf(acc, s);
      if (t?.status === 'closed') continue;
      asking.add(s.id);
      out.push({ key: pendingKey(s.id, p), id: 's:' + s.id, sessionId: s.id, ...(t ? { taskId: t.id } : {}), title: p.text, since: p.shownAt ?? p.since, ...(p.expiresAt ? { expiresAt: p.expiresAt } : {}), rec: p });
    }
    for (const a of this.d.asks.list(acc)) {
      if (a.state !== 'open' || (!hidden && asking.has(a.sessionId) && (a.by === 'awen' || a.by === 'direct') && !timedAsk(a))) continue;
      out.push({ key: a.wake?.called ?? this.d.key(a), id: a.id, sessionId: a.sessionId, ...(a.taskId ? { taskId: a.taskId } : {}), title: a.title, since: a.wake?.from ?? a.since, ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}), rec: a });
    }
    return out;
  }
  /** list_asks 里的 id 或 key 找那一张 */
  find(acc: string, id: unknown): AskCard | undefined {
    const q = String(id ?? '').trim();
    return q ? this.cards(acc).find(c => c.id === q || c.key === q) : undefined;
  }
  /** 这个事项最后挂的那一张 */
  ofTask(acc: string, t: TaskInfo): AskCard | undefined {
    return this.cards(acc).filter(c => c.taskId === t.id).sort((a, b) => a.since - b.since).at(-1);
  }

  /** 她照抄的规矩是不是真有；不是哪个事项的只认通用一节 */
  rule(acc: string, said: unknown, at?: { sessionId: string; taskId?: string }): string | undefined {
    return citedRule(this.d.doc(acc), said, at ? this.d.names(acc, at.sessionId, at.taskId) : []);
  }
  blocked(acc: string, key: string | undefined): string | undefined {
    return callBlocked(this.d.chat(acc), key, Date.now());
  }

  private save(acc: string, c: AskCard) {
    if ('state' in c.rec) this.d.asks.touch(acc);
    else this.d.saveSessions();
  }
  /** 她看过这张了；min 是过多久没处理再叫。没挂上返回原因 */
  seen(acc: string, c: AskCard, min?: number, user = false): string | undefined {
    c.rec.wake = { ...c.rec.wake, seen: true };
    const why = min ? arm(c.rec, min, Date.now(), user) : undefined;
    this.save(acc, c);
    return why;
  }
  /** 在聊天里带着它喊过了：处理完要在那条下面记一笔 */
  called(acc: string, c: AskCard) {
    c.rec.wake = { ...c.rec.wake, seen: true, called: c.key };
    this.save(acc, c);
  }

  tick(now = Date.now()) {
    for (const acc of this.d.accounts()) {
      const cards = this.cards(acc);
      if (!cards.length) continue;
      const doc = this.d.doc(acc), ready = this.d.ready(acc);
      const task = (c: AskCard) => (c.taskId ? this.d.task(acc, c.taskId) : undefined);
      const hits = askWakeStep(cards, now, {
        // 电脑端太旧（叫醒了也喊不出来）、事项暂停着：等行了再说
        quiet: c => { const t = task(c); return !ready || !!t?.pauseState || (!!t && this.d.judging(t)); },
        look: c => remindHint(doc, this.d.names(acc, c.sessionId, c.taskId)),
      });
      if (!hits.length) continue;
      const chat = this.d.chat(acc);
      // 先记要叫的、再存“叫过了”：中间断电最多多记一次，同一张卡没看完的不会重复（todowake.ts ask）
      for (const { card, why } of hits) {
        const calls = chat.filter(e => e.kind === 'sup_msg' && e.askCard === card.key).length;
        this.d.wakes.ask(acc, { key: card.key, taskId: card.taskId, user: card.rec.wake?.user, note: askWakeNote(card, why, now, ts => this.d.fmt(acc, ts), calls) }, now);
        this.save(acc, card);
        console.log('[askwake]', acc, card.id, why === 'late' ? '到点还没处理，叫 Awen' : '还没定要不要提醒，叫 Awen 看一眼');
      }
      this.d.start(acc);
    }
  }

  /** 叫她之前再核对一次：卡片没了的、已经喊过了的（那一轮跑到一半重启）不叫 */
  prune(acc: string) {
    if (!this.d.wakes.pending(acc).some(x => x.kind === 'ask')) return;
    const live = new Set(this.cards(acc).map(c => c.key)), chat = this.d.chat(acc);
    const said = (x: WakeDue) => chat.some(e => e.kind === 'sup_msg' && e.askCard === x.ask && e.ts >= x.at);
    // 只是暂时没摆出来的（执行 AI 又停下来问了别的）：放回卡片上，重新摆出来时再叫
    const all = this.cards(acc, true);
    for (const x of this.d.wakes.pending(acc)) {
      const c = x.kind === 'ask' && !live.has(x.ask!) && !said(x) ? all.find(y => y.key === x.ask) : undefined;
      if (c) { c.rec.wake = { ...c.rec.wake, at: Date.now(), ...(x.user ? { user: true as const } : {}) }; this.save(acc, c); }
    }
    this.d.wakes.dropAsks(acc, x => !live.has(x.ask!) || said(x));
  }
  /** 叫醒的那一轮几次都没跑成：过一阵再叫，不丢 */
  lost(acc: string, x: WakeDue) {
    const c = x.kind === 'ask' ? this.cards(acc).find(y => y.key === x.ask) : undefined;
    if (c) this.seen(acc, c, ASKWAKE.retryMs / ASKWAKE.minuteMs, !!x.user);
  }
}

/** 聊天里喊他的那条 */
export const callMsg = (text: string, title: string, rule: string, c: AskCard | undefined, taskId?: string): Extract<SessionEventBody, { kind: 'sup_msg' }> =>
  ({ kind: 'sup_msg', text, title, byRule: rule, ...(c ? { askCard: c.key } : taskId ? { taskCards: [taskId] } : {}), voiced: true });
