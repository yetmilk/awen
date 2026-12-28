// 上手约好放权、定期一起过规矩（12-23 用户选的 B：在 Awen 聊天里一句一句过，稿子在 docs/proposals/rules-together/）。
//
// 循环：你定 → 她学 → 问你放不放 → 她定 → 你核。放要你点头，收只要你推翻一次。
//  - 约一次：新用户接上 AI、她先说过话以后，三句话约好一开始放多少、规矩怎么改、多久一起过，写进用户的规矩；
//  - 攒着：后台回看（habits.ts）想改写、合并、删除已有的，放进 pending，不直接改；
//  - 一起过：到约好的时间一条条问，结果落进规矩；老账号先补一次。
//
// 点按钮由系统直接处理、发下一步，不跑模型；用户自己打字、岔开话题照常是 Awen 的一轮：输入里带着现在问到哪（section），
// 她用 rules_review 工具落结果。所以没有一家 AI 能回话的时候不开始。
// 规矩里怎么写、怎么读在 togetherrules.ts；这里是状态和流程，接线在 server.ts。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SupOption } from '../../shared/protocol';
import type { ClassView, TogetherMsg } from '../../shared/together';
import { AWEN_DEFAULTS } from './awendefaults';
import { decidedRules } from './acceptbasis';
import { ACCEPTED, isLiked, norm, type Decision } from './decisions';
import { defaults } from './rulelayers';
import { addTo, findRules, mergeRules, rulesWithIds } from './rulemerge';
import { appendRule, endpointProblem, hasRule } from './ruledoc';
import { ruleItems, ruleKey, where, type RuleItem } from './ruleedit';
import {
  ALL_RULE, DEFAULT_SCHED, GUARD_RULE, HOLD_RULE, LEARN_RULE, SMALL_RULE, classItems, dropRule, dropRules, giveText, isGiven, isGuard, putLearn, putMode, putSched,
  ruleAt, schedCron, schedOf, schedRule, schedText, setClass, swapRule, type Sched,
} from './togetherrules';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};
const DAY = 86400_000;
export const TOGETHER = {
  /** 连着几次照推荐选，就问要不要放 */
  streak: 3,
  /** 一次最多过几条 */
  maxSteps: 9,
  /** 想改的一次最多问几条，剩下的下次 */
  maxEdits: 4,
  /** 最多攒几条 */
  maxPending: 30,
  /** 一条最多列几条新记的 */
  showNew: 6,
  /** 聊天静下来多久才开口：刚上手的 / 老账号补第一次 */
  idleNewMs: num('TOGETHER_IDLE_NEW_MS', 20_000),
  idleMs: num('TOGETHER_IDLE_MS', 180_000),
  /** 岔开聊完静下来多久，把没答的那条重新放到最下面；一条最多放几次 */
  reaskMs: num('TOGETHER_REASK_MS', 40_000),
  reaskMax: 2,
  /** 问了没人理多久算这次先停 */
  staleMs: num('TOGETHER_STALE_MS', DAY),
  /** 准备（让她看一遍有什么要改、给旧的决定归类）多久内不重复做 */
  prepEveryMs: num('TOGETHER_PREP_MS', 20 * 3600_000),
  prepTimeoutMs: num('TOGETHER_PREP_TIMEOUT_MS', 180_000),
  /** 约好的时间她正好不在线：多久内连上还补 */
  lateMs: 12 * 3600_000,
  /** 放给她的一类多久没碰到算久没用 */
  unusedMs: 45 * DAY,
  /** 归类看多久以内的决定 */
  windowMs: 90 * DAY,
  retryMs: num('TOGETHER_RETRY_MS', 3 * DAY),
};
export const REVIEW_WAKE = 'sys-review';

/** 攒着等一起过的一条：replaces 是已有的原文、from 是它们各在哪一节；line 空着是删掉；section 是改成的那条放哪一节 */
export interface PendingRule { id: string; section: string; line: string; replaces: string[]; from?: string[]; why?: string; at: number }
type Step =
  | { k: 'open' } | { k: 'mode' } | { k: 'learn' } | { k: 'every' }
  | { k: 'keep'; rules: { text: string; section: string }[]; total: number }
  | { k: 'rule'; text: string; section: string }
  | { k: 'edit'; id: string }
  | { k: 'over'; key: string; dec: string }
  | { k: 'unused'; key: string }
  | { k: 'give'; key: string };
interface Run { id: string; kind: 'agree' | 'review'; first?: true; steps: Step[]; i: number; at: number; /** 现在这步发出去的那条 */ seq?: number; before: string; /** 这一趟自己最后写成的那份；mixed 期间别处也改过规矩，不能整份改回去 */ wrote?: string; mixed?: true; log: string[]; /** 点了“我来改”，在等他说 */ waiting?: true; /** 下一步还没发：等她这一轮说完 */ due?: true; explained?: true; /** 这一步重新放过几次 */ again?: number }
interface Acc {
  legacy?: true;
  /** 约好了 / 第一次一起过了 */
  agreed?: number;
  tries?: number;
  tryAt?: number;
  /** 上次一起过是什么时候开的 */
  last?: number;
  /** 过到的新规矩算到哪天 */
  keptAt?: number;
  /** 到点了 / 说了晚点再说：什么时候开始 */
  want?: number;
  /** 用户自己说要过的：没什么可过也回一句 */
  asked?: true;
  /** 定时照规矩里哪句挂上的（没挂成不记，下次再挂） */
  hung?: string;
  prepAt?: number;
  pending: PendingRule[];
  /** 类别：从什么时候重新数、说过几次先不放；asked 已经当场问过 */
  cls: Record<string, { since?: number; no?: number; offer?: number; kept?: number; /** 收回时原来那句（用户加过条件的，再放时放回原句） */ was?: string }>;
  /** 问过、他说不改的 */
  refused?: { line: string; replaces: string[] }[];
  overDone?: string[];
  /** 自己写过“替我定的什么时候要我验收”的，问过要不要换成默认的那条 */
  p10?: true;
  run?: Run;
  /** 上一趟：能改回原样 */
  done?: { id: string; before: string; after: string; /** 期间别处也改过、或这趟没改：不给整份改回去 */ noUndo?: true };
}

type SupMsg = { kind: 'sup_msg'; text: string; title?: string; options?: SupOption[]; together?: TogetherMsg };
export interface TogetherDeps {
  dataDir: string | null;
  now?: () => number;
  doc(acc: string): string;
  setDoc(acc: string, text: string): void;
  post(acc: string, body: SupMsg): { seq: number } | null;
  choice(acc: string, of: number, index: number, said: string): void;
  decisions(acc: string): Decision[];
  /** 一件旧决定归了类 */
  setClass(acc: string, id: string, key: string): void;
  /** 有 AI 能回话、而且电脑端认得 rules_review */
  ready(acc: string): boolean;
  /** 聊天空着：没在跑、没在通话 */
  free(acc: string): boolean;
  /** 聊天里上一条是多久以前（毫秒） */
  quietFor(acc: string): number;
  /** 聊天里最后一条：Awen 说的才有；asks 是带着按钮在等他选 */
  tail(acc: string): { seq: number; asks: boolean } | undefined;
  online(acc: string): boolean;
  /** 新用户还在引导 / 她还没开过口 */
  holding(acc: string): boolean;
  prep(acc: string, input: string, timeoutMs: number): Promise<string> | undefined;
  /** 项目在规矩里可能用的名字，第一个是现在的 */
  names(acc: string, project: string): string[];
  setWake(acc: string, cron: string, say: string): boolean;
  dropWake(acc: string): void;
  /** 给网页的类别状态变了 */
  changed(acc: string): void;
  /** 新用户约好了：接着请她建议先办哪件 */
  agreed(acc: string): void;
  when(acc: string, ts: number): string;
  /** 明天晚上八点 */
  tomorrow(acc: string): number;
}

