// 用户在事项页直接拍板 / 改方向，Awen 马上接住（12-23 用户定的“在哪说都算数”）。
// 起因 #536：用户在事项页回了「三处都补」，事项从“只读查”变成了“改代码 + 发版”，Awen 要等执行 AI 下一轮出结果才知道。
// 和 pageasks.ts 的分工：那边管“这句话有没有人回”，这里管“这句话 Awen 知道了没有、她该管的要不要动”：
//  - 用户在事项页说了话、点了要他拍板的卡片：先记进事项（workLog.pageTalk），攒 settleMs 一起叫她看一次；执行 AI 照常收到、照常干，不等她。
//  - 给她的只有事实：他说了什么、在回答哪句、事项现在的目标终点、用户别的在办事项。改目标、挂卡片、另开事项这些由她定，这里不替她判断。
//  - 她看过了，这句在账上就有着落（ledger 的 seen）；事项交差时把他在这里说过的话带上（talkLines）。
//  - 省额度：用“事项有动静时看一眼”那档型号；几句合成一次；她在别处已经看过这句的不再单独叫。
// 这里是规则和流程，不依赖 server 状态；server.ts 只接线。
import type { PageTalk, SessionEvent, TaskInfo, WorkLog } from '../../shared/protocol';
import type { QuoteRef } from '../../shared/quote';
import { splitQuoted } from '../../shared/quote';
import { userSource } from './askdedup';
import { ledgerAdd } from './ledger';
import { knownDecision, parseDecision, type ManagerDecision } from './manager';
import { msgKind } from './userturn';

const num = (name: string, def: number) => Number(process.env[name]) || def;
export const PAGEREVIEW = {
  /** 他说完这么久没再说，就叫她看（连着说几句的合成一次） */
  settleMs: num('AWEN_REVIEW_SETTLE_MS', 8_000),
  /** 普通对话事项（无终点）合并连续聊天的静默窗口，避免高频唤醒浪费额度 */
  chatSettleMs: num('AWEN_REVIEW_CHAT_SETTLE_MS', num('AWEN_REVIEW_SETTLE_MS', 20_000)),
  /** 一直在说：最多攒这么久 */
  maxWaitMs: num('AWEN_REVIEW_MAX_WAIT_MS', 60_000),
  /** 没叫醒：隔多久再来（每次翻 4 倍） */
  retryMs: num('AWEN_REVIEW_RETRY_MS', 60_000),
  maxTries: 3,
  tickMs: num('AWEN_REVIEW_TICK_MS', 5_000),
  /** 每个事项记最近几句；交差时带最近几句 */
  keep: 20,
  show: 8,
  /** 给她看几个别的在办事项（同项目的在前） */
  others: 12,
};

const one = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};
const body = (text: string) => splitQuoted(text).body.split('\n\n📎 附件：')[0].trim();

/** 叫醒她时写的原因：只说发生了什么、这次系统会执行哪些 */
export const TALK_WHY = '用户刚在事项页发了话（justSaid；re 是他在回答的那句）。这不是一轮结束：他的原话事项会话已经收到，正照着处理，也会自己回他。' +
  '叫你是让你马上知道这件事变成什么样了：goal、endpoint 是系统里现在记着的，他说了话也不会自动变，和他的话对不上时写 edit_task 才会改（依据就是 userJustSaid；没有 endpoint 的普通对话事项只可改 goal）；others 是用户别的在办事项，看得出有没有冲突、重叠；还有没有对外、花钱、收不回来又没经他点头的。' +
  '如果他顺口提到了超出当前事项的事（如对 Awen 产品的反馈/bug、跨事项协调、记待办/规矩、或要主聊天 Awen 接手确认的事），写进 to_awen，系统会马上叫醒主聊天 Awen 按用户规矩处理（可直接用工具办，或在主聊天发消息/带按钮跟用户确认），不打断当前事项。' +
  'action 写 none，照样可以带 edit_task、user_ask、to_awen 这些；continue、done、restart_agent 这次不执行。他说这个事项停掉、或并进别的事项的，写 "close":{"reason":"一句理由","taken_by":"#编号，被哪个事项接手的才写"}，系统马上停下执行会话、关掉它，并在聊天里告诉他一句（系统会核对他的话里真说了）。事项会话看不到别的事项，有它不知道的情况（比如哪个事项正在改同一处）写进 heads_up，系统马上插给它；他的原话它有了，不写。格式：{"action":"none","reason":"你看到了什么、动了什么","edit_task":{…},"to_awen":"可不写","heads_up":"可不写，80 字内"}';

