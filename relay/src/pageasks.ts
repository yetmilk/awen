// 用户直接在事项页说的话也要有回音（12-23 用户定的“事事有回应”）。
// 起因：#453 他在事项页问“为啥测试服还往群里发”，执行 AI 改了 Jenkinsfile、之后一直在定时等构建，两个多小时一句没回，这件事就掉了。
// 以前只有他在聊天里说、Awen 转给事项的话记账（ledger.ts）；现在事项页里直接说的记进同一本账（by: 'page'）：
//  - 执行 AI 那一轮结束时系统核对：说了话 / 交了汇报就算回了；只动手没说话的算没回。一轮一直不结束的（挂着等构建），隔 lateMs 也核对一次。
//  - 没回的叫醒 Awen 一次（攒了几句一起）：她替执行 AI 在事项页回一句；答不上来或要用户定的挂进“待你处理”；叫不醒的重试几次，最后系统照实说一句。
//  - 补的回音不加红点、不推送；用户不在事项页、过了 graceMs 还没回去看，才在 Awen 聊天里提一句（同一事项几句合成一条）。
// 这里是规则和流程，不依赖 server 状态；server.ts 只接线。
import type { LedgerEntry, PageEcho, SessionEvent, SessionEventBody, TaskInfo, WorkLog } from '../../shared/protocol';
import type { QuoteRef } from '../../shared/quote';
import type { AwenUserAskSpec } from './awenasks';
import { ledgerAdd } from './ledger';
import { knownDecision, parseDecision } from './manager';
import { quoteOf } from './quote';
import { msgKind } from './userturn';

const num = (name: string, def: number) => Number(process.env[name]) || def;
export const PAGEASK = {
  /** 执行 AI 还在跑、一直没说话：隔多久核对一次（同一句只看一次） */
  lateMs: num('AWEN_PAGE_LATE_MS', 15 * 60_000),
  /** 一轮结束后等一下再看：接着的下一轮、Awen 看下一步的那次判断先走 */
  settleMs: num('AWEN_PAGE_SETTLE_MS', 5_000),
  /** 没叫醒 / 她让执行 AI 去答还没答：隔多久再来 */
  retryMs: num('AWEN_PAGE_RETRY_MS', 3 * 60_000), // 每次再翻 4 倍
  /** 为同一句最多叫她几次，之后系统照实说一句 */
  maxTries: 3,
  /** 补的回音他多久没看，才在聊天里提 */
  graceMs: num('AWEN_PAGE_GRACE_MS', 3 * 60_000),
  tickMs: num('AWEN_PAGE_TICK_MS', 20_000),
  /** 上线前说的、还没回音的，往回补记多久；一直叫不到她（电脑没开）也最多等这么久，之后照实说一句 */
  backfillMs: 24 * 3600_000,
  /** 补记最多几个事项（最近的），别一上线就刷屏 */
  backfillMax: 5,
};

const one = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};

const ownSaid = (e: SessionEventBody) => e.kind === 'user' && !e.coordination && (!e.source || e.source === 'user');

/** 用户本人在事项页里说的一句（点卡片按钮、Awen 转的、系统发的不算；“好的”“谢谢”不用回） */
export function pageSaid(e: SessionEventBody): e is Extract<SessionEventBody, { kind: 'user' }> {
  return e.kind === 'user' && ownSaid(e) && !e.retryAfterError && msgKind(e) !== 'ack';
}

