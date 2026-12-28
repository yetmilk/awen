// 决策日志（12-22 用户定的，说明见 docs/decision-log.md）：衡量 Awen 靠不靠谱看两个数——要用户拍板的有多少、Awen 替他定的有多少被推翻。
// 以前“待你处理”处理完就删，用户点的按钮只变成一句话发给执行 AI，留不下历史。
//
// 两类记录，都由系统在发生的地方写，不靠提示词、不多跑模型：
//  - who=user：挂到“待你处理”里要用户处理的一件（会话的待处理、Awen / 执行 AI 挂的卡片、系统确认卡），记选项、推荐、用户怎么回的；
//  - who=awen：本来要找用户的、或照授权档位后台直接改的，Awen 替他定了，记定了什么、依据、后来有没有被推翻。
// “推翻”只认明确的信号（同一个问题用户改选了别的、设置被用户改回原样）；用户后来在那个事项里说了话但看不出是不是推翻的，标 uncertain，不猜。
//
// 存成 DATA_DIR/decisions/<账号>.jsonl：只追加，同一条的更新再追加一行（后面的为准），不自动清理。
// 链接、授权码、令牌、推送地址不写进来（scrub）。这里只有表和规则，接线在 server.ts。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UserAsk } from '../../shared/userask';
import type { MineMarks } from '../../shared/together';
import { noiseOf } from './innerasks';

const DAY = 86400_000;
export const DECISIONS = {
  /** Awen 定了以后，用户在那个事项里多久内说的话算“可能是冲它来的” */
  watchMs: 7 * DAY,
  /** 同一个问题 / 同一项设置，多久内用户改掉算推翻 */
  overturnMs: 30 * DAY,
  /** 回看规矩时最多带几条 */
  maxForHabits: 40,
};

export type DecisionKind = 'auth' | 'act' | 'decision' | 'accept' | 'config' | 'machine' | 'stuck';
export const DECISION_KINDS: readonly DecisionKind[] = ['auth', 'act', 'decision', 'accept', 'config', 'machine', 'stuck'];
/**
 * picked 点了某个选项 / replied 自己写了回复 / dismissed 说不用了 / expired 过期了 / withdrawn 用户没处理就撤掉了（情况变了、事项关了）
 * / awen 挂着的时候 Awen 又替他定了 / merged 并到同一事项的另一张卡里了（一起处理的、Awen 换成她写的卡片的，不重复计数）
 */
export type UserResult = 'picked' | 'replied' | 'dismissed' | 'expired' | 'withdrawn' | 'awen' | 'merged';
/** overturned 被用户推翻 / confirmed 用户后来选了一样的 / uncertain 用户后来说过话，看不出是不是推翻 / replaced Awen 自己又改了 */
/** 验收时列给他看过、他没改 */
export const ACCEPTED = '验收时看过，没改';
/** 验收时看过，但中途他说过话、可能改过：不再请他看，也不算同意 */
export const SEEN = '验收时看过，中途说过话';
export type AwenOutcome = 'overturned' | 'confirmed' | 'uncertain' | 'replaced';