const short = (s: string, n = 60) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const SEP = '｜';
/** 类别名：去掉引号和句号，太长的不认 */
export function className(v: unknown): string | undefined {
  const t = typeof v === 'string' ? v.replace(/[「」『』“”"'。\n｜]/g, '').replace(/\s+/g, ' ').trim() : '';
  return t.length >= 2 && t.length <= 24 ? t : undefined;
}
export const classKey = (project: string | undefined, name: string) => (project ?? '') + SEP + name;
export const splitKey = (key: string) => { const i = key.indexOf(SEP); return { project: key.slice(0, i) || undefined, name: key.slice(i + 1) }; };
const sectionOf = (s: string) => (/^(通用|general)$/i.test(s) ? '通用' : s === '关于你' ? s : '项目 ' + s.replace(/^项目\s*[:：]?\s*/, ''));

/** 给用户看的节名：通用 / 关于你 / 项目：xxx。每条问句开头都标，不然看不出这条规矩是管哪儿的 */
export const secName = (section: string) => section.replace(/^项目 /, '项目：');
const lead = (section: string) => `**${secName(section)}**\n\n`;
const keySec = (key: string) => { const p = splitKey(key).project; return p ? '项目 ' + p : '通用'; };
const tail = (section: string) => `（${secName(section)}）`;

const isAccepted = (r: Decision) => r.who === 'awen' && r.outcome === 'confirmed' && r.outcomeWhy === ACCEPTED;
/** 点了赞的算一次认可；授权类的（给权限）攒多少赞也不算，一直先问 */
const likeCounts = (r: Decision) => isLiked(r) && r.kind !== 'auth';
/** 哪一刻算他表的态。又赞又验收过的取早的那次：说过“还是先问我”重新数以后，同一条不会再算一遍 */
const saidAt = (r: Decision) => r.who === 'awen' && r.outcome !== 'overturned'
  ? Math.min(likeCounts(r) ? r.like!.at : Infinity, isAccepted(r) ? r.outcomeAt! : Infinity)
  : r.doneAt ?? r.outcomeAt ?? r.at;

export class Together {
  private st: Record<string, Acc> = {};
  private preparing = new Set<string>();
  constructor(private d: TogetherDeps) {
    if (d.dataDir) try { this.st = JSON.parse(fs.readFileSync(this.file(), 'utf8')); } catch (err) {
      // 坏了的先留着能查，别用空的盖掉
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') { console.warn('[together] 状态读不出来', err); try { fs.copyFileSync(this.file(), this.file() + '.bad'); } catch {} }
    }
  }
  private file() { return path.join(this.d.dataDir!, 'together.json'); }
  private now() { return this.d.now?.() ?? Date.now(); }
  private save() {
    if (!this.d.dataDir) return;
    fs.writeFileSync(this.file() + '.tmp', JSON.stringify(this.st), { mode: 0o600 });
    fs.renameSync(this.file() + '.tmp', this.file());
  }
  /** 功能上线时已经设置好的账号：不走上手，补一次一起过 */
  init(accs: { id: string; legacy: boolean }[]) {
    let n = 0;
    for (const a of accs) if (!this.st[a.id]) { this.st[a.id] = { pending: [], cls: {}, ...(a.legacy ? { legacy: true as const } : {}) }; n++; }
    for (const { id } of accs) if (!this.st[id].p10) { this.st[id].p10 = true; this.p10(id); n++; }
    if (n) this.save();
  }
  /** “替我定的，没放给你的我验收过再结项”成了默认规矩：他以前自己写的同一件事，下次一起过时问他要不要删 */
  private p10(acc: string) {
    const doc = this.d.doc(acc);
    if (!hasRule(doc, defaults.P10)) return;
    for (const x of ruleItems(doc)) if (x.kind === 'global' && decidedRules(x.text).own.length)
      this.hold(acc, { section: where(x), line: '', replaces: [x.text], why: '这件事现在有默认的规矩了：“' + defaults.P10 + '”删掉这条就照默认的来，留着就照你这条' }, false);
  }
  private acc(acc: string): Acc { return this.st[acc] ?? (this.st[acc] = { pending: [], cls: {} }); }
  running(acc: string) { return !!this.st[acc]?.run; }

  // ---------------- 攒着的 ----------------

  /** 后台想改的一条；已经攒着差不多的就换成新的 */
  hold(acc: string, x: { section: string; line: string; replaces: string[]; why?: string }, again = true) {
    const a = this.acc(acc), doc = this.d.doc(acc), section = sectionOf(x.section);
    // 当场认准是哪几条、各在哪一节：问的时候、落下去的时候都要逐条对得上
    let items = findRules(doc, x.replaces, section).items;
    if (!items.length) items = findRules(doc, x.replaces).items;
    if (!items.length && (!x.line.trim() || hasRule(doc, x.line))) return;
    x = { ...x, replaces: items.map((i) => i.text) };
    // 他说过不改的不再提；again 是他又说了新的话，换了写法的可以再问
    const set = (ts: string[]) => ts.map(ruleKey).sort().join('\n');
    if (a.refused?.some((r) => ruleKey(r.line) === ruleKey(x.line) && set(r.replaces) === set(x.replaces) || (!again && r.replaces.length > 0 && set(r.replaces) === set(x.replaces)))) return;
    const same = (p: PendingRule) => (x.line && ruleKey(p.line) === ruleKey(x.line)) || (x.replaces.length > 0 && p.replaces.some((t) => x.replaces.some((u) => ruleKey(t) === ruleKey(u))));
    const row: PendingRule = { id: crypto.randomUUID().slice(0, 8), section, line: x.line.trim(), replaces: x.replaces, ...(items.length ? { from: items.map(where) } : {}), ...(x.why ? { why: short(x.why, 200) } : {}), at: this.now() };
    // 正问着的那条不换
    const asking = this.current(acc);
    if (a.pending.some((p) => same(p) && asking?.k === 'edit' && asking.id === p.id)) return;
    a.pending = [...a.pending.filter((p) => !same(p)), row].slice(-TOGETHER.maxPending);
    this.save();
  }
  pending(acc: string): PendingRule[] { return this.st[acc]?.pending ?? []; }

  // ---------------- 类别：归谁定 ----------------

  private names(acc: string, project?: string) { return project ? this.d.names(acc, project) : []; }
  /** 这类事放给她了没有（mine.ts：没放的，他验收过再结项） */
  isGiven(acc: string, key: string) { return this.given(acc, key); }
  private given(acc: string, key: string, doc = this.d.doc(acc)) {
    const k = splitKey(key), names = this.names(acc, k.project);
    // 项目那一节没说的，看通用里有没有放
    return isGiven(doc, k.name, names.length && !classItems(doc, k.name, names).length ? [] : names);
  }
  /** 她起的类名 → 已有的同一类（只差标点大小写的算同一类） */
  keyFor(acc: string, project: string | undefined, name: unknown): string | undefined {
    const n = className(name);
    if (!n) return;
    const old = this.classes(acc).find((c) => (c.project ?? '') === (project ?? '') && ruleKey(c.name) === ruleKey(n));
    return old?.key ?? classKey(project, n);
  }
  /** 连着几次都同意：照推荐选的，验收时看过 Awen 定的、没改的（一次验收算一次），和点了赞的（一条算一次，赞过又验收也只算一次）。从最近往回数，选了别的 / 自己写的就断 */
  private streak(rows: Decision[], since = 0): number {
    let n = 0, seen = 0;
    const agreed = (r: Decision) => !!r.recommend && r.result === 'picked' && r.choice === r.recommend;
    const refKey = (r: Decision) => r.ref && `${r.ref}|${r.question}`;
    // 同一件她回了几次的（mine.ts mineRows 只列最后一次），赞只算一次；验收过的已经算了，赞不再加
    const asked = new Set(rows.filter((r) => isAccepted(r)).map(refKey));
    for (const r of rows.filter((r) => (r.who === 'user' ? !!r.recommend && (r.result === 'picked' || r.result === 'replied') : r.outcome === 'overturned' || isAccepted(r) || likeCounts(r)))
      .sort((x, y) => saidAt(y) - saidAt(x))) {
      if (saidAt(r) <= since) break;
      if (r.who === 'user') { if (!agreed(r)) break; n++; continue; }
      if (r.outcome === 'overturned') break;
      if (likeCounts(r)) {
        const key = refKey(r);
        if (key && !isAccepted(r) && asked.has(key)) continue;
        if (key) asked.add(key);
        // 同一个问题后来又问到他、他照推荐选了：那次已经算过
        if (!rows.some((u) => u.who === 'user' && agreed(u) && !!u.sessionId && u.sessionId === r.sessionId && norm(u.question) === norm(r.question))) n++;
      } else if (r.outcomeAt !== seen) { n++; seen = r.outcomeAt!; }
    }
    return n;
  }
  private rowsBy(acc: string): Map<string, Decision[]> {
    const from = this.now() - TOGETHER.windowMs, by = new Map<string, Decision[]>();
    for (const r of this.d.decisions(acc)) if (r.cls && r.at >= from && r.result !== 'merged') by.set(r.cls, [...(by.get(r.cls) ?? []), r]);
    return by;
  }
  classes(acc: string): ClassView[] {
    const a = this.st[acc], doc = this.d.doc(acc);
    return [...this.rowsBy(acc)].map(([key, rows]) => {
      const k = splitKey(key), c = a?.cls[key];
      // 用户自己在规矩里点名放的，照他的
      const state = this.given(acc, key, doc) ? 'given' as const : isGuard(k.name) ? 'guard' as const : 'ask' as const;
      const n = state === 'ask' ? this.streak(rows, c?.since) : 0, left = this.need(acc, key) - n;
      return { key, name: k.name, ...(k.project ? { project: k.project } : {}), state, n, ...(state === 'ask' && left > 0 ? { left } : {}), ...(state === 'ask' && c?.offer ? { offer: true as const } : {}) };
    });
  }
  private need(acc: string, key: string) { return TOGETHER.streak * (1 + (this.st[acc]?.cls[key]?.no ?? 0)); }
  /** 给 Awen 判断事项时看的：这个项目里各类事归谁定（系统在数、系统问） */
  facts(acc: string, project?: string): string[] {
    const xs = this.classes(acc).filter((c) => !c.project || c.project === project);
    const doc = this.d.doc(acc);
    const all = ruleItems(doc).some((x) => ruleKey(x.text) === ruleKey(ALL_RULE));
    return [...(xs.length ? [`这个项目里的事分过这几类（class 是同一类就照抄名字；次数系统在数，够了系统自己问用户放不放）：${xs.slice(-20).map((c) => `「${c.name}」${c.state === 'given' ? '用户点过头放给你定了（这类你直接定，不用问他；这一回要花钱、给权限、对外发、删东西的，仍先问他）' : c.state === 'guard' ? '一直先问用户' : `还在问用户，连着 ${c.n} 次都同意`}`).join('；')}`] : []), ...(all ? ['用户要刚开始什么都先问他'] : [])];
  }
  /** 用户定了一件：够次数了就问放不放（网页在「待你处理」里当场问，没理的下次一起过时问） */
  onUser(acc: string, r: Decision) {
    if (!r.cls || !this.st[acc]) return;
    const c = this.classes(acc).find((x) => x.key === r.cls);
    const mine = this.acc(acc).cls[r.cls] ?? {};
    const offer = !!c && c.state === 'ask' && c.n >= this.need(acc, r.cls);
    if (offer !== !!mine.offer) { this.acc(acc).cls[r.cls] = { ...mine, offer: offer ? this.now() : undefined }; this.save(); }
    this.d.changed(acc);
  }
  /** 用户推翻了 Awen 定的：放过的这类收回来，说一声 */
  onOverturned(acc: string, r: Decision) {
    if (!r.cls || !this.st[acc]) return;
    const a = this.acc(acc);
    a.cls[r.cls] = { ...a.cls[r.cls], since: this.now(), offer: undefined };
    this.save();
    if (this.given(acc, r.cls)) {
      this.write(acc, r.cls, false);
      a.overDone = [...(a.overDone ?? []), r.id].slice(-200);
      this.save();
      this.d.post(acc, { kind: 'sup_msg', text: `「${splitKey(r.cls).name}」${tail(keySec(r.cls))}这类我先收回来，下次先问你。`, options: [this.btn('只改这次，还是你定', 'cls', 0, 'regive:' + r.cls)] });
    }
    this.d.changed(acc);
  }
  private write(acc: string, key: string, give: boolean) {
    const k = splitKey(key), a = this.acc(acc), doc = this.d.doc(acc), names = this.names(acc, k.project);
    const was = a.cls[key]?.was;
    if (!give) a.cls[key] = { ...a.cls[key], was: classItems(doc, k.name, names).find((x) => ruleKey(x.text) !== ruleKey(giveText(k.name)) && isGiven(`# 通用\n- ${x.text}`, k.name, []))?.text ?? was };
    this.put(acc, setClass(doc, k.name, names, give, give ? was : undefined));
  }
  /** 写规矩都走这里：一起过的时候记着自己写到哪，别处也改过就不能整份改回去 */
  private put(acc: string, next: string) {
    const r = this.st[acc]?.run, cur = this.d.doc(acc);
    if (next === cur) return;
    if (r && cur !== (r.wrote ?? r.before)) r.mixed = true;
    this.d.setDoc(acc, next);
    if (r) r.wrote = this.d.doc(acc);
  }
  /** 放给她 / 还是先问：返回一句结果 */
  decide(acc: string, key: string, give: boolean): string {
    const a = this.acc(acc), k = splitKey(key);
    if (!this.rowsBy(acc).has(key)) throw new Error('没有这一类，刷新一下再试');
    if (give) {
      if (isGuard(k.name)) throw new Error('花钱、给权限、对外发、删东西的，一直先问你');
      this.write(acc, key, true);
      a.cls[key] = { ...a.cls[key], offer: undefined, since: this.now() };
    } else {
      if (this.given(acc, key)) this.write(acc, key, false);
      a.cls[key] = { ...a.cls[key], offer: undefined, since: this.now(), no: Math.min((a.cls[key]?.no ?? 0) + 1, 4) };
    }
    this.save();
    this.d.changed(acc);
    return give ? `${k.name}：以后我直接定，你改一次我就收回` : `${k.name}：还是先问你`;
  }

  // ---------------- 有什么可过的 ----------------

  /** 最近记进规矩的（带日期、上次过了以后的） */
  private fresh(acc: string): { text: string; section: string }[] {
    const a = this.acc(acc), now = this.now(), doc = this.d.doc(acc), lines = doc.split('\n');
    const from = Math.max(a.keptAt ?? 0, now - (a.keptAt ? 30 : 7) * DAY);
    const y = new Date(now).getUTCFullYear();
    const out: { text: string; section: string; at: number }[] = [];
    for (const x of ruleItems(doc)) {
      const m = /（(\d{1,2})-(\d{1,2})）\s*$/.exec(lines[x.ln]);
      if (!m) continue;
      // 时区差一天也不漏：从那天的末尾算；没写年份，跨年的算去年
      let at = Date.UTC(y, +m[1] - 1, +m[2], 23, 59);
      if (at > now + 2 * DAY) at = Date.UTC(y - 1, +m[1] - 1, +m[2], 23, 59);
      if (at >= from) out.push({ text: x.text, section: where(x), at });
    }
    return out.sort((p, q) => q.at - p.at).map(({ text, section }) => ({ text, section }));
  }
  /** 还对得上的才问：规矩已经变了的拿掉 */
  private alive(acc: string, p: PendingRule): boolean {
    const doc = this.d.doc(acc);
    if (p.replaces.length) return this.olds(doc, p) !== undefined;
    return !!p.line && !hasRule(doc, p.line);
  }
  /** 要动的那几条：逐条一字不差、还在原来那一节；有一条变了就不算（别盖掉他刚改的） */
  private olds(doc: string, p: PendingRule): RuleItem[] | undefined {
    const xs = p.replaces.map((t, i) => ruleAt(doc, t, p.from?.[i] ?? p.section));
    return xs.every((x) => x) && new Set(xs.map((x) => x!.ln)).size === xs.length ? (xs as RuleItem[]) : undefined;
  }
  /** 改成的那条放哪：没有这个项目的一节，改写的留在原来那条的位置，新的放进通用、写明是哪个项目 */
  private hasPlace(doc: string, section: string) {
    return section === '通用' || section === '关于你' || ruleItems(doc).some((x) => where(x).toLowerCase() === section.toLowerCase());
  }
  private place(doc: string, p: PendingRule, items: RuleItem[], line: string): string {
    if (items.length) return mergeRules(doc, items, line, this.hasPlace(doc, p.section) ? { section: p.section } : undefined).doc;
    return this.hasPlace(doc, p.section) ? addTo(doc, line, p.section) : appendRule(doc, this.newLine(doc, p, line));
  }
  private newLine(doc: string, p: PendingRule, line: string) { return this.hasPlace(doc, p.section) ? line : `${p.section.replace(/^项目 /, '')}：${line}`; }
  /** 上面那样放，最后落在哪一节（用规矩里现有的写法） */
  private landing(doc: string, p: PendingRule, items: RuleItem[]): string {
    if (!this.hasPlace(doc, p.section)) return items.length ? where(items[0]) : '通用';
    return ruleItems(doc).map(where).find((x) => x.toLowerCase() === p.section.toLowerCase()) ?? p.section;
  }
  private build(acc: string): Step[] {
    const a = this.acc(acc), rows = this.rowsBy(acc), cls = this.classes(acc), now = this.now();
    const fresh = this.fresh(acc);
    const steps: Step[] = [];
    a.pending = a.pending.filter((p) => this.alive(acc, p)); // 规矩已经变了的不留
    if (fresh.length) steps.push({ k: 'keep', rules: fresh.slice(0, TOGETHER.showNew), total: fresh.length });
    for (const p of a.pending.slice(0, TOGETHER.maxEdits)) steps.push({ k: 'edit', id: p.id });
    for (const c of cls.filter((c) => c.state === 'ask')) {
      const r = rows.get(c.key)!.filter((r) => r.who === 'awen' && r.outcome === 'overturned' && !a.overDone?.includes(r.id)).at(-1);
      if (r) steps.push({ k: 'over', key: c.key, dec: r.id });
    }
    for (const c of cls.filter((c) => c.state === 'given')) {
      const at = Math.max(...rows.get(c.key)!.map((r) => r.at), a.cls[c.key]?.kept ?? 0, a.cls[c.key]?.since ?? 0);
      if (now - at > TOGETHER.unusedMs) steps.push({ k: 'unused', key: c.key });
    }
    for (const c of cls.filter((c) => c.state === 'ask' && c.n >= this.need(acc, c.key))) if (!steps.some((s) => s.k === 'over' && s.key === c.key)) steps.push({ k: 'give', key: c.key });
    return steps.slice(0, TOGETHER.maxSteps);
  }
  hasContent(acc: string) { return this.build(acc).length > 0; }

  /** 过之前让她看一遍：哪几条该合并、改写、过时了，旧的决定各是哪一类。没跑成就用现有的 */
  private async prepare(acc: string): Promise<void> {
    const a = this.acc(acc), now = this.now(), doc = this.d.doc(acc);
    if (now - (a.prepAt ?? 0) < TOGETHER.prepEveryMs) return;
    const loose = this.d.decisions(acc).filter((r) => !r.cls && r.at >= now - TOGETHER.windowMs && r.result !== 'merged' && (r.kind === 'decision' || r.kind === 'accept' || r.kind === 'stuck') &&
      (r.who === 'awen' || r.result === 'picked' || r.result === 'replied')).slice(-60);
    if (!doc.trim() && !loose.length) return;
    const input = {
      review: true, today: this.d.when(acc, now), rules: rulesWithIds(doc),
      pending: a.pending.map((p) => ({ line: p.line, replaces: p.replaces })),
      ...(a.refused?.length ? { refused: a.refused.slice(-20) } : {}),
      classes: this.classes(acc).map((c) => ({ project: c.project, name: c.name })),
      decisions: this.brief(acc, loose),
    };
    const ask = this.d.prep(acc, JSON.stringify(input), TOGETHER.prepTimeoutMs);
    if (!ask) return;
    const raw = await ask;
    let o: { edits?: unknown; classes?: unknown };
    try { const s = String(raw ?? ''); o = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { console.warn('[together] 准备没答成', acc); return; }
    a.prepAt = now;
    this.save();
    const cur = this.d.doc(acc);
    for (const e of (Array.isArray(o.edits) ? o.edits : []).slice(0, 6) as Record<string, unknown>[]) {
      const refs = (Array.isArray(e?.ids) ? e.ids : []).map(String);
      const items = findRules(cur, refs).items;
      const line = e?.op === 'delete' ? '' : typeof e?.line === 'string' ? e.line.replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, 160) : '';
      if (!items.length || items.length !== refs.length || (!line && e?.op !== 'delete') || new Set(items.map(where)).size > 1) continue;
      if (items.some((x) => /^默认终点\s*[:：]/.test(x.text)) || (items.length === 1 && ruleKey(items[0].text) === ruleKey(line))) continue;
      this.hold(acc, { section: where(items[0]).replace(/^项目 /, ''), line, replaces: refs, why: typeof e.why === 'string' ? e.why : undefined }, false);
    }
    this.sort(acc, loose, o.classes);
    this.d.changed(acc);
  }

  private brief(acc: string, rows: Decision[]) {
    return rows.map((r, i) => ({ id: i + 1, when: this.d.when(acc, r.at), ...(r.project ? { project: r.project } : {}), ...(r.task ? { task: r.task } : {}), question: short(r.question, 160), ...(r.recommend ? { recommended: r.recommend } : {}),
      ...(r.who === 'user' ? { userChose: r.choice } : { awenDecided: short(r.plain?.did ?? r.chosen ?? '', 100), ...(r.outcome ? { outcome: r.outcome } : {}) }) }));
  }
  private sort(acc: string, rows: Decision[], classes: unknown) {
    for (const c of (Array.isArray(classes) ? classes : []).slice(0, 20) as Record<string, unknown>[]) {
      for (const id of Array.isArray(c?.ids) ? c.ids : []) {
        const r = rows[Number(id) - 1], key = r && this.keyFor(acc, r.project, c.name);
        if (key) this.d.setClass(acc, r.id, key);
      }
    }
  }
  private sorting = new Map<string, Promise<void>>();
  private sortTries = new Map<string, number>();
  /** 她替他定的时候漏写了是哪一类：收尾要按放没放给她决定请不请他看，先补上。同时来的等同一次；没答成的最多再试一次 */
  classify(acc: string, all: Decision[]): Promise<void> {
    const rows = all.filter((r) => !r.cls && (this.sortTries.get(r.id) ?? 0) < 2);
    if (!rows.length) return Promise.resolve();
    const key = rows.map((r) => r.id).join();
    const p = this.sorting.get(key) ?? this.sortNow(acc, rows).catch((err) => console.warn('[together] 没归上类', acc, err)).finally(() => this.sorting.delete(key));
    this.sorting.set(key, p);
    return p;
  }
  private async sortNow(acc: string, rows: Decision[]) {
    const ask = this.d.prep(acc, JSON.stringify({ review: true, today: this.d.when(acc, this.now()), rules: [], pending: [], classes: this.classes(acc).map((c) => ({ project: c.project, name: c.name })), decisions: this.brief(acc, rows) }), 60_000);
    if (!ask) return;
    for (const r of rows) this.sortTries.set(r.id, (this.sortTries.get(r.id) ?? 0) + 1);
    const s = String(await ask ?? '');
    this.sort(acc, rows, JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)).classes);
    this.d.changed(acc);
  }

  // ---------------- 什么时候开始 ----------------

  /** 约好的时间到了（定时叫醒那一步调）。隔周的、没内容的不叫 */
  due(acc: string) {
    const a = this.acc(acc), s = schedOf(this.d.doc(acc));
    if (a.run || !this.agreedOrLegacy(a)) return;
    if (s?.every === 2 && a.last && this.now() - a.last < 10 * DAY) return;
    a.want = this.now();
    this.save();
  }
  private agreedOrLegacy(a: Acc) { return !!a.agreed || !!a.legacy; }
  /** 这一刻要不要由“一起过”代替“说说这一周”：同一个钟点，开场就带着这周的数 */
  covers(acc: string, cron: string | undefined): boolean {
    const a = this.st[acc], s = a && schedOf(this.d.doc(acc));
    if (!a || !s || !this.agreedOrLegacy(a) || schedCron(s) !== cron || !this.d.ready(acc)) return false;
    return !!a.run || (!(s.every === 2 && a.last && this.now() - a.last < 10 * DAY) && this.hasContent(acc));
  }
  tick(now = this.now()) {
    for (const [acc, a] of Object.entries(this.st)) try { this.step(acc, a, now); } catch (err) { console.warn('[together]', acc, err); }
  }
  private step(acc: string, a: Acc, now: number) {
    if (a.agreed || a.legacy) this.syncWake(acc, a);
    if (a.run) {
      if (a.run.due) { if (this.d.free(acc)) this.ask(acc); return; }
      if (now - a.run.at > TOGETHER.staleMs) return this.stop(acc);
      const r = a.run, end = this.d.tail(acc);
      // 正问的那条已经在别处定了（她用别的工具记了、用户自己改了规矩）：往下走
      if (r.seq && !this.msg(acc) && this.d.free(acc)) {
        this.d.choice(acc, r.seq, -1, '已经改过了');
        this.next(acc);
        return this.ask(acc);
      }
      // 岔开聊完了：没答的那条被顶上去，静下来重新放到最下面
      if (r.seq && !r.waiting && (r.again ?? 0) < TOGETHER.reaskMax && end && end.seq > r.seq && !end.asks && this.d.free(acc) && this.d.online(acc) && this.d.quietFor(acc) >= TOGETHER.reaskMs) {
        r.again = (r.again ?? 0) + 1;
        this.ask(acc);
      }
      return;
    }
    if (this.preparing.has(acc)) return;
    if (a.want && now - a.want > TOGETHER.lateMs) { a.want = undefined; this.save(); }
    const go = a.want != null && a.want <= now;
    const once = !a.agreed && (a.tries ?? 0) < 2 && now - (a.tryAt ?? 0) > TOGETHER.retryMs;
    if (!go && !once) return;
    // 没有 AI 能回话的时候不开始：用户不照按钮来，得有人听得懂
    if (!this.d.ready(acc) || !this.d.free(acc) || this.d.holding(acc)) return;
    if (!go && (!this.d.online(acc) || this.d.quietFor(acc) < (a.legacy ? TOGETHER.idleMs : TOGETHER.idleNewMs))) return;
    if (!a.legacy && !a.agreed) return this.begin(acc, 'agree');
    // 用户正聊着别的：等一等
    if (this.d.quietFor(acc) < Math.min(TOGETHER.idleNewMs, 60_000)) return;
    this.preparing.add(acc);
    void this.prepare(acc).catch((err) => console.warn('[together] 准备失败', acc, err)).finally(() => {
      this.preparing.delete(acc);
      if (a.run) return;
      // 准备的这会儿开始聊了、断了：等下一次 tick（准备过的不重做）
      if (!this.d.ready(acc) || !this.d.free(acc)) return;
      this.begin(acc, 'review');
    });
  }
  /** 规矩里那句改了时间，定时跟着改；删掉那句就不再叫。用户自己取消的定时，那句没变就不挂回来 */
  private syncWake(acc: string, a: Acc) {
    const s = schedOf(this.d.doc(acc)), text = s ? schedText(s) : '-';
    if (a.hung === text) return;
    if (s) { if (!this.d.setWake(acc, schedCron(s), '一起过一遍规矩')) return; }
    else if (a.hung) this.d.dropWake(acc);
    a.hung = text;
    this.save();
  }

  private begin(acc: string, kind: Run['kind']): boolean {
    const a = this.acc(acc), now = this.now();
    a.want = undefined;
    const first = !a.agreed;
    let steps: Step[] = [{ k: 'mode' }, { k: 'learn' }, { k: 'every' }];
    if (kind === 'review') {
      steps = this.build(acc);
      if (!steps.length) {
        if (!first) {
          if (a.asked) this.d.post(acc, { kind: 'sup_msg', text: '看了一遍，现在没有要过的。' });
          a.asked = undefined;
          this.save();
          return false;
        }
        // 老账号没什么可过的：只约多久一次
        steps = [{ k: 'every' }];
      } else {
        if (first) steps.push({ k: 'every' });
        steps.unshift({ k: 'open' });
      }
    }
    a.asked = undefined;
    if (first) { a.tries = (a.tries ?? 0) + 1; a.tryAt = now; }
    a.run = { id: crypto.randomUUID().slice(0, 8), kind, ...(first && kind === 'review' ? { first: true as const } : {}), steps, i: 0, at: now, before: this.d.doc(acc), log: [] };
    this.ask(acc);
    return true;
  }
  /** 用户说现在就过 */
  start(acc: string): { ok: boolean; note: string } {
    const a = this.acc(acc);
    if (a.run) return { ok: true, note: '已经在过了：' + this.plain(acc) };
    if (!a.agreed && !a.legacy) {
      a.run = undefined;
      this.begin(acc, 'agree');
      a.run!.due = undefined;
      return { ok: true, note: '开始约了，第一句已经发出去' };
    }
    if (a.agreed && this.hasContent(acc)) { this.begin(acc, 'review'); return { ok: true, note: '开始了，开场已经发出去：' + this.plain(acc) }; }
    // 手上没有现成的：看一遍再说
    if (a.agreed) a.prepAt = undefined;
    a.want = this.now();
    a.asked = true;
    this.save();
    return { ok: true, note: '系统先看一遍有什么可过的，几分钟内在聊天里开始；没有要过的也会说一声' };
  }

  // ---------------- 问 ----------------

  private current(acc: string): Step | undefined { const r = this.st[acc]?.run; return r?.steps[r.i]; }
  private btn(label: string, run: string, i: number, act: string): SupOption { return { label, together: { run, i, act } }; }
  private weekLine(acc: string) {
    const from = this.now() - 7 * DAY, xs = this.d.decisions(acc).filter((r) => r.at >= from && r.result !== 'merged');
    const awen = xs.filter((r) => r.who === 'awen').length, user = xs.filter((r) => r.who === 'user').length, over = xs.filter((r) => r.outcome === 'overturned').length;
    const parts = [awen && `替你定了 ${awen} 件`, user && `问了你 ${user} 次`, over && `你改过 ${over} 次`].filter(Boolean);
    return parts.length ? `这周${parts.join('，')}。` : '';
  }
  /** 这一步怎么问：话、按钮、[动作, 按钮字]；对不上了返回 undefined（跳过） */
  private view(acc: string, s: Step, r: Run): { text: string; opts: [string, string][] } | undefined {
    const a = this.acc(acc), rest: [string, string][] = [['later', '剩下的下次再说']];
    const qs = r.steps.filter((x) => x.k !== 'open').length;
    if (s.k === 'open') {
      const mins = Math.max(1, Math.round(qs / 4));
      return r.first
        ? { text: `我们第一次一起过一遍规矩？以后我想改、想合并你的规矩，都先攒着，一起过的时候问你，不再自己改。\n\n这次一共 ${qs} 条，约 ${mins} 分钟。${this.weekLine(acc)}`, opts: [['go', '开始'], ['tomorrow', '明晚再说']] }
        : { text: `到时间了，一起过一遍规矩？一共 ${qs} 条，约 ${mins} 分钟。${this.weekLine(acc)}`, opts: [['go', '开始'], ['tomorrow', '明晚再说']] };
    }
    if (s.k === 'mode') return r.explained
      ? { text: '小事是办事项时碰到技术细节、要不要接着做这类你多半不想管的决定。\n\n花钱、给权限、对外发、删东西，不管你怎么选，我都先问你。\n\n**一开始放多少？**', opts: [['small', '小事你定，别的先问我'], ['all', '全都先问我']] }
      : { text: '先约好怎么分工，三句话。\n\n一开始我多问你，看你怎么定。同一类事你连着 3 次照我推荐的选，我就问你能不能交给我；你点头才放。放了以后你改一次，我就收回来，接着问你。\n\n**一开始放多少？**', opts: [['small', '小事你定，别的先问我'], ['all', '全都先问我'], ['what', '小事指什么']] };
    if (s.k === 'learn') return { text: '我会从你的话里学规矩。新学到的直接记，要改写、合并、删除已有的，先攒着跟你一起过。行吗？', opts: [['write', '行'], ['hold', '新的也先问我']] };
    if (s.k === 'every') return { text: `${r.kind === 'review' ? lead('通用') : ''}多久一起过一次？每次几分钟，没什么可过的我就不叫你。`, opts: [['s1-0-20:00', '每周日 20:00'], ['s2-0-20:00', '隔周日 20:00'], ['s1-5-18:00', '每周五 18:00']] };
    if (s.k === 'keep') {
      const more = s.total - s.rules.length;
      // 按节分组：一眼看出每条是管哪儿的
      const secs = [...new Set(s.rules.map((x) => x.section))];
      const list = secs.map((sec) => `${lead(sec)}${s.rules.filter((x) => x.section === sec).map((x) => `- ${x.text}`).join('\n')}`).join('\n\n');
      const given = this.classes(acc).filter((c) => c.state === 'given').map((c) => {
        const n = (this.rowsBy(acc).get(c.key) ?? []).filter((x) => x.who === 'awen' && x.at > (a.keptAt ?? this.now() - 7 * DAY)).length;
        return `- ${c.name}${tail(keySec(c.key))}：放给我定的，${n ? `这阵子定了 ${n} 件，你没改过` : '这阵子没碰到'}`;
      });
      return { text: `最近新记了 ${s.total} 条${more > 0 ? `，最新的 ${s.rules.length} 条：` : '：'}\n\n${list}${more > 0 ? `\n\n还有 ${more} 条在 设置 › 我的规矩。` : ''}${given.length ? `\n\n${given.slice(0, 5).join('\n')}` : ''}`,
        opts: [['keep', '一起留着'], ['each', '一条条看'], ...rest] };
    }
    if (s.k === 'rule') return ruleAt(this.d.doc(acc), s.text, s.section) ? { text: `${lead(s.section)}新记的这条留不留？\n\n> ${s.text}`, opts: [['keep', '留着'], ['drop', '删掉'], ['edit', '我来改'], ...rest] } : undefined;
    if (s.k === 'edit') {
      const p = a.pending.find((x) => x.id === s.id);
      if (!p || !this.alive(acc, p)) return;
      const why = p.why ? `\n\n因为：${p.why}` : '';
      const doc = this.d.doc(acc), items = this.olds(doc, p) ?? [];
      const to = this.landing(doc, p, items), from = [...new Set(items.map(where))];
      // 来自几节的：开头都列上，每条后面标自己是哪的
      const old = items.map((x) => `> ${x.text}${from.length > 1 ? tail(where(x)) : ''}`).join('\n\n');
      const head = `**${(from.length ? from : [to]).map(secName).join('、')}**\n\n`;
      if (!p.replaces.length) return { text: `${head}想新记一条，记在${secName(to)}：\n\n> ${this.newLine(doc, p, p.line)}${why}`, opts: [['yes', '记下'], ['no', '不记'], ['edit', '我来改'], ...rest] };
      if (!p.line) return { text: `${head}${items.length > 1 ? `这 ${items.length} 条` : '这条'}想删掉：\n\n${old}${why}`, opts: [['yes', '删掉'], ['no', '留着'], ...rest] };
      return { text: `${head}${p.replaces.length > 1 ? `这 ${p.replaces.length} 条想合成一条` : '这条想改一下'}：\n\n${old}\n\n改成（${from.length === 1 && from[0] === to ? '还在' : '放到'}${secName(to)}）：\n\n> ${p.line}${why}`, opts: [['yes', '照改'], ['no', '不改'], ['edit', '我来改'], ...rest] };
    }
    const key = s.key, name = splitKey(key).name, c = this.classes(acc).find((x) => x.key === key);
    if (!c) return;
    if (s.k === 'over') {
      const row = this.d.decisions(acc).find((x) => x.id === s.dec);
      if (!row || c.state !== 'ask') return;
      const said = (row.outcomeWhy ?? '').replace(/^[^：]{2,14}：/, '');
      return { text: `${lead(keySec(key))}你改过我一次主意：${short(row.plain?.did ?? row.chosen ?? row.question, 80)}${said ? `，你说“${short(said, 80)}”` : ''}。\n\n「${name}」这类以后谁定？`, opts: [['ask', '先问我'], ['give', '还是你定'], ...rest] };
    }
    if (s.k === 'unused') return c.state === 'given' ? { text: `${lead(keySec(key))}「${name}」放给我定了，一个多月没碰到过。还留着吗？`, opts: [['keep', '留着'], ['drop', '删掉'], ...rest] } : undefined;
    return c.state === 'ask' ? { text: `${lead(keySec(key))}「${name}」你连着 ${c.n} 次都同意我的。以后我直接定？你改一次我就收回；花钱、对外发的还是先问你。`, opts: [['give', '你直接定'], ['ask', '还是先问我'], ...rest] } : undefined;
  }
  private msg(acc: string): { text: string; opts: [string, string][]; m: TogetherMsg } | undefined {
    const r = this.st[acc]?.run, s = r && r.steps[r.i];
    if (!r || !s) return;
    const v = this.view(acc, s, r);
    if (!v) return;
    const qs = r.steps.filter((x) => x.k !== 'open').length, n = r.steps.slice(0, r.i + 1).filter((x) => x.k !== 'open').length;
    return { ...v, m: { run: r.id, i: r.i, ...(s.k === 'open' ? {} : { n, of: qs }) } };
  }
  /** 发现在这一步；对不上了的往后跳，没有了就收尾 */
  private ask(acc: string) {
    const a = this.acc(acc), r = a.run!;
    r.due = undefined;
    while (r.i < r.steps.length) {
      const x = this.msg(acc);
      if (!x) { r.i++; continue; }
      const ev = this.d.post(acc, { kind: 'sup_msg', text: x.text, options: x.opts.map(([act, label]) => this.btn(label, r.id, r.i, act)), together: x.m });
      r.seq = ev?.seq;
      r.at = this.now();
      return this.save();
    }
    this.finish(acc);
  }
  private finish(acc: string) {
    const a = this.acc(acc), r = a.run!, now = this.now(), doc = this.d.doc(acc), s = schedOf(doc);
    a.run = undefined;
    const fresh = !a.agreed;
    a.agreed ??= now;
    if (r.kind === 'review') a.last = now;
    const mixed = !!r.mixed || doc !== (r.wrote ?? r.before);
    a.done = { id: r.id, before: r.before, after: doc, ...(mixed || !r.wrote ? { noUndo: true as const } : {}) };
    this.syncWake(acc, a);
    const m: TogetherMsg = { run: r.id, i: r.steps.length, end: true };
    if (r.kind === 'agree') {
      a.keptAt = now;
      const lines = ruleItems(doc).map((x) => x.text).filter((t) => [SMALL_RULE, ALL_RULE, GUARD_RULE, LEARN_RULE, HOLD_RULE, ...(s ? [schedRule(s)] : [])].some((x) => ruleKey(x) === ruleKey(t)) || r.log.includes(t));
      this.d.post(acc, { kind: 'sup_msg', text: `约好了，我记进「我的规矩」了：\n\n${lines.map((t) => `- ${t}`).join('\n')}\n\n想改随时跟我说一句，或者到 设置 › 我的规矩 里改。`, together: m });
      this.save();
      if (fresh) this.d.agreed(acc);
      return;
    }
    const changed = !!r.wrote, log = r.log.filter(Boolean);
    this.d.post(acc, { kind: 'sup_msg', text: `过完了${changed ? '，都记进规矩了' : ''}。${log.length ? `\n\n${log.map((t) => `- ${t}`).join('\n')}` : ''}\n\n${s ? `以后${schedText(s)} 一起过，没什么可过的我就不叫你。` : '以后想过的时候跟我说一声。'}`,
      options: [...(!a.done.noUndo ? [this.btn('改回原样', r.id, r.steps.length, 'undo')] : []), ...(s && !r.first ? [this.btn(s.every === 2 ? '改成每周一次' : '改成隔周一次', r.id, r.steps.length, 'gap')] : [])], together: m });
    this.save();
    this.d.changed(acc);
  }
  /** 剩下的下次再说：答过的算数，没答的还攒着 */
  private stop(acc: string, again?: number) {
    const a = this.acc(acc), r = a.run;
    if (!r) return;
    a.run = undefined;
    if (r.kind === 'review' && r.i > 0) a.last = this.now();
    if (r.kind === 'review' && r.first && r.i > 0) a.agreed ??= this.now();
    // 约了两次都没理：照默认的来，不再问
    if ((r.kind === 'agree' || r.first) && (a.tries ?? 0) >= 2) a.agreed ??= this.now();
    if (again) a.want = again;
    this.save();
    this.d.changed(acc);
  }

  // ---------------- 答 ----------------

  /** 把这一步的回答落下去，返回收成一行的话。text 是他自己说的内容 */
  private apply(acc: string, act: string, text?: string): string {
    const a = this.acc(acc), r = a.run!, s = r.steps[r.i];
    const say = (t: string) => { r.log.push(t); return t; };
    const doc = this.d.doc(acc);
    const own = text ? text.replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, 200) : '';
    switch (s.k) {
      case 'open': return '开始过';
      case 'mode': {
        const t = own || (act === 'all' ? ALL_RULE : SMALL_RULE);
        this.put(acc, this.safe(doc, putMode(doc, t, AWEN_DEFAULTS[2])));
        if (own) r.log.push(own);
        return own ? short(own, 40) : act === 'all' ? '全都先问你' : '小事我定，别的先问你';
      }
      case 'learn':
        if (own) { this.put(acc, this.safe(doc, appendRule(doc, own))); r.log.push(own); return short(own, 40); }
        this.put(acc, putLearn(doc, act === 'hold'));
        return act === 'hold' ? '新学到的也先攒着问你' : '新的直接记，要改的先攒着';
      case 'every': {
        const m = /^s([12])-(\d)-(\d\d:\d\d)$/.exec(act)!;
        const x: Sched = { every: +m[1] as 1 | 2, dow: +m[2], time: m[3] };
        this.put(acc, putSched(doc, x));
        return r.kind === 'agree' ? say(`${schedText(x)} 一起过`) : `${schedText(x)} 一起过`; // 过完那条里单独有一句
      }
      case 'keep':
        a.keptAt = this.now();
        if (act === 'each') { r.steps.splice(r.i + 1, 0, ...s.rules.map((x) => ({ k: 'rule' as const, ...x }))); return '一条条看'; }
        return say(`新记的 ${s.total} 条都留着`);
      case 'rule': {
        const x = ruleAt(doc, s.text, s.section);
        if (act === 'keep' || !x) return say(`留着：${short(s.text)}${tail(s.section)}`);
        if (act === 'drop') { this.put(acc, dropRule(doc, x)); return say(`删了：${short(s.text)}${tail(s.section)}`); }
        this.put(acc, this.safe(doc, swapRule(doc, x, own)));
        return say(`改成：${short(own)}${tail(s.section)}`);
      }
      case 'edit': {
        const p = a.pending.find((x) => x.id === s.id);
        if (!p) return '';
        const cur = this.olds(doc, p) ?? [], to = this.landing(doc, p, cur), at = tail(cur.length ? [...new Set(cur.map(where))].map(secName).join('、') : to);
        const done = () => { a.pending = a.pending.filter((x) => x !== p); };
        if (act === 'no') { done(); a.refused = [...(a.refused ?? []), { line: p.line, replaces: p.replaces }].slice(-60); return say(p.replaces.length ? `没动：${short(p.replaces[0])}${at}` : `没记：${short(p.line)}${at}`); }
        const line = own || p.line, items = cur;
        this.put(acc, this.safe(doc, line ? this.place(doc, p, items, line) : dropRules(doc, items)));
        done();
        return say(!line ? `删了：${short(items[0]?.text ?? '')}${items.length > 1 ? ` 等 ${items.length} 条` : ''}${at}` : `${items.length ? '改成' : '记下'}：${short(line)}${tail(to)}`);
      }
      case 'over':
        a.overDone = [...(a.overDone ?? []), ...(this.rowsBy(acc).get(s.key) ?? []).filter((x) => x.outcome === 'overturned').map((x) => x.id)].slice(-200);
        if (act === 'ask') this.write(acc, s.key, false), a.cls[s.key] = { ...a.cls[s.key], since: this.now(), offer: undefined };
        else this.decide(acc, s.key, true);
        return say(`${splitKey(s.key).name}${tail(keySec(s.key))}：${act === 'ask' ? '先问你' : '我直接定'}`);
      case 'unused': {
        if (act === 'keep') { a.cls[s.key] = { ...a.cls[s.key], kept: this.now() }; return say(`留着：${short(giveText(splitKey(s.key).name))}${tail(keySec(s.key))}`); }
        const k = splitKey(s.key);
        this.put(acc, dropRules(doc, classItems(doc, k.name, this.names(acc, k.project))));
        a.cls[s.key] = { ...a.cls[s.key], since: this.now() };
        return say(`删了：${short(giveText(splitKey(s.key).name))}${tail(keySec(s.key))}`);
      }
      case 'give': this.decide(acc, s.key, act === 'give'); return say(`${splitKey(s.key).name}${tail(keySec(s.key))}：${act === 'give' ? '我直接定' : '还是先问你'}`);
    }
  }
  /** 放宽默认终点不能夹在这里改 */
  private safe(before: string, after: string): string {
    const bad = endpointProblem(before, after, '');
    if (bad) throw new Error(bad);
    return after;
  }

  /** 点了按钮 */
  press(acc: string, seq: number, index: number, o: { run: string; i: number; act: string }): { to: 'together'; note?: string } {
    const a = this.acc(acc), r = a.run;
    if (o.run === 'cls' && o.act.startsWith('regive:')) {
      const note = this.decide(acc, o.act.slice(7), true);
      this.d.choice(acc, seq, index, '只改这次，还是我定');
      return { to: 'together', note };
    }
    if (o.act === 'undo' || o.act === 'gap') {
      if (a.done?.id !== o.run) throw new Error('这是以前那次的，现在到 设置 › 我的规矩 里改');
      if (o.act === 'gap') {
        const s = schedOf(this.d.doc(acc)) ?? DEFAULT_SCHED;
        const x: Sched = { ...s, every: s.every === 2 ? 1 : 2 };
        const same = this.d.doc(acc) === a.done.after;
        this.d.setDoc(acc, putSched(this.d.doc(acc), x));
        if (same) a.done.after = this.d.doc(acc);
        this.syncWake(acc, a);
        this.d.choice(acc, seq, index, '改成 ' + schedText(x));
      } else {
        if (a.done.noUndo || this.d.doc(acc) !== a.done.after) throw new Error('过完以后规矩又改过了，不能整份改回去。到 设置 › 我的规矩 里改那一条');
        this.d.setDoc(acc, a.done.before);
        a.done = undefined;
        this.syncWake(acc, a);
        this.d.choice(acc, seq, index, '规矩改回过之前的样子了');
      }
      this.save();
      this.d.changed(acc);
      return { to: 'together' };
    }
    if (!r || r.id !== o.run) throw new Error('这次已经停了，跟我说一声“过规矩”就接着来');
    if (r.i !== o.i || r.due) throw new Error('这条已经答过了');
    if (o.act === 'later' || o.act === 'tomorrow') {
      const at = o.act === 'tomorrow' ? this.d.tomorrow(acc) : undefined;
      this.d.choice(acc, seq, index, at ? '明晚再说' : '剩下的下次再说');
      this.stop(acc, at);
      return { to: 'together' };
    }
    if (o.act === 'edit') {
      r.waiting = true;
      r.at = this.now();
      this.save();
      this.d.post(acc, { kind: 'sup_msg', text: '你说，改成什么？直接打字就行。' });
      return { to: 'together' };
    }
    if (o.act === 'what') {
      r.explained = true;
      this.d.choice(acc, seq, index, '小事指什么');
      this.ask(acc);
      return { to: 'together' };
    }
    // 发出去以后规矩变了，这条对不上了：不动，往下走
    if (!this.msg(acc)) {
      this.d.choice(acc, seq, -1, '规矩刚改过，这条先没动');
      this.next(acc);
      this.ask(acc);
      return { to: 'together', note: '规矩刚改过，这条先没动' };
    }
    const said = this.apply(acc, o.act);
    this.d.choice(acc, seq, index, said);
    this.next(acc);
    this.ask(acc);
    return { to: 'together' };
  }
  private next(acc: string) { const r = this.acc(acc).run!; r.i++; r.waiting = undefined; r.again = undefined; r.at = this.now(); this.save(); }

  // ---------------- 用户打字的那一轮：给 Awen 看的、她的工具 ----------------

  private plain(acc: string): string {
    const r = this.st[acc]?.run, x = this.msg(acc);
    if (!r || !x) return '';
    return `${x.m.n ? `第 ${x.m.n} 句 / 共 ${x.m.of} 句：` : ''}${x.text.replace(/\n+/g, ' ')} 按钮：${x.opts.map(([act, l]) => `${l}（${act}）`).join('、')}`;
  }
  /** 正在过的时候，聊天轮输入里的一节 */
  section(acc: string): string {
    const a = this.st[acc], r = a?.run;
    if (!r) return a && !a.agreed && !a.legacy && a.tries ? '## 和用户约怎么分工\n还没约完就停了（一开始放多少、规矩怎么改、多久一起过）。用户说起这个，rules_review 的 start 能接着约。' : '';
    const q = this.plain(acc);
    if (!q) return '';
    return [`## 正在和用户${r.kind === 'agree' ? '约怎么分工' : '一起过规矩'}`,
      `系统在聊天里一条条问，他点按钮系统自己记、自己问下一条；他打字说的由你来接。现在问的是：${q}`,
      r.waiting ? '他点了「我来改」，在等他说改成什么。' : '',
      `他说的是在回答这条、要换时间：用 rules_review 落下去。说的是别的事（包括“等下，先帮我……”）：照常办，这趟还开着、按钮一直有效，聊完静下来系统会把这条重新问一遍（想马上接着问用 show）；只有他说不过了、下次再说，才是 later。${r.log.length ? `已经答过：${r.log.join('；')}。` : ''}`].filter(Boolean).join('\n');
  }
  /** rules_review 工具。typed：这一轮有用户亲口说的话 */
  tool(acc: string, q: Record<string, unknown>, typed: boolean): Record<string, unknown> {
    const a = this.acc(acc), r = a.run, op = String(q.action ?? '');
    const need = () => { if (!typed) throw new Error('这一轮没有用户亲口说的话，不能替他答'); };
    if (op === 'status') return { running: !!r, ...(r ? { now: this.plain(acc) } : {}), schedule: schedOf(this.d.doc(acc)) ? schedText(schedOf(this.d.doc(acc))!) : '没约', ...(a.last ? { last: this.d.when(acc, a.last) } : {}),
      held: a.pending.map((p) => ({ section: p.section, ...(p.replaces.length ? { now: p.replaces } : {}), to: p.line || '删掉', why: p.why })),
      classes: this.classes(acc).map((c) => ({ project: c.project, name: c.name, state: c.state, streak: c.n })) };
    if (op === 'start') {
      need();
      if (!r) return this.start(acc);
      // 已经开着：停在开场的就是“开始”，中途的接着问现在这条
      if (r.steps[r.i]?.k === 'open' && !r.due) return this.answered(acc, 'go', undefined, 0);
      r.due = true;
      this.save();
      return { ok: true, note: '已经在过了，你说完系统接着问' };
    }
    if (op === 'class') {
      need();
      const cs = this.classes(acc).filter((x) => ruleKey(x.name) === ruleKey(String(q.name ?? '')) && (!q.project || x.project === q.project)), c = cs[0];
      if (cs.length > 1) throw new Error(`几个项目都有这一类，project 写清是哪个：${cs.map((x) => x.project ?? '不属于项目的').join(' / ')}`);
      if (!c) throw new Error('没有这一类，status 里有现在的几类；别的用 remember 记成规矩');
      const s = r && !r.due ? r.steps[r.i] : undefined, give = q.choice === 'give';
      // 正问着的就是这一类：算答了这条
      if (s && 'key' in s && s.key === c.key) return this.answered(acc, s.k === 'unused' ? (give ? 'keep' : 'drop') : give ? 'give' : 'ask');
      return { ok: true, note: this.decide(acc, c.key, give) };
    }
    if (op === 'schedule') {
      need();
      const old = schedOf(this.d.doc(acc)) ?? DEFAULT_SCHED;
      const x: Sched = { every: q.every_weeks == null ? old.every : Number(q.every_weeks) === 2 ? 2 : 1, dow: q.weekday == null ? old.dow : Number(q.weekday) % 7, time: q.time == null ? old.time : String(q.time).padStart(5, '0') };
      if (!Number.isInteger(x.dow) || x.dow < 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time)) throw new Error('weekday 写 0（周日）到 6（周六），time 写 HH:MM');
      if (r && r.steps[r.i]?.k === 'every' && !r.due) return this.answered(acc, `s${x.every}-${x.dow}-${x.time}`);
      this.put(acc, putSched(this.d.doc(acc), x));
      this.syncWake(acc, a);
      return { ok: true, schedule: schedText(x) };
    }
    if (!r) throw new Error('现在没在过规矩；要开始用 start');
    if (op === 'show') {
      r.due = true;
      this.save();
      return { ok: true, note: '你这一轮说完，系统把这条重新放到最下面' };
    }
    if (op === 'later') {
      need();
      if (r.seq) this.d.choice(acc, r.seq, -1, '剩下的下次再说');
      this.stop(acc);
      return { ok: true, note: '停了，答过的算数，没答的攒到下次' };
    }
    if (op !== 'answer') throw new Error('action 要写 answer / show / later / start / schedule / class / status');
    need();
    if (r.due) throw new Error('这一条已经答过了，下一条等你说完才发');
    const text = String(q.text ?? '').trim(), x = this.msg(acc);
    if (!x) throw new Error('这条已经对不上了');
    const want = String(q.choice ?? '').trim();
    const opt = x.opts.find(([act, l]) => act === want || l === want);
    const s = r.steps[r.i];
    if (text && ['mode', 'learn', 'rule', 'edit'].includes(s.k)) return this.answered(acc, 'edit', text);
    if (!opt || ['edit', 'what'].includes(opt[0])) throw new Error(`choice 写按钮里的一个：${x.opts.map(([, l]) => l).join(' / ')}；他自己说了改成什么的写 text`);
    if (opt[0] === 'later' || opt[0] === 'tomorrow') {
      if (r.seq) this.d.choice(acc, r.seq, x.opts.indexOf(opt), opt[1]);
      this.stop(acc, opt[0] === 'tomorrow' ? this.d.tomorrow(acc) : undefined);
      return { ok: true, note: '停了，没答的攒到下次' };
    }
    return this.answered(acc, opt[0], undefined, x.opts.indexOf(opt));
  }
  private answered(acc: string, act: string, text?: string, index = -1): Record<string, unknown> {
    const r = this.acc(acc).run!, seq = r.seq;
    const said = this.apply(acc, act, text);
    if (seq) this.d.choice(acc, seq, index, said);
    this.next(acc);
    r.due = true;
    this.save();
    const more = r.steps.length - r.i;
    return { ok: true, done: said, note: more ? `记好了。还有 ${more} 条，下一条系统在你说完后发（带按钮），不用你预告；结果系统已经写在那条下面，没别的要说就不用再发消息` : '记好了，这是最后一条，系统在你说完后把这次过的列出来收尾，不用你总结' };
  }
  /** 她这一轮说完了：该发的下一步发出去 */
  roundEnd(acc: string) { const r = this.st[acc]?.run; if (r?.due && this.d.free(acc)) this.ask(acc); }
}