/** 动手前的交代：“我先看看……”“接下来改……”“……：”，不是给他的答复 */
const LEAD_IN = /^(?:好的?[，。,]?|收到[，。,]?|明白[，。,]?)?(?:我(?:先|来|去|再|这就|现在)|先|让我|接下来|下一步|现在(?:去|来|开始|改|看)|开始|继续|Iwill|I'll|Letme|Now|First)|[:：]$/i;

/** seq 那句之后执行 AI 有没有回过话：交了汇报、写了正文。只在动手前交代一句“我先看看……”的不算 */
export function replied(events: readonly SessionEvent[], seq: number): boolean {
  let lead = false;
  for (const e of events) {
    if (e.seq <= seq) continue;
    if (e.kind === 'report' && e.text?.trim()) return true;
    if (e.kind === 'result' && e.ok && e.summary?.trim()) return true;
    if (e.kind === 'text') {
      const t = e.text.replace(/<br\s*\/?>|\s/gi, '');
      if (t.length >= (LEAD_IN.test(t) ? 200 : 40)) return true;
      if (t) lead = true;
    } else if (e.kind === 'tool') lead = false;
    // 这一轮到此为止（插话除外）：最后那句就是给他的话
    // 停止 / 掉线 / 报错打断的不是说完了；还在跑时最后那句也先不算，说不定正要接着动手
    else if (e.kind === 'error' || (e.kind === 'status' && (e.state === 'stopped' || e.state === 'error'))) lead = false;
    else if (lead && ((e.kind === 'status' && e.state !== 'running') || (e.kind === 'user' && !e.now))) return true;
  }
  return false;
}

/** 说完那句以后，执行 AI 的一轮已经结束过 */
const turnOver = (events: readonly SessionEvent[], seq: number) => events.some(e => e.seq > seq && e.kind === 'status' && e.state !== 'running');

/** 执行 AI 在那之后动了什么（对话记录里没有工具调用，只动手不说话的那一轮全在这里）。太长时先去掉早的输出，再去掉早的步骤，改文件的留着 */
export function stepsSince(events: readonly SessionEvent[], seq: number, max = 7000): string[] {
  const rows: { head: string; out: string; edit: boolean }[] = [];
  const by = new Map<string, (typeof rows)[number]>();
  for (const e of events) {
    if (e.seq <= seq) continue;
    if (e.kind === 'tool') {
      const i = e.input ?? {};
      const edit = i.old_string != null || i.new_string != null || i.content != null || /^(Edit|Write|MultiEdit|apply_patch|file_change)$/i.test(e.name);
      const what = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? JSON.stringify(i);
      const change = i.new_string != null ? `：把「${one(i.old_string, 300)}」改成「${one(i.new_string, 300)}」` : i.content != null ? `：写入「${one(i.content, 300)}」` : '';
      const row = { head: `${e.name} ${one(what, 300)}${i.description ? `（${one(i.description, 80)}）` : ''}${change}`, out: '', edit };
      rows.push(row);
      by.set(e.id, row);
    } else if (e.kind === 'tool_result') {
      const row = by.get(e.id);
      if (row && e.output?.trim()) row.out = `${e.ok ? '输出' : '出错'}：${one(e.output, 300)}`;
    } else if (e.kind === 'text' && e.text.trim()) rows.push({ head: '说：' + one(e.text, 300), out: '', edit: true });
    else if (e.kind === 'error') rows.push({ head: '报错：' + one(e.message, 300), out: '', edit: true });
    else if (e.kind === 'git') rows.push({ head: '版本记录：' + one(e.text, 200), out: '', edit: true });
  }
  let size = rows.reduce((n, r) => n + r.head.length + r.out.length, 0);
  for (const r of rows) if (size > max) { size -= r.out.length; r.out = ''; }
  const keep = rows.filter(r => r.edit || size <= max || (size -= r.head.length, false));
  return keep.slice(-60).map(r => r.head + (r.out ? ' → ' + r.out : ''));
}

const openPage = (w: WorkLog | undefined, sid?: string) => (w?.ledger ?? []).filter(e => e.by === 'page' && e.open && (!sid || e.sid === sid));
const saidLine = (e: { at: number; text: string }, hhmm: (ts: number) => string) => `${hhmm(e.at)} 说的「${one(e.text, 60)}」`;

/** 叫醒她时写的原因（看下一步的那次判断里有没回的话，也附上） */
export const OWED_WHY = '用户在事项页说的话（owed）执行 AI 只动手没回。say 写你替它回用户的话，系统放在事项页、引用他那几句：几句合成一段，照 did（执行 AI 之后动了什么）和对话直接答他问的，说清楚改了什么、现在到哪了；只说 did 和对话里已经有的，不许诺、不安排新的活';
const OWED_ALONE = '。这次只为补这句回音，不推进度：did 里看得出原因和做法的就直接 say，action 写 none。要他定的、谁都答不上来的，用 user_ask（kind 写 decision）；did 里看不出、只有执行 AI 说得清的，才用 continue 让它去答。';
const OWED_RUNNING = '它还在跑：只是照他说的在办、还没有值得说的，就不写 say，等这一轮结束再看。';
const OWED_IDLE = '真的不用回的（比如他只是知会一声）才可以不写 say。';

export interface PageAskDeps {
  tasks: { accounts(): string[]; list(acc: string): TaskInfo[]; get(acc: string, id: string): TaskInfo | undefined; ofSession(acc: string, sid: string): TaskInfo | undefined; lead(acc: string, id: string, patch: { workLog: WorkLog }): unknown };
  events(sid: string, afterSeq: number): SessionEvent[];
  session(acc: string, sid: string): { id: string; state: string } | undefined;
  /** 执行会话现在：busy 在跑 / 马上接着跑 / 挂着等后台任务；wait 先别动（Awen 正在看、暂停着、在通话）；idle 停着 */
  phase(acc: string, t: TaskInfo, sid: string): 'busy' | 'wait' | 'idle';
  viewing(acc: string, taskId: string): boolean;
  hhmm(acc: string, ts: number): string;
  /** 叫 Awen 判断一次；叫不醒返回 undefined */
  ask(acc: string, t: TaskInfo, sid: string, extra: { why: string; owed: string[]; did: string[] }): Promise<string> | undefined;
  append(sid: string, body: SessionEventBody): void;
  chat(acc: string, body: Extract<SessionEventBody, { kind: 'sup_ack' }>): void;
  card(acc: string, t: TaskInfo, sid: string, spec: AwenUserAskSpec, quote: QuoteRef | undefined): boolean;
  /** 让执行 AI 去答；转不过去（不在线、正等用户处理）返回 false */
  push(acc: string, sid: string, text: string): boolean;
  /** 要用工具办的交给聊天里的她 */
  toAwen(acc: string, t: TaskInfo, text: string): void;
}

export class PageAsks {
  /** 正在叫她看的事项 → 账号（一个账号一次只看一个，不挤占她别的判断） */
  private asking = new Map<string, string>();
  /** 看下一步那次交给她的是哪几句：她的 say 只回这几句 */
  private given = new Map<string, number[]>();
  /** 她的电脑没开：什么时候再试（只在内存里，不为这个改事项） */
  private later = new Map<string, number>();
  constructor(private d: PageAskDeps) {}

  private log(acc: string, id: string): WorkLog { return this.d.tasks.get(acc, id)?.workLog ?? { actions: [] }; }
  private save(acc: string, id: string, w: WorkLog) { this.d.tasks.lead(acc, id, { workLog: w }); }
  private patch(acc: string, id: string, seqs: number[], p: Partial<LedgerEntry> | ((e: LedgerEntry) => Partial<LedgerEntry>)) {
    const w = this.log(acc, id);
    this.save(acc, id, { ...w, ledger: (w.ledger ?? []).map(e => e.by === 'page' && e.open && seqs.includes(e.seq!) ? { ...e, ...(typeof p === 'function' ? p(e) : p) } : e) });
  }
  private close(acc: string, id: string, seqs: number[]) { if (seqs.length) this.patch(acc, id, seqs, { open: false, closedAt: Date.now() }); }
  private note(acc: string, id: string, by: 'awen' | 'system', text: string) { this.save(acc, id, ledgerAdd(this.log(acc, id), { by, text })); }

  /** 会话里进了一条消息：是用户在事项页说的就记账。开事项的第一句不记（那是任务本身，结果会交差） */
  heard(acc: string, sid: string, e: SessionEvent) {
    if (e.kind !== 'user') return;
    const t = this.d.tasks.ofSession(acc, sid);
    if (!t?.direct || t.sessionIds[0] !== sid) return;
    if (!e.source || e.source === 'user') this.seen(acc, t.id); // 他正在这个事项里说话：之前补的都看到了
    if (!pageSaid(e) || !this.d.events(sid, 0).some(x => x.kind === 'user' && x.seq < e.seq)) return;
    this.owe(acc, t.id, sid, e);
  }
  private owe(acc: string, id: string, sid: string, e: SessionEvent) {
    const q = quoteOf(e);
    if (q) this.save(acc, id, { ...ledgerAdd(this.log(acc, id), { by: 'page', text: q.text, open: true, at: e.ts, sid, seq: e.seq }), pageSeq: e.seq });
  }
  /** 这几句系统自己当场处理了（点了验收通过之类）、他自己点了停止、事项关了：不欠回音 */
  drop(acc: string, id: string) { this.close(acc, id, openPage(this.log(acc, id)).map(e => e.seq!)); }

  /** 他点的是执行 AI 给的选项 / 按钮（pagereview.ts 认）：算回答它，不算他主动说话，不欠回音 */
  answered(acc: string, id: string, seq: number) { this.close(acc, id, [seq]); }

  /** 执行 AI 说过话的销账；返回还欠着的 */
  settle(acc: string, id: string, sid: string): LedgerEntry[] {
    const open = openPage(this.log(acc, id));
    if (!open.length) return [];
    const ev = this.d.events(sid, Math.min(...open.map(e => e.seq!)));
    this.close(acc, id, open.filter(e => e.sid !== sid || replied(ev, e.seq!)).map(e => e.seq!));
    return openPage(this.log(acc, id));
  }
  /** 一轮结束（在系统判断下一步之前调）：回过的销账。掉线、暂停也会停成 stopped，账留着等它接上（他自己点停止走 drop） */
  turnEnd(acc: string, sid: string) {
    const t = this.d.tasks.ofSession(acc, sid);
    if (!t?.direct || !openPage(t.workLog).length) return;
    if (this.settle(acc, t.id, sid).length) setTimeout(() => this.check(acc, t.id), PAGEASK.settleMs + 50).unref?.();
  }

  /** Awen 正好要看这个事项的下一步：没回的话一起交给她，不另叫一次 */
  owedFor(acc: string, t: TaskInfo, sid: string): { owed: string[]; did: string[] } | undefined {
    this.given.delete(t.id);
    if (this.asking.has(t.id)) return; // 正单独叫她补着，别回两遍
    const open = this.settle(acc, t.id, sid);
    if (!open.length) return;
    this.patch(acc, t.id, open.map(e => e.seq!), { triedAt: Date.now() });
    this.given.set(t.id, open.map(e => e.seq!));
    return this.material(acc, sid, open);
  }
  private material(acc: string, sid: string, open: LedgerEntry[]) {
    return { owed: open.map(e => `${this.d.hhmm(acc, e.at)} ${e.text}`), did: stepsSince(this.d.events(sid, open[0].seq!), open[0].seq!) };
  }
  /** 看下一步那次交给她的、现在还欠着的几句。她一个字没理的不销账，之后单独再问她一次 */
  private mine(acc: string, t: TaskInfo, sid: string) { return openPage(this.log(acc, t.id), sid).filter(e => this.given.get(t.id)?.includes(e.seq!)); }
  /** 她看下一步时写了 say：有没回的话就算回音（返回 true，调用方不再另写一句）。同时挂了卡片的，聊天里不再提 */
  said(acc: string, t: TaskInfo, sid: string, text: string, mention = true): boolean {
    const open = this.mine(acc, t, sid);
    if (open.length) this.echo(acc, t, sid, open, text, 'awen', mention);
    return !!open.length;
  }
  /** 最近这一轮他说了话，而且执行 AI 回过、已经补过、或者还欠着（上面那条会补）：她不在事项页另说一遍（12-24 #480） */
  covered(acc: string, t: TaskInfo, sid: string): boolean {
    if (openPage(this.log(acc, t.id), sid).length) return true;
    const ev = this.d.events(sid, 0), users = ev.flatMap(e => e.kind === 'user' ? [e] : []);
    // 开事项的第一句不算；插话不算新的一轮；别人（她推的、系统叫醒的）起的一轮不是在回他
    const own = users.slice(1).reverse().find(e => ownSaid(e) || !e.now);
    return !!own && ownSaid(own) && (replied(ev, own.seq) || ev.some(e => e.seq > own.seq && e.kind === 'notice' && !!e.echo));
  }
  /** 她看下一步时找了用户：那张卡引用他在事项页说的那句。卡片挂成了再调 handled 销账 */
  quote(acc: string, t: TaskInfo, sid: string): QuoteRef | undefined { return this.quotes(t, this.mine(acc, t, sid)).at(-1); }
  handled(acc: string, t: TaskInfo, sid: string) { this.close(acc, t.id, this.mine(acc, t, sid).map(e => e.seq!)); }
  private quotes(t: TaskInfo, open: LedgerEntry[]): QuoteRef[] {
    return open.map(e => ({ seq: e.seq!, role: 'user' as const, text: e.text, ts: e.at, taskId: t.id }));
  }

  /** 补一句回音：写进事项页，引用他那几句；他没开着这个事项就先记下，过会儿还没看再在聊天里提 */
  private echo(acc: string, t: TaskInfo, sid: string, open: LedgerEntry[], text: string, by: 'awen' | 'system' = 'awen', mention = true) {
    const asks = this.quotes(t, open);
    this.close(acc, t.id, open.map(e => e.seq!));
    this.d.append(sid, { kind: 'notice', text: 'Awen：' + text, echo: { text, asks } });
    this.note(acc, t.id, by, `在事项页回了用户${open.map(e => this.d.hhmm(acc, e.at)).join('、')}说的：${text}`);
    if (!mention || this.d.viewing(acc, t.id)) return;
    const w = this.log(acc, t.id);
    this.save(acc, t.id, { ...w, echoes: [...(w.echoes ?? []), { at: Date.now(), text, asks, ...(by === 'system' ? { miss: true } : {}) }].slice(-5) });
  }
  /** 他打开了这个事项 / 在里面说了话：补的回音都看过了 */
  seen(acc: string, id: string) {
    const w = this.log(acc, id);
    if (w.echoes?.length) this.save(acc, id, { ...w, echoes: undefined });
  }

  /** 看一个事项：没回的该不该叫她、补的回音要不要在聊天里提 */
  check(acc: string, id: string, now = Date.now()) {
    const t = this.d.tasks.get(acc, id);
    const sid = t?.sessionIds[0];
    if (!t?.direct || !sid) return;
    this.mention(acc, t, now);
    if (!openPage(t.workLog).length) return;
    if (t.status === 'closed') return this.drop(acc, id);
    if ([...this.asking.values()].includes(acc) || now < (this.later.get(id) ?? 0) || !this.d.session(acc, sid)) return;
    const phase = this.d.phase(acc, t, sid);
    if (phase === 'wait') return;
    const open = this.settle(acc, id, sid);
    if (!open.length) return;
    const ev = this.d.events(sid, open[0].seq!);
    const since = (e: LedgerEntry) => Math.max(e.at, e.triedAt ?? 0);
    const due = phase === 'busy' ? open.filter(e => !e.late && now - since(e) >= PAGEASK.lateMs)
      : open.filter(e => turnOver(ev, e.seq!) && now - since(e) >= (e.triedAt ? PAGEASK.retryMs * 4 ** Math.max(0, (e.tries ?? 0) - 1) : 0));
    // 有一句到时候了，攒着的一起回
    if (due.length) void this.wake(acc, t, sid, open, phase === 'busy', now).catch(err => console.warn('[pageasks] 叫 Awen 补回音失败', id, err));
  }

  private async wake(acc: string, t: TaskInfo, sid: string, open: LedgerEntry[], running: boolean, now: number) {
    const seqs = open.map(e => e.seq!);
    if (open.every(e => (e.tries ?? 0) >= PAGEASK.maxTries)) return this.giveUp(acc, t, sid, open);
    const { generation } = t;
    this.asking.set(t.id, acc);
    try {
      console.log('[pageasks] 叫 Awen 补回音', t.id, `${open.length} 句`, running ? '还在跑' : '一轮结束了');
      const undo = () => this.patch(acc, t.id, seqs, e => ({ tries: (e.tries ?? 1) - 1 }));
      const answer = this.d.ask(acc, t, sid, { why: OWED_WHY + OWED_ALONE + (running ? OWED_RUNNING : OWED_IDLE), ...this.material(acc, sid, open) });
      // 她的电脑没开 / 在更新：不算叫过，等它回来；太久了才照实说
      if (!answer) return now - Math.max(...open.map(e => e.at)) > PAGEASK.backfillMs ? this.giveUp(acc, t, sid, open) : void this.later.set(t.id, now + PAGEASK.retryMs);
      this.later.delete(t.id);
      this.patch(acc, t.id, seqs, e => ({ tries: (e.tries ?? 0) + 1, triedAt: now }));
      const raw = await answer;
      const cur = this.d.tasks.get(acc, t.id);
      // 等她的时候事项关了、暂停了、换了一轮：这次的判断作废
      if (cur && (cur.status === 'closed' || cur.pauseState || cur.generation !== generation)) return undo();
      if (!cur || !raw?.trim() || !knownDecision(raw)) return; // 没叫醒 / 回得不对：过一阵再来
      const left = this.settle(acc, t.id, sid).filter(e => seqs.includes(e.seq!));
      if (!left.length) return; // 等她的时候执行 AI 自己回了、他又停了
      const d = parseDecision(raw);
      const spec: AwenUserAskSpec | undefined = d.userAsk ?? (d.action === 'ask' ? { kind: 'decision', title: d.question, ...(d.options ? { options: d.options } : {}), ...(d.recommended ? { recommend: d.recommended } : {}) } : undefined);
      if (d.toAwen) this.d.toAwen(acc, cur, d.toAwen);
      if (spec) {
        // 卡片顶上引用了最后那句，这里不再抄一遍；攒了几句的才逐句列出来
        const said = left.length > 1 ? left.map(e => saidLine(e, ts => this.d.hhmm(acc, ts))).join('、') : `${this.d.hhmm(acc, left[0].at)} 说的这句`;
        const why = `为什么现在找你：你在事项页 ${said}，Awen 这边还需要你定一下。`;
        // 编号跟着那句话走：不顶掉这个事项已经挂着的别的卡
        if (this.d.card(acc, cur, sid, { ...spec, from: undefined, id: `page-${left[0].seq}`, text: [spec.text, why].filter(Boolean).join('\n\n') }, this.quotes(cur, left).at(-1))) {
          if (d.say) this.echo(acc, cur, sid, left, d.say, 'awen', false); // 手机上已经有卡片提醒，聊天里不再提
          else this.close(acc, t.id, left.map(e => e.seq!));
          return;
        }
        if (!d.say) return; // 卡片没挂成：过一阵再来
      }
      const say = d.say || d.tell;
      // 她又回了话、又给执行 AI 带了话：话里常说“我让它……”，两边都照办，不让她说空话
      const pushed = d.action !== 'continue' || this.d.push(acc, sid, say ? d.text : `用户在事项页 ${left.map(e => saidLine(e, ts => this.d.hhmm(acc, ts))).join('、')}，你还没回他。${d.text}`);
      if (say) this.echo(acc, cur, sid, left, pushed ? say : `${say}\n\n（这个事项现在接不上，要办的还没转过去）`);
      else if (!pushed) this.echo(acc, cur, sid, left, '这句要在这个事项里才能答，但它现在接不上（电脑不在线，或者正等你处理）。等接上了，在这里再说一句就行。', 'system');
      if (say || d.action === 'continue') return;
      if (d.toAwen) return this.close(acc, t.id, left.map(e => e.seq!));
      // 还在跑、没什么可说的：等这一轮结束再看，不再为“还没回”叫她
      if (running) return this.patch(acc, t.id, left.map(e => e.seq!), e => ({ late: true, triedAt: undefined, tries: (e.tries ?? 1) - 1 }));
      this.close(acc, t.id, left.map(e => e.seq!));
      this.note(acc, t.id, 'awen', `看了用户在事项页说的（${left.map(e => one(e.text, 40)).join('；')}），觉得不用另外回` + ('reason' in d && d.reason ? '：' + d.reason : ''));
    } finally { this.asking.delete(t.id); }
  }
  /** 几次都没叫醒她：系统照实说一句，不悄悄丢 */
  private giveUp(acc: string, t: TaskInfo, sid: string, open: LedgerEntry[]) {
    const n = this.d.events(sid, open[0].seq!).filter(e => e.kind === 'tool').length;
    this.echo(acc, t, sid, open, `这${open.length > 1 ? '几' : ''}句已经看到了${n ? `、之后动了 ${n} 步手` : ''}，但暂时没回音。要说清楚的话，在这里再问一句。`, 'system');
  }

  /** 他离开了、过了一会儿还没回来看：聊天里提一句，一个事项只提一条 */
  private mention(acc: string, t: TaskInfo, now: number) {
    const list = t.workLog?.echoes;
    if (!list?.length) return;
    if (this.d.viewing(acc, t.id)) return this.seen(acc, t.id);
    if (now - list.at(-1)!.at < PAGEASK.graceMs) return;
    this.save(acc, t.id, { ...this.log(acc, t.id), echoes: undefined });
    this.d.chat(acc, mentionBody(t, list));
  }

  /** 上线前说的话没记过账：还没回音的补记（整个服务器只在头一次启动时做，记号在 server.ts） */
  backfill(acc: string, now = Date.now()) {
    let n = 0;
    for (const t of [...this.d.tasks.list(acc)].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (n >= PAGEASK.backfillMax) return;
      const sid = t.sessionIds[0];
      if (!t.direct || t.status === 'closed' || !sid || t.workLog?.pageSeq != null || now - t.updatedAt > PAGEASK.backfillMs || !this.d.session(acc, sid)) continue;
      const ev = this.d.events(sid, 0), first = ev.find(e => e.kind === 'user')?.seq ?? 0;
      const own = ev.filter(e => e.seq > first && now - e.ts <= PAGEASK.backfillMs && pageSaid(e));
      // 他后来把那一轮停了的不补
      const owed = own.filter(e => !replied(ev, e.seq) && !ev.some(x => x.seq > e.seq && x.kind === 'status' && x.state === 'stopped'));
      for (const e of owed) this.owe(acc, t.id, sid, e);
      if (owed.length) n++;
    }
  }
  tick(now = Date.now()) {
    for (const acc of this.d.tasks.accounts()) for (const t of [...this.d.tasks.list(acc)])
      if (t.workLog?.echoes?.length || openPage(t.workLog).length) this.check(acc, t.id, now);
  }
}

/** 聊天记录里的一行（给 Awen 看） */
export const mentionLine = (e: NonNullable<Extract<SessionEventBody, { kind: 'sup_ack' }>['echo']>, at: string) =>
  `[${at} 系统] 聊天里提了一行：用户在事项 [task:${e.taskId}] 页说的话${e.miss ? '，执行 AI 没回' : '有回音了'}`;

/** 聊天里提的那一句：一行灰字，点了去事项页他最后那句；不算一条消息 */
export function mentionBody(t: Pick<TaskInfo, 'id' | 'no' | 'title'>, list: PageEcho[]): Extract<SessionEventBody, { kind: 'sup_ack' }> {
  const asks = list.flatMap(e => e.asks);
  const seq = asks.at(-1)?.seq;
  return { kind: 'sup_ack', echo: { taskId: t.id, ...(t.no ? { no: t.no } : {}), title: t.title, n: asks.length, ...(list.at(-1)!.miss ? { miss: true } : {}), ...(seq ? { seq } : {}) } };
}