export interface Decision {
  id: string;
  at: number;
  who: 'user' | 'awen';
  kind: DecisionKind;
  /** 从哪来的：pending 会话在等 / card 待你处理的卡片 / confirm 系统确认卡 / ask 执行 AI 交给 Awen 的 / config 后台改设置 / close 收尾 */
  via: 'pending' | 'card' | 'confirm' | 'ask' | 'config' | 'close';
  question: string;
  options?: string[];
  recommend?: string;
  taskId?: string;
  taskNo?: number;
  task?: string;
  project?: string;
  sessionId?: string;
  /** user：还挂着时指着哪一件（处理完就没有了）；awen：同一件的标识，用来对上用户后来的选择 */
  ref?: string;
  // who=user
  /** 卡片谁挂的 */
  by?: 'awen' | 'direct' | 'worker';
  result?: UserResult;
  /** 用户选的 / 写的 */
  choice?: string;
  doneAt?: number;
  // who=awen
  /** 定了什么 */
  chosen?: string;
  /** 定的正好是哪个选项（看得出来才有） */
  pick?: string;
  basis?: string;
  /** 改设置前的值 */
  before?: string;
  outcome?: AwenOutcome;
  outcomeAt?: number;
  /** 为什么这么标（用户后来的原话等） */
  outcomeWhy?: string;
  // who=awen：给用户看的（“我替你定的”，mine.ts），统计和回看规矩不带
  /** 写给他的大白话：定了什么、为什么 */
  plain?: MinePlain;
  /** 当时的上下文 */
  ctx?: MineCtx;
  /** 那句大白话补写过几次 */
  plainTries?: number;
  /** 哪一类事（shared/together.ts ClassView.key，together.ts 按它数连着照推荐几次） */
  cls?: string;
  /** who=awen：用户给这一条点了赞。at 是第一次点的时间，取消（off）了再点不变，免得同一条重新算一次 */
  like?: { at: number; off?: true };
}
/** 现在是赞着的：改过主意的不算 */
export const isLiked = (r: Decision) => r.who === 'awen' && !!r.like && !r.like.off && r.outcome !== 'overturned';
/** 列给用户看的“替你定的”（mine.ts mineRows）才有赞 */
const canLike = (r: Decision) => r.who === 'awen' && (r.via === 'ask' || r.via === 'pending');
export interface MinePlain { did: string; why?: string }
export interface MineCtx {
  /** 执行 AI 问的时候写的背景 */
  context?: string;
  /** 和 options 一一对应：选它会怎样 */
  tradeoffs?: string[];
  /** 在那之前用户在这个事项里最后说的话 */
  said?: string;
}

// ---------------- 不留敏感内容 ----------------

const HIDDEN = '[已隐藏]';
const CODE_WORD = '(?:授权码|验证码|配对码|邀请码|密码|口令|令牌|密钥|码|token|secret|password|passwd|api[_ -]?key)';
/** 去掉链接（授权页、推送地址都是链接）、授权码 / 密码 / 令牌、邮箱；secrets 是这一件自己带的码 */
export function scrub(v: unknown, max = 200, secrets: (string | undefined)[] = []): string {
  let s = String(v ?? '');
  for (const x of secrets) if (x && x.length >= 3) s = s.split(x).join(HIDDEN);
  s = s
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s，。；、）」”"'<>]+/gi, '[链接]')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|sh|dev|app|ai|co|me|top|xyz)\/[^\s，。；、）」”"'<>]+/gi, '[链接]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[邮箱]')
    .replace(/\bBearer\s+\S+/gi, HIDDEN)
    .replace(/\b(?:sk|pk|gh[pousr]|github_pat|glpat|xox[a-z]|mcp\d?|AKIA|AIza|eyJ)[-_A-Za-z0-9.]{8,}/g, HIDDEN)
    .replace(new RegExp(`(${CODE_WORD}[\\s是为:：=「“"'\`]*)(\\d[\\d -]{2,}\\d|[!-~]{4,})`, 'gi'), `$1${HIDDEN}`)
    .replace(new RegExp(`\\b\\d[\\d -]{2,}\\d(?=\\s*(?:就)?(?:是|为)?\\s*(?:我的|这个|你的)?\\s*${CODE_WORD})`, 'gi'), HIDDEN)
    // 又长又混着字母数字的一串：多半是密钥 / 哈希
    .replace(/[A-Za-z0-9_-]{24,}/g, x => /\d/.test(x) && /[A-Za-z]/.test(x) ? HIDDEN : x)
    .replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}
/** 用户自己打的一句：整句就是一个码的不记 */
const saidText = (v: string, max = 200) => /^[\w-]{4,64}$/.test(v.trim()) && /\d/.test(v) ? '（内容不记）' : scrub(v, max);