/** 她要提醒执行 AI 的一句（别的事项的情况），不是指令 */
export function headsUp(raw: string): string {
  try { const v = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).heads_up; return typeof v === 'string' ? one(v, 160) : ''; } catch { return ''; }
}

/** 整条就是执行 AI 给的选项之一、或没说清时卡片上的“继续”：点按钮发的 */
export const pickedOption = (text: string, pending?: { options?: string[] }) =>
  !!pending && (!!pending.options?.some(o => o.trim() === text.trim()) || text.trim() === '继续');

/** 他这句是在回答哪句：会话正等他定的问题；没有的话，执行 AI 紧挨着的那段话最后在问什么 */
export function askedBefore(events: readonly SessionEvent[], pending?: { kind?: string; text?: string }): string | undefined {
  if (pending && (pending.kind === 'decision' || pending.kind === 'blocked') && pending.text?.trim()) return one(pending.text, 160);
  for (const e of [...events].reverse()) {
    if (e.kind === 'user') return;
    if ((e.kind !== 'text' && e.kind !== 'report') || !e.text?.trim()) continue;
    const q = e.text.trim().slice(-400).match(/[^。！!？?\n]*[？?]/g)?.at(-1);
    return q ? one(q.replace(/^[\s\-*#>]+/, ''), 160) : undefined;
  }
}

/** 他在事项页说过、已经到了执行 AI 手里的话（交差时带上，一句一行） */
export function talkLines(t: Pick<TaskInfo, 'workLog' | 'reopened'>, at: (ts: number) => string): string[] {
  return (t.workLog?.pageTalk ?? []).filter(x => x.seq && x.at >= (t.reopened?.at ?? 0)).slice(-PAGEREVIEW.show)
    .map(x => `${at(x.at)} 「${one(x.text, 160)}」${x.re ? `（在回答：${one(x.re, 100)}）` : ''}`);
}

/** 交差消息里系统附的一行：他在事项里拍过的板（回答了问题的、让目标 / 终点变了的；随口问的不算） */
export function decidedInTask(t: Pick<TaskInfo, 'workLog' | 'reopened'>): string {
  const list = (t.workLog?.pageTalk ?? []).filter(x => x.seq && (x.re || x.moved) && x.at >= (t.reopened?.at ?? 0)).slice(-3);
  return list.length ? `你在事项里定过：${list.map(x => `「${one(x.text.replace(/^（待你处理）/, ''), 80)}」`).join('、')}` : '';
}

/** 用户别的在办事项（同项目的在前），给她看有没有冲突 */
export function otherTasks(list: readonly TaskInfo[], t: TaskInfo): string[] {
  const same = (x: TaskInfo) => (!!t.projectKey && x.projectKey === t.projectKey) || (!!t.project && x.project === t.project);
  return list.filter(x => x.id !== t.id && x.direct && x.status !== 'closed')
    .sort((a, b) => Number(same(b)) - Number(same(a)) || b.updatedAt - a.updatedAt).slice(0, PAGEREVIEW.others)
    .map(x => `${x.no ? `#${x.no} ` : ''}「${x.title}」${x.project ? `（${same(x) ? '同一个项目 ' : ''}${x.project}）` : ''}${x.goal ? `目标：${one(x.goal, 120)}` : ''}${x.takenOver ? `；已由 #${x.takenOver.no ?? ''} 接手` : x.pauseState ? '；已暂停' : x.statusText ? `；${one(x.statusText, 60)}` : ''}`);
}

export interface OwnWords { seq: number; text: string; queued?: boolean }
export interface PageReviewDeps {
  tasks: { accounts(): string[]; list(acc: string): TaskInfo[]; get(acc: string, id: string): TaskInfo | undefined; ofSession(acc: string, sid: string): TaskInfo | undefined; lead(acc: string, id: string, patch: { workLog: WorkLog }): unknown };
  events(sid: string): SessionEvent[];
  /** 还排着队、没发给执行 AI 的消息 */
  queued(acc: string, sid: string): { id: string; text: string }[];
  /** 先别叫（暂停着、在通话、她正在判断这个事项的别的动静） */
  hold(acc: string, t: TaskInfo): boolean;
  /** 叫她看一次；叫不醒返回 undefined */
  ask(acc: string, t: TaskInfo, own: OwnWords, extra: { why: string; justSaid: { at: number; text: string; re?: string }[]; others: string[] }): Promise<string> | undefined;
  /** 照她的决定办，返回办了什么（记账用）；moved 改了目标 / 终点 */
  act(acc: string, t: TaskInfo, d: ManagerDecision, own: OwnWords, quote: QuoteRef | undefined, note: string): { did: string[]; was?: PageTalk['was'] };
  /** 她照一句排队的话改了目标 / 终点，他又把那句撤回 / 改掉了：改回去（之后又变过的不动） */
  undo(acc: string, t: TaskInfo, was: NonNullable<PageTalk['was']>): void;
  /** 点按钮发的那条：不欠回音（pageasks.ts） */
  answered(acc: string, id: string, seq: number): void;
  /** 这句她看过了：以后的判断不再当“刚说的” */
  looked(acc: string, t: TaskInfo, seq: number): void;
}

export class PageReviews {
  private asking = new Map<string, string>();
  /** 她的电脑没开：什么时候再试（只在内存里，不为这个改事项） */
  private later = new Map<string, number>();
  constructor(private d: PageReviewDeps) {}

  private log(acc: string, id: string): WorkLog { return this.d.tasks.get(acc, id)?.workLog ?? { actions: [] }; }
  private save(acc: string, id: string, list: PageTalk[]) { this.d.tasks.lead(acc, id, { workLog: { ...this.log(acc, id), pageTalk: list.slice(-PAGEREVIEW.keep) } }); }
  private patch(acc: string, id: string, ids: string[], p: (x: PageTalk) => Partial<PageTalk>) {
    this.save(acc, id, (this.log(acc, id).pageTalk ?? []).map(x => ids.includes(x.id) ? { ...x, ...p(x) } : x));
  }

  /** 他在事项页说了一句 / 点了按钮（picked；review 为 false 的只记下、不叫她看），已经交给执行 AI（或排上队）。re 要在交出去之前取（交出去问题就清了） */
  said(acc: string, id: string, text: string, re: string | undefined, now = Date.now(), picked = false, review = true) {
    const t = this.d.tasks.get(acc, id), words = body(text);
    if (!t?.direct || !words) return;
    if (!picked && msgKind({ text }) === 'ack' && (!re || !t.handoff)) return; // “好的”“谢谢”，没人在问他或普通对话里纯附和，不唤醒省额度
    // 直接发出去的，时间线里已经有了；排队的记下是排队里哪一条，发出去时再对上（heard）
    const q = this.d.queued(acc, t.sessionIds[0]).filter(x => x.text.includes(words)).at(-1);
    const own = q ? [] : this.d.events(t.sessionIds[0]).filter(e => e.kind === 'user');
    const ev = own.filter(e => e.kind === 'user' && e.text.includes(words)).at(-1) ?? (picked ? own.at(-1) : undefined); // 定稿按钮发出去的是换成的一整段实现说明
    const skipReview = !review || (picked && !t.handoff);
    this.add(acc, id, { at: now, text: one(words, 1500), ...(re ? { re } : {}), ...(ev ? { seq: ev.seq } : {}), ...(q ? { qid: q.id } : {}), ...(picked ? { picked: true as const } : {}), ...(skipReview ? { seen: now } : {}) }, t.handoff ? PAGEREVIEW.settleMs : PAGEREVIEW.chatSettleMs);
    if (picked && ev) this.d.answered(acc, id, ev.seq);
  }
  private add(acc: string, id: string, x: Omit<PageTalk, 'id'>, settleMs = PAGEREVIEW.settleMs) {
    const list = this.log(acc, id).pageTalk ?? [];
    this.save(acc, id, [...list, { id: `${x.at}-${Number(list.at(-1)?.id.split('-')[1] ?? -1) + 1}`, ...x }]);
    setTimeout(() => this.check(acc, id), settleMs + 50).unref?.();
  }

  /** 排着队的那句他改了字（text）/ 撤回了：之前照它改的先改回去；改过的当新的一句重新看 */
  requeued(acc: string, sid: string, q: { id: string; text: string }, text?: string) {
    const t = this.d.tasks.ofSession(acc, sid);
    if (!t?.direct || t.sessionIds[0] !== sid) return;
    const list = this.log(acc, t.id).pageTalk ?? [];
    const old = list.find(x => x.qid === q.id && !x.seq) ?? list.find(x => !x.seq && x.text === one(body(q.text), 1500));
    if (old) {
      this.save(acc, t.id, list.filter(x => x.id !== old.id));
      if (old.was) this.d.undo(acc, t, old.was);
      if (old.seen) this.note(acc, t.id, 'system', `用户把排队的「${one(old.text, 50)}」${text ? '改了' : '撤回了'}${old.was ? '，照它改的目标、终点也改回去了' : ''}`);
    }
    const words = text && body(text);
    if (words && msgKind({ text }) !== 'ack') this.add(acc, t.id, { at: Date.now(), text: one(words, 1500), qid: q.id, ...(old?.re ? { re: old.re } : {}) }, t.handoff ? PAGEREVIEW.settleMs : PAGEREVIEW.chatSettleMs);
  }

  /** 排队的话发给执行 AI 了：对上是时间线里哪一条 */
  heard(acc: string, sid: string, e: SessionEvent) {
    if (e.kind !== 'user' || e.coordination || !userSource(e.source) || (e.via !== 'queue' && e.via !== 'now')) return;
    const t = this.d.tasks.ofSession(acc, sid);
    if (!t?.direct || t.sessionIds[0] !== sid || !t.workLog?.pageTalk?.some(x => !x.seq)) return;
    const flat = one(e.text, 1e6), waiting = this.d.queued(acc, sid).map(q => q.id);
    const hit = t.workLog.pageTalk.filter(x => !x.seq && !waiting.includes(x.qid ?? '') && flat.includes(x.text.replace(/…$/, '')));
    if (!hit.length) return;
    this.patch(acc, t.id, hit.map(x => x.id), () => ({ seq: e.seq, was: undefined }));
    // 这条里全是点按钮发的（没和他打的字合在一起）：不欠回音
    if (hit.every(x => x.picked) && (e.merged ?? 1) <= hit.length) this.d.answered(acc, t.id, e.seq);
    if (hit.every(x => x.seen)) { this.d.looked(acc, t, e.seq); this.mark(acc, t.id, [e.seq]); }
  }

  /** 账上这几句：Awen 看过了 */
  private mark(acc: string, id: string, seqs: number[]) {
    const w = this.log(acc, id);
    this.d.tasks.lead(acc, id, { workLog: { ...w, ledger: (w.ledger ?? []).map(e => e.by === 'page' && e.seq && seqs.includes(e.seq) ? { ...e, seen: true as const } : e) } });
  }
  private done(acc: string, id: string, list: PageTalk[]) {
    const ids = list.map(x => x.id);
    this.patch(acc, id, ids, () => ({ seen: Date.now(), triedAt: undefined }));
    this.mark(acc, id, (this.log(acc, id).pageTalk ?? []).flatMap(x => ids.includes(x.id) && x.seq ? [x.seq] : []));
  }

  private fresh(acc: string, t: TaskInfo): PageTalk[] { return (this.log(acc, t.id).pageTalk ?? []).filter(x => !x.seen); }

  check(acc: string, id: string, now = Date.now()) {
    const t = this.d.tasks.get(acc, id);
    if (!t?.direct || !t.sessionIds[0]) return;
    if (now < (this.later.get(id) ?? 0) || this.asking.has(id) || [...this.asking.values()].includes(acc) || this.d.hold(acc, t)) return;
    const list = this.fresh(acc, t);
    if (!list.length) return;
    // 事项已经收尾了 / 她判断别的动静时已经看过这几句：不再单独叫
    if (t.status === 'closed' || list.every(x => x.seq && x.seq <= (t.workLog?.taskEditSeq ?? 0))) return this.done(acc, id, list);
    const settle = t.handoff ? PAGEREVIEW.settleMs : PAGEREVIEW.chatSettleMs;
    if (now - list.at(-1)!.at < settle && now - list[0].at < PAGEREVIEW.maxWaitMs) return;
    const tries = Math.max(...list.map(x => x.tries ?? 0)), tried = Math.max(...list.map(x => x.triedAt ?? 0));
    if (tried && now - tried < PAGEREVIEW.retryMs * 4 ** Math.max(0, tries - 1)) return;
    if (list.every(x => (x.tries ?? 0) >= PAGEREVIEW.maxTries)) {
      this.done(acc, id, list);
      return this.note(acc, id, 'system', `用户在事项页说的${this.names(list)}，这会儿没叫醒 Awen，等这一轮结束时一起看`);
    }
    void this.run(acc, t, list, now).catch(err => console.warn('[pagereview] 叫 Awen 看用户的话失败', id, err));
  }
  private names(list: PageTalk[]) { return list.map(x => `「${one(x.text, 50)}」`).join('、'); }
  private note(acc: string, id: string, by: 'awen' | 'system', text: string) { this.d.tasks.lead(acc, id, { workLog: ledgerAdd(this.log(acc, id), { by, text }) }); }

  private async run(acc: string, t: TaskInfo, list: PageTalk[], now: number) {
    const ids = list.map(x => x.id), { generation } = t;
    this.asking.set(t.id, acc);
    try {
      const own: OwnWords = { seq: Math.max(...list.map(x => x.seq ?? 0)), text: list.map(x => x.text).join('\n'), ...(list.at(-1)!.seq ? {} : { queued: true }) };
      const answer = this.d.ask(acc, t, own, { why: TALK_WHY, justSaid: list.map(x => ({ at: x.at, text: x.text, ...(x.re ? { re: x.re } : {}) })), others: otherTasks(this.d.tasks.list(acc), t) });
      // 她的电脑没开 / 在更新：不算叫过，过会儿再来
      if (!answer) return void this.later.set(t.id, now + PAGEREVIEW.retryMs);
      this.later.delete(t.id);
      console.log('[pagereview] 叫 Awen 看用户在事项页说的', t.id, `${list.length} 句`);
      this.patch(acc, t.id, ids, x => ({ tries: (x.tries ?? 0) + 1, triedAt: now }));
      const raw = await answer;
      const cur = this.d.tasks.get(acc, t.id);
      if (!cur || cur.status === 'closed' || cur.pauseState || cur.generation !== generation) return;
      if (!raw?.trim() || !knownDecision(raw)) return;
      const left = this.fresh(acc, cur);
      // 等她的时候他又说了 / 撤回了：这次作废，连新的一起再看（一直在说的，第二次就照办，不没完没了）
      if ((left.some(x => !ids.includes(x.id)) && !list.some(x => x.tries)) || !ids.every(i => left.some(x => x.id === i)))
        return this.patch(acc, t.id, ids, () => ({ triedAt: undefined }));
      const d = parseDecision(raw), last = left.filter(x => ids.includes(x.id)).at(-1)!;
      const seq = Math.max(...left.filter(x => ids.includes(x.id)).map(x => x.seq ?? 0));
      const { did, was } = this.d.act(acc, cur, d, { ...own, seq, queued: !last.seq }, last.seq ? { seq: last.seq, role: 'user', text: last.text, ts: last.at, taskId: t.id } : undefined, headsUp(raw));
      if (was) this.patch(acc, t.id, ids, x => ({ moved: true, ...(x.seq ? {} : { was }) }));
      if (seq) this.d.looked(acc, cur, seq);
      this.done(acc, t.id, list);
      const why = 'reason' in d && d.reason ? d.reason : '';
      this.note(acc, t.id, 'awen', `接住了用户在事项页说的${this.names(list)}：${[did.join('、') || '不用另外动', why].filter(Boolean).join('。')}`);
      console.log('[pagereview] 看过了', t.id, d.editTask ? '要改事项' : '', d.action, did.join('、'), why);
    } finally { this.asking.delete(t.id); }
  }

  tick(now = Date.now()) {
    for (const acc of this.d.tasks.accounts()) for (const t of [...this.d.tasks.list(acc)])
      if (t.workLog?.pageTalk?.some(x => !x.seen)) this.check(acc, t.id, now);
  }
}