export const norm = (s: string) => s.toLowerCase().replace(/[\s，。！？、,.!?:：；;「」“”"'（）()]+/g, '');
/** 在问，不是在选（“直接上线？”） */
const asking = (text: string) => /(?:[?？]|吗|呢)[\s。.!！]*$/.test(text);
/** 这句话就是在选哪个选项：整句相等，或只多了“改成 / 用 / 选”这类字；含在长句子里的、问句不算 */
export function exactOption(text: string, options: string[] | undefined): string | undefined {
  const same = options?.find(o => o === text.trim());
  if (same) return same;
  const t = norm(text);
  if (!t || !options?.length || asking(text)) return undefined;
  const bare = t.replace(/^(?:不对|还是|算了)*(?:改成|改用|改选|换成|用|选|按)?/, '').replace(/(?:吧|好了)$/, '');
  return options.find(o => norm(o) === t) ?? options.find(o => norm(o) === bare);
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Awen 回的话里定的是哪个选项：只提到一个，而且是“用 / 选 / 按 X”或单独成句的 X 才算；看不出来就不填（后面对不上推翻时算不确定） */
export function mentionedOption(text: string, options: string[] | undefined): string | undefined {
  const hit = (options ?? []).filter(o => text.includes(o));
  const top = hit.filter(o => !hit.some(x => x !== o && x.includes(o)));
  if (top.length !== 1) return undefined;
  const m = new RegExp(`(^|[\\s，。；：,.;:]|(?:用|选|选择|选定|采用|按|走|定)\\s*)[「“"']?${esc(top[0])}[」”"']?(?=$|[\\s，。；：！、,.;:!]|吧|来|做|即可)`).exec(text);
  return m && !/[不别勿非没]/.test(text.slice(Math.max(0, m.index - 4), m.index + m[1].length)) ? top[0] : undefined;
}
/**
 * Awen 让执行 AI 接着做的同时，把它在等的这件挂进了“待你处理”：是转给用户拍板，不是她替用户定了。
 * 执行 AI 说卡住的，她挂什么卡都算转；在问用哪个的，她挂的也是拍板 / 验收、或带着同样的选项才算（只是另要授权、动手的，问题还是她答的）
 */
export function handedToUser(p: { kind: string; options?: string[] }, card: { kind?: string; options?: string[] } | undefined): boolean {
  if (!card) return false;
  if (p.kind === 'blocked' || card.kind === 'decision' || card.kind === 'accept') return true;
  return !!card.options?.some(o => p.options?.some(x => norm(x) === norm(o)));
}
/** 设置的值只比型号 / 名字本身：“跟聊天一样（xx）”括号里会随别的设置变 */
const cfg = (v: string | undefined) => String(v ?? '').replace(/（.*）$/, '').trim();

export interface DecisionCtx { taskId?: string; sessionId?: string }
type Info = Partial<Pick<Decision, 'taskNo' | 'task' | 'project'>>;

export const askRef = (a: Pick<UserAsk, 'id' | 'sessionId'>) => `ua:${a.sessionId}:${a.id}`;
export const pendingRef = (sessionId: string) => `s:${sessionId}`;
export const confirmRef = (id: string) => `sc:${id}`;

type Rows = Map<string, Decision>;

export class DecisionLog {
  private by = new Map<string, Rows>();
  constructor(private dir: string | null, private info: (acc: string, c: DecisionCtx) => Info = () => ({}), private clock: () => number = Date.now) {}

  /** 用户定了一件 / 推翻了 Awen 定的一件（together.ts 接着） */
  onUser?: (acc: string, r: Decision) => void;
  onOverturned?: (acc: string, r: Decision) => void;
  /** 哪几条赞过、改过变了：几处列表一起更新 */
  onMarks?: (acc: string) => void;

  private file(acc: string) { return path.join(this.dir!, acc + '.jsonl'); }
  private rows(acc: string): Rows {
    let m = this.by.get(acc);
    if (m) return m;
    m = new Map();
    if (this.dir) {
      let raw = '';
      try { raw = fs.readFileSync(this.file(acc), 'utf8'); } catch (err) {
        // 读不了（不是没有）就别往下走：否则压实时会把历史盖掉
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      const lines = raw.split('\n');
      let bad = 0, n = 0;
      for (const l of lines) {
        if (!l) continue;
        n++;
        try { const r = JSON.parse(l) as Decision; if (r?.id) m.set(r.id, r); else bad++; } catch { bad++; }
      }
      if (bad) console.warn(`[decisions] ${acc} 有 ${bad} 行读不出来，跳过`);
      // 上次写到一半断了：补个换行，别和下一条连在一起
      if (raw && !raw.endsWith('\n')) fs.appendFileSync(this.file(acc), '\n');
      // 更新攒多了压实一次（有坏行的不动，留着能查）
      if (!bad && n > 500 && n > m.size * 4) {
        const f = this.file(acc);
        fs.writeFileSync(f + '.tmp', [...m.values()].map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
        fs.renameSync(f + '.tmp', f);
      }
    }
    this.by.set(acc, m);
    return m;
  }
  private put(acc: string, r: Decision) {
    const rows = this.rows(acc);
    rows.set(r.id, r);
    if (!this.dir) return;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.file(acc), JSON.stringify(r) + '\n', { mode: 0o600 });
  }
  /** 日志出错不能挡住正事（点按钮、推进事项） */
  private safe<T>(fn: () => T): T | undefined {
    try { return fn(); } catch (err) { console.warn('[decisions] 没记上', err); return undefined; }
  }
  accounts(): string[] {
    if (this.dir) try { for (const f of fs.readdirSync(this.dir)) if (f.endsWith('.jsonl')) this.rows(f.slice(0, -6)); } catch {}
    return [...this.by.keys()];
  }
  list(acc: string): Decision[] { return [...this.rows(acc).values()].sort((a, b) => a.at - b.at); }
  /** 还挂着的那条（读不出日志时当没有，不挡正事） */
  live(acc: string, ref: string): Decision | undefined { return this.safe(() => this.find(acc, ref)); }
  private find(acc: string, ref: string): Decision | undefined {
    for (const r of this.rows(acc).values()) if (r.who === 'user' && !r.result && r.ref === ref) return r;
    return undefined;
  }

  // ---------------- 要用户处理的 ----------------

  /** 挂到用户面前了；同一件再挂是更新 */
  open(acc: string, o: DecisionCtx & { ref: string; kind: DecisionKind; via: Decision['via']; question: string; options?: string[]; recommend?: string; by?: Decision['by']; at?: number; secrets?: (string | undefined)[]; cls?: string }) {
    return this.safe(() => {
      const old = this.find(acc, o.ref);
      const options = o.options?.map(x => scrub(x, 40, o.secrets));
      const rec = o.recommend ? scrub(o.recommend, 40, o.secrets) : undefined;
      const next: Decision = {
        id: old?.id ?? crypto.randomUUID(), at: old?.at ?? o.at ?? this.clock(), who: 'user', kind: o.kind, via: o.via, ref: o.ref,
        question: scrub(o.question, 300, o.secrets), ...(options?.length ? { options } : {}), ...(rec && options?.includes(rec) ? { recommend: rec } : {}),
        ...(o.by ? { by: o.by } : {}), ...(o.taskId ? { taskId: o.taskId } : {}), ...(o.sessionId ? { sessionId: o.sessionId } : {}),
        ...this.info(acc, o), ...(o.cls ?? old?.cls ? { cls: o.cls ?? old?.cls } : {}),
      };
      if (!old || JSON.stringify(old) !== JSON.stringify(next)) this.put(acc, next);
      return next;
    });
  }
  /** 有了结果。没挂着（已经记过了）就不动 */
  close(acc: string, ref: string, result: UserResult, choice?: string) {
    this.safe(() => {
      const r = this.live(acc, ref);
      if (!r) return;
      const { ref: _r, ...rest } = r;
      const done: Decision = { ...rest, result, ...(choice ? { choice } : {}), doneAt: this.clock() };
      this.put(acc, done);
      if (choice && (result === 'picked' || result === 'replied')) this.compare(acc, r, choice, result === 'picked');
      if (r.cls) this.onUser?.(acc, done);
    });
  }
  /** 用户回了一句：正好是某个选项算点了它，否则算自己写的（追问也在这里）。授权、动手类不记写了什么（可能就是码、密码） */
  answer(acc: string, ref: string, said: string) {
    this.safe(() => {
      const r = this.live(acc, ref);
      if (!r) return;
      if (r.sessionId) this.answered(acc, r.sessionId, said);
      const opt = exactOption(said, r.options);
      if (opt) this.close(acc, ref, 'picked', opt);
      else this.close(acc, ref, 'replied', r.kind === 'auth' || r.kind === 'act' ? '（内容不记）' : saidText(said));
    });
  }
  /** 同一张卡换了标识（事项关了解绑） */
  move(acc: string, from: string, to: string) {
    this.safe(() => { const r = this.live(acc, from); if (r) this.put(acc, { ...r, ref: to }); });
  }
  /** 挂着的跟实际对一遍（重启、没走到记录的路）：已经不在了的收掉。gone 返回结果或 undefined（还在） */
  sweep(acc: string, gone: (r: Decision) => UserResult | undefined) {
    this.safe(() => {
      for (const r of [...this.rows(acc).values()]) {
        if (r.who !== 'user' || r.result || !r.ref) continue;
        const why = gone(r);
        if (why) this.close(acc, r.ref, why);
      }
    });
  }

  // ---------------- 待你处理的卡片（userasks.ts 的表一动就记） ----------------

  asks = {
    put: (acc: string, a: UserAsk) => {
      if (a.state !== 'open') return;
      this.open(acc, { ref: askRef(a), kind: a.kind, via: 'card', question: a.title, options: a.options, recommend: a.recommend, by: a.by ?? 'worker',
        taskId: a.taskId, sessionId: a.sessionId || undefined, at: a.since, secrets: [a.code, a.url], cls: a.cls });
    },
    gone: (acc: string, a: UserAsk) => this.close(acc, askRef(a), 'withdrawn'),
    expired: (acc: string, a: UserAsk) => this.close(acc, askRef(a), 'expired'),
  };

  // ---------------- Awen 替他定的 ----------------

  decided(acc: string, o: DecisionCtx & { kind: DecisionKind; via: Decision['via']; ref?: string; question: string; options?: string[]; recommend?: string; chosen: string; basis?: string; before?: string; secrets?: (string | undefined)[]; plain?: MinePlain; option?: string; ctx?: MineCtx; cls?: string }) {
    return this.safe(() => {
      // 同一项设置她自己又改了：前一次的不再盯
      if (o.via === 'config' && o.ref) for (const r of this.watched(acc, DECISIONS.overturnMs)) if (r.via === 'config' && r.ref === o.ref) this.mark(acc, r, 'replaced', 'Awen 自己又改了');
      const options = o.options?.map(x => scrub(x, 40, o.secrets)).filter(Boolean);
      const chosen = scrub(o.chosen, 300, o.secrets);
      const said = o.option ? scrub(o.option, 40, o.secrets) : ''; // 她自己说定的是哪个（写了但不在选项里：没选里面的）
      const pick = said ? options?.find(x => norm(x) === norm(said)) : mentionedOption(chosen, options);
      const r: Decision = {
        id: crypto.randomUUID(), at: this.clock(), who: 'awen', kind: o.kind, via: o.via, ...(o.ref ? { ref: o.ref } : {}),
        question: scrub(o.question, 300, o.secrets), ...(options?.length ? { options } : {}), ...(o.recommend ? { recommend: scrub(o.recommend, 40, o.secrets) } : {}),
        chosen, ...(pick ? { pick } : {}), ...(o.basis ? { basis: scrub(o.basis, 240, o.secrets) } : {}), ...(o.before ? { before: scrub(o.before, 120) } : {}),
        ...(o.taskId ? { taskId: o.taskId } : {}), ...(o.sessionId ? { sessionId: o.sessionId } : {}), ...this.info(acc, o),
        ...cleanMine(o, o.secrets), ...(o.cls ? { cls: o.cls } : {}),
      };
      this.put(acc, r);
      return r;
    });
  }
  /** 给用户看的那几句后来补上（mine.ts） */
  fillMine(acc: string, id: string, o: { plain?: MinePlain; ctx?: MineCtx; plainTries?: number }) {
    this.safe(() => { const r = this.rows(acc).get(id); if (r?.who === 'awen') this.put(acc, { ...r, ...(!r.pick && mentionedOption(r.chosen ?? '', r.options) ? { pick: mentionedOption(r.chosen ?? '', r.options) } : {}), ...(o.plainTries ? { plainTries: o.plainTries } : {}), ...cleanMine(o) }); });
  }
  /** 还能被推翻的：没有定论的；赞着的从点赞那时算起 */
  private watched(acc: string, ms: number): Decision[] {
    const from = this.clock() - ms;
    return [...this.rows(acc).values()].filter(r => r.who === 'awen' && (isLiked(r) || (r.at >= from && (!r.outcome || r.outcome === 'uncertain' || r.outcomeWhy === ACCEPTED))) && Math.max(r.at, isLiked(r) ? r.like!.at : 0) >= from);
  }
  private mark(acc: string, r: Decision, outcome: AwenOutcome, why: string) {
    if (r.outcome === 'confirmed' && outcome !== 'overturned') return; // 验收时点过头的，只看他后来有没有反悔
    const next: Decision = { ...r, outcome, outcomeAt: this.clock(), outcomeWhy: why };
    if (outcome === 'overturned') delete next.like; // 赞过又改了：以改主意为准
    this.put(acc, next);
    if (outcome === 'overturned' && r.cls) this.onOverturned?.(acc, next);
    if (outcome === 'overturned' && canLike(r)) this.onMarks?.(acc);
  }
  /** 旧的一件补上是哪一类 */
  setClass(acc: string, id: string, cls: string) { this.safe(() => { const r = this.rows(acc).get(id); if (r && !r.cls) this.put(acc, { ...r, cls }); }); }
  /** 用户在“待你处理”里选了：同一个会话里 Awen 先前替他定过同一个问题的，对一下 */
  private compare(acc: string, u: Decision, choice: string, picked: boolean) {
    for (const r of this.watched(acc, DECISIONS.overturnMs)) {
      if (r.via === 'config' || !r.sessionId || r.sessionId !== u.sessionId) continue;
      if (norm(r.question) !== norm(u.question)) continue; // 只认问题一样：id 是执行 AI 起的，会重复用
      if (!picked || !r.pick || !r.options?.includes(choice)) {
        this.mark(acc, r, 'uncertain', `同一个问题用户后来${picked ? '选了' : '回了'}：${choice}`);
        const cur = this.rows(acc).get(r.id)!;
        if (isLiked(cur)) { this.put(acc, { ...cur, like: { at: cur.like!.at, off: true } }); this.onMarks?.(acc); } // 他又亲自答了一次：以后来的为准
      }
      else this.mark(acc, r, r.pick === choice ? 'confirmed' : 'overturned', `同一个问题用户后来选了：${choice}`);
    }
  }
  /** 会话里最近一句是在回卡片的话（只放内存） */
  private answers = new Map<string, string>();
  answered(acc: string, sessionId: string, text: string) { this.answers.set(acc + ':' + sessionId, text.trim()); }
  /** 会话的这一次待处理是不是已经记过结果了（同一次回答会走到好几个地方） */
  settled(acc: string, sessionId: string, since: number): boolean {
    return !!this.safe(() => [...this.rows(acc).values()].some(r => r.via === 'pending' && r.who === 'user' && r.sessionId === sessionId && r.at === since && r.result));
  }
  /** 用户在事项里说了话（不是回卡片的）：Awen 在这个事项里定过的，明确改选了算推翻，别的说不准 */
  userSaid(acc: string, sessionId: string, text: string) {
    this.safe(() => {
      // 这句就是刚才对某张卡的回答（可能排队后才发出去）：不是冲 Awen 定的来的
      const k = acc + ':' + sessionId;
      if (this.answers.get(k) === text.trim()) return void this.answers.delete(k);
      for (const r of this.watched(acc, DECISIONS.watchMs)) {
        if (r.sessionId !== sessionId) continue;
        const opt = exactOption(text, r.options);
        if (opt && r.pick) this.mark(acc, r, opt === r.pick ? 'confirmed' : 'overturned', '用户后来说：' + saidText(text));
        else if (!r.outcome && r.at >= this.clock() - DECISIONS.watchMs) this.mark(acc, r, 'uncertain', '用户后来说：' + saidText(text));
      }
    });
  }
  /** 他看过成品点了验收通过，卡上列着的这几件没改：算他同意了。同一次验收同一类只算一次（时间一样，见 together.ts 的 streak） */
  accepted(acc: string, rows: Decision[]) {
    this.safe(() => {
      const at = this.clock(), last = new Map<string, Decision>();
      for (const x of rows) {
        const r = this.rows(acc).get(x.id);
        if (r?.who !== 'awen' || !r.cls || r.outcome === 'overturned' || r.outcome === 'confirmed') continue;
        const next: Decision = { ...r, outcome: 'confirmed', outcomeAt: at, outcomeWhy: r.outcome ? SEEN : ACCEPTED };
        this.put(acc, next);
        if (!r.outcome) last.set(r.cls, next);
      }
      for (const r of last.values()) this.onUser?.(acc, r);
    });
  }
  /** 他给这一条点赞 / 取消。只记在这一条上，算几次由 together.ts 的 streak 现数，所以取消了计数就跟着撤 */
  like(acc: string, taskId: string, id: string, on: boolean): Decision {
    const r = this.rows(acc).get(id);
    if (!r || !canLike(r) || r.taskId !== taskId) throw new Error('没找到这一条，刷新一下再试');
    if (r.outcome === 'overturned') throw new Error('这条你已经改过了');
    if (isLiked(r) === on) return r;
    const at = r.like?.at ?? this.clock();
    const next: Decision = { ...r, like: on ? { at } : { at, off: true } };
    this.put(acc, next);
    if (next.cls) this.safe(() => this.onUser?.(acc, next));
    this.onMarks?.(acc);
    return next;
  }
  /** 哪几条赞着、哪几条改过主意（网页几处列表都照这份画） */
  marks(acc: string): MineMarks {
    const rows = this.safe(() => [...this.rows(acc).values()].filter(canLike)) ?? [];
    return { liked: rows.filter(isLiked).map(r => r.id), changed: rows.filter(r => r.outcome === 'overturned').map(r => r.id) };
  }
  /** 他在“我替你定的”里点了改主意 */
  changed(acc: string, id: string, text: string) {
    this.safe(() => { const r = this.rows(acc).get(id); if (r?.who === 'awen') this.mark(acc, r, 'overturned', '用户改主意：' + saidText(text)); });
  }
  /** 用户自己动了设置（聊天里说的、网页上点的）：now 是现在的值，Awen 后台改过的对一下 */
  userConfig(acc: string, now: Record<string, string | undefined>) {
    this.safe(() => {
      for (const r of this.watched(acc, DECISIONS.overturnMs)) {
        const cur = r.via === 'config' && r.ref ? now[r.ref] : undefined;
        if (cur == null || cfg(r.before) === cfg(r.chosen) || cfg(cur) === cfg(r.chosen)) continue;
        if (cfg(cur) === cfg(r.before)) this.mark(acc, r, 'overturned', '用户改回了：' + scrub(cur, 120));
        else if (!r.outcome) this.mark(acc, r, 'uncertain', '用户又改成了：' + scrub(cur, 120));
      }
    });
  }

  // ---------------- 查 ----------------

  /** 给 Awen 的 read_decisions 工具：两个数 + 按类别 / 时间分 + 明细 */
  report(acc: string, q: { from?: unknown; to?: unknown; kind?: unknown; who?: unknown; by?: unknown; limit?: unknown; task?: string }, tz: string) {
    const now = this.clock();
    const dayOf = dayIn(tz);
    const day = (v: unknown, name: string) => {
      if (v == null || v === '') return undefined;
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new Error(`${name} 要写成 YYYY-MM-DD`);
      return s;
    };
    const to = day(q.to, 'to') ?? dayOf(now);
    const from = day(q.from, 'from') ?? new Date(Date.parse(to) - 6 * DAY).toISOString().slice(0, 10);
    if (from > to) throw new Error('from 不能晚于 to');
    if (q.kind && !DECISION_KINDS.includes(q.kind as DecisionKind)) throw new Error('kind 只能是 ' + DECISION_KINDS.join(' / '));
    const all = this.list(acc);
    const rows = all.filter(r => { const d = dayOf(r.at); return d >= from && d <= to && r.result !== 'merged' && (!q.kind || r.kind === q.kind) && (!q.task || r.taskId === q.task); });
    const kinds = Object.fromEntries(DECISION_KINDS.filter(k => rows.some(r => r.kind === k)).map(k => [k, tally(rows.filter(r => r.kind === k), now)]));
    const bucket = (r: Decision) => {
      const d = dayOf(r.at);
      if (q.by === 'month') return d.slice(0, 7);
      if (q.by !== 'week') return d;
      const t = Date.parse(d);
      return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10) + ' 起的一周';
    };
    const periods = q.by ? [...new Set(rows.map(bucket))].map(p => ({ period: p, ...tally(rows.filter(r => bucket(r) === p), now) })) : undefined;
    const n = Number(q.limit);
    const limit = Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 100) : 20;
    const picked = rows.filter(r => !q.who || r.who === q.who).reverse();
    const fmt = (ts: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
    return {
      from, to, logSince: all.length ? fmt(all[0].at) : '还没有记录',
      ...tally(rows, now), kinds, ...(periods ? { periods } : {}),
      records: picked.slice(0, limit).map(r => view(r, now, fmt)), matched: picked.length,
    };
  }
  /** 回看规矩时带上的：since 之后有结果的 / Awen 新定的、有了定论的 */
  forHabits(acc: string, since: number, fmt: (ts: number) => string) {
    const now = this.clock();
    return this.safe(() => this.list(acc)
      .filter(r => r.who === 'user' ? (r.result === 'picked' || r.result === 'replied' || r.result === 'dismissed') && r.doneAt! > since : Math.max(r.at, r.outcomeAt ?? 0, isLiked(r) ? r.like!.at : 0) > since)
      .sort((a, b) => stamp(a) - stamp(b)).slice(-DECISIONS.maxForHabits).map(r => view(r, now, fmt))) ?? [];
  }
}

function cleanMine(o: { plain?: MinePlain; ctx?: MineCtx }, secrets: (string | undefined)[] = []): Pick<Decision, 'plain' | 'ctx'> {
  const did = scrub(o.plain?.did, 80, secrets), why = scrub(o.plain?.why, 120, secrets);
  const context = scrub(o.ctx?.context, 600, secrets), said = o.ctx?.said ? scrub(saidText(o.ctx.said, 300), 300, secrets) : '', tradeoffs = (o.ctx?.tradeoffs ?? []).map(x => scrub(x, 200, secrets));
  return { ...(did ? { plain: { did, ...(why ? { why } : {}) } } : {}),
    ...(o.ctx ? { ctx: { ...(context ? { context } : {}), ...(tradeoffs.some(Boolean) ? { tradeoffs } : {}), ...(said ? { said } : {}) } } : {}) };
}

const stamp = (r: Decision) => Math.max(r.at, r.doneAt ?? 0, r.outcomeAt ?? 0, isLiked(r) ? r.like!.at : 0);
const dayIn = (tz: string) => {
  const f = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short' });
  return (ts: number) => f.format(new Date(ts));
};
const pct = (a: number, b: number) => b ? Math.round(a / b * 1000) / 10 + '%' : '没有数据';
/** Awen 定的现在算什么：点了赞的就是认可；没有定论的，7 天内还在看，过了算没见推翻 */
const outcomeOf = (r: Decision, now: number) => isLiked(r) ? 'confirmed' : r.outcome ?? (now - r.at < DECISIONS.watchMs ? 'watching' : 'no_sign');

/** 两个数：要用户处理的、Awen 替他定的（被推翻的比例给下限和把说不准的都算上的上限） */
function tally(rows: Decision[], now: number) {
  const user = rows.filter(r => r.who === 'user'), awen = rows.filter(r => r.who === 'awen');
  const count = <T extends string>(xs: T[]) => xs.reduce((o, x) => ({ ...o, [x]: (o[x] ?? 0) + 1 }), {} as Record<string, number>);
  const rec = user.filter(r => r.recommend && r.result === 'picked');
  const o = count(awen.map(r => outcomeOf(r, now)));
  const over = o.overturned ?? 0;
  return {
    needUser: { total: user.length, ...count(user.map(r => r.result ?? 'waiting')), followedRecommend: `${rec.filter(r => r.choice === r.recommend).length}/${rec.length}`, noise: noiseOf(user) },
    awenDecided: { total: awen.length, ...o, overturnedRate: pct(over, awen.length), overturnedRateIfUncertainCounted: pct(over + (o.uncertain ?? 0), awen.length) },
  };
}

function view(r: Decision, now: number, fmt: (ts: number) => string) {
  const base = { when: fmt(r.at), who: r.who, kind: r.kind, ...(r.project ? { project: r.project } : {}), ...(r.task ? { task: (r.taskNo ? `#${r.taskNo} ` : '') + r.task } : {}),
    question: r.question, ...(r.options ? { options: r.options } : {}), ...(r.recommend ? { recommended: r.recommend } : {}) };
  return r.who === 'user'
    ? { ...base, result: r.result ?? 'waiting', ...(r.choice ? { userChose: r.choice } : {}) }
    : { ...base, chosen: r.chosen, ...(r.before ? { before: r.before } : {}), ...(r.basis ? { basis: r.basis } : {}), outcome: outcomeOf(r, now), ...(isLiked(r) ? { liked: true } : {}), ...(r.outcomeWhy ? { outcomeWhy: r.outcomeWhy } : {}) };
}
