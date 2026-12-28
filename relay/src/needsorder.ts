// 「待你处理」按这个用户自己规矩里写的优先级排（12-24）。
// 规矩是自由文字，两步都请 Awen（辅助活的低档型号）读，结果存盘，内容没变就不再问：
//  1. 规矩里像在说先后的几行变了 → 读一次：分几档、同一档里新的还是旧的在前。没有这样的行就不问，直接默认顺序。
//  2. 挂着的哪几件还没对过档（新挂的、内容变了的）→ 攒成一次问完。
// 没判断出来 / 电脑不在线：这一件照默认的来（有时限的在前、越快到期越前，其余新的在前），过一阵再试，不挡显示、不丢卡片。
//
// 排法 orderNeeds 和网页 relay/public/needsorder.js 一致，改一边要改另一边；needsorder.test.ts 两边对着跑。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NeedsOrderView } from '../../shared/needsorder';
import { listAsks, needsItems, type NeedsInput, type NeedsItem } from './needslist';
import { sections } from './ruledoc';

const num = (name: string, def: number) => { const v = Number(process.env[name]); return process.env[name] && Number.isFinite(v) && v >= 0 ? v : def; };
export const ORDER = {
  /** 有变化后攒多久再问 */
  waitMs: num('NEEDS_ORDER_WAIT_MS', 1200),
  /** 多久兜底看一遍（跨天、没成的重试） */
  tickMs: num('NEEDS_ORDER_TICK_MS', 30_000) || 30_000,
  /** 没成：过多久再试，每次翻 4 倍，最多半小时 */
  retryMs: num('NEEDS_ORDER_RETRY_MS', 60_000),
  timeoutMs: 90_000,
  /** 一次最多问几件；防失控：一个账号一天最多问几次 */
  batch: 30,
  perDay: 200,
};

// ---------------- 排（纯函数，和 public/needsorder.js 一致） ----------------

const sinceOf = (i: NeedsItem) => i.kind === 'session' ? i.p.shownAt ?? i.p.since : i.kind === 'uask' ? i.a.since : i.kind === 'sup-confirm' ? i.c.at : i.kind === 'ask' ? i.ev.ts : i.kind === 'update-fail' ? i.m.update?.at ?? 0 : 0;
/** 什么时候到期（没有时限是 undefined） */
export const dueOf = (i: NeedsItem): number | undefined => i.kind === 'session' ? i.p.expiresAt : i.kind === 'uask' ? i.a.expiresAt : i.kind === 'peer-review' ? i.list[0]?.until : undefined;
/** 同一个会话换了新问题、同一个 id 又挂了一次，都算另一件 */
export const rankKey = (i: NeedsItem): string => i.kind === 'session' ? `${i.key}:${i.p.since}` : i.kind === 'uask' ? `ua:${i.a.sessionId || ''}:${i.a.id}:${i.a.since}` : i.key;

/** 排好：先按档，同一档快到期的在前；同一事项的挨着，位置按里面最靠前的一件；过期了的在最后 */
export function orderNeeds(items: NeedsItem[], o: NeedsOrderView | undefined, now: number): NeedsItem[] {
  const ranks = o?.ranks ?? {}, sign = o?.old ? 1 : -1;
  const rows = items.map((i, n) => {
    const due = dueOf(i), rank = ranks[rankKey(i)], late = (i.kind === 'uask' && i.a.state === 'expired') || (!!due && due <= now);
    // 没判断出来的：有时限的先放最前，别的放最后；规矩没说到的（0）排在说到的后面
    return { i, n, due: due || Infinity, at: sinceOf(i), tier: late ? Infinity : rank ? rank : rank === 0 || !due ? 1e6 : 0 };
  });
  rows.sort((a, b) => (a.tier === b.tier ? 0 : a.tier - b.tier) || (a.due === b.due ? 0 : a.due - b.due) || sign * (a.at - b.at) || a.n - b.n);
  const by = new Map<string, NeedsItem[]>();
  for (const { i } of rows) {
    const t = ('taskId' in i && i.taskId) || i.key; // 不属于事项的各排各的
    if (!by.has(t)) by.set(t, []);
    by.get(t)!.push(i);
  }
  return [...by.values()].flat();
}

// ---------------- 读规矩、对档 ----------------

interface Rule { tiers: string[]; old?: true; /** 档里说到“今天”这类跟日期走的：跨天要重新对 */ byDay?: true; /** 从规矩哪几行读出来的 */ from: string[] }
interface Store { key: string; rule: Rule; ranks: Record<string, { sig: string; tier: number }> }
const EMPTY: Rule = { tiers: [], from: [] };

/** 规矩里可能在说先后的行（宁多勿少，是不是真在说「待你处理」由她读）；“关于你”不算 */
const HINT = /待你处理|待处理|优先|优先级|顺序|次序|先后|排序|排[在前后最到第]|最先|最后|靠[前后]|置顶|先[给看办处]|[一二三四五六七八九\d]\s*档|着急|紧急|急的|urgent|priorit|order|sort|first|\btop\b/i;
export function orderLines(doc: string): string[] {
  const s = sections(doc), out: string[] = [];
  const add = (text: string, where: string) => {
    const lines = text.split('\n').filter(l => l.trim());
    // 分几行写的（“按下面排：”后面跟着 1. 2. 3.）：接着的编号行、缩进行一起带上
    let on = false;
    for (const l of lines) {
      const hit = HINT.test(l), follow: boolean = on && /^(\s+\S|\s*(?:[-*]\s*)?[（(]?[\d一二三四五六七八九]+[.、)）:：])/.test(l);
      on = hit || follow;
      if (on) out.push(where + l.trim().replace(/^[-*]\s+/, ''));
    }
  };
  add(s.general, '');
  for (const p of s.projects) add(p.text, `（项目 ${p.name}）`);
  // 明说「待你处理」的放前面：行数到上限时不会被别的挤掉
  const own = (l: string) => /待你处理|待处理/.test(l);
  return [...out.filter(own), ...out.filter(l => !own(l))].map(l => l.slice(0, 600)).slice(0, 60);
}

const hash = (x: unknown) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const json = (raw: string): Record<string, unknown> | undefined => { try { return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return undefined; } };

export function parseRule(raw: string, lines: string[]): Rule | undefined {
  const o = json(raw);
  if (!o || !Array.isArray(o.tiers)) return undefined;
  const tiers = o.tiers.map(t => String(t ?? '').trim().slice(0, 200)).filter(Boolean).slice(0, 12);
  const from = (Array.isArray(o.from) ? o.from : []).map(n => lines[Number(n) - 1]).filter((l): l is string => !!l);
  if (!from.length) return tiers.length ? undefined : { ...EMPTY }; // 分了档却说不出是哪一行写的：答坏了，过一阵再问
  return { tiers, from, ...(o.same === 'old' ? { old: true as const } : {}), ...(o.by_day === true ? { byDay: true as const } : {}) };
}

/** 她答的：第几件在第几档。漏了的、编号不对的不算（下次再问） */
export function parseTiers(raw: string, count: number, tiers: number): Map<number, number> {
  const out = new Map<number, number>(), o = json(raw);
  // 抄的原话里带了引号，整段 JSON 就坏了：只把编号和档抠出来
  const list = o ? (Array.isArray(o.items) ? o.items : []) : [...raw.matchAll(/"id"\s*:\s*(\d+)\b[^{}]*?"tier"\s*:\s*(\d+)/g)].map(m => ({ id: Number(m[1]), tier: Number(m[2]) }));
  for (const x of list as Record<string, unknown>[]) {
    const id = x?.id, tier = x?.tier;
    if (Number.isInteger(id) && Number.isInteger(tier) && (id as number) >= 1 && (id as number) <= count && (tier as number) >= 0 && (tier as number) <= tiers) out.set((id as number) - 1, tier as number);
  }
  return out;
}

export interface NeedsOrderDeps {
  /** 存在哪（每个账号一个文件）；null 不存 */
  dir: string | null;
  doc(acc: string): string;
  needs(acc: string): NeedsInput;
  /** 时刻写成用户看得懂的（带日期） */
  fmt(acc: string, ms: number): string;
  /** 用户时区的今天 */
  today(acc: string): string;
  /** 请 Awen 读一次；这会儿没有能跑的电脑是 undefined，没答成是空字符串 */
  ask(acc: string, input: string): Promise<string> | undefined;
  /** 顺序可能变了 */
  changed(acc: string): void;
  now?(): number;
}

export class NeedsOrder {
  private st = new Map<string, Store>();
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<string>();
  private again = new Set<string>();
  private fails = new Map<string, { n: number; at: number; /** 当时是哪几行规矩 */ key?: string }>();
  private unasked = new Set<string>();
  /** 问过没答上的那几件（key + 内容）：等到点一起再试，不耽误新挂的 */
  private missed = new Map<string, Set<string>>();
  private used = new Map<string, { day: string; n: number }>();
  constructor(private d: NeedsOrderDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }

  private load(acc: string): Store {
    let s = this.st.get(acc);
    if (s) return s;
    s = { key: '', rule: { ...EMPTY }, ranks: {} };
    if (this.d.dir) try {
      const j = JSON.parse(fs.readFileSync(path.join(this.d.dir, acc + '.json'), 'utf8'));
      if (typeof j?.key === 'string' && Array.isArray(j.rule?.tiers) && Array.isArray(j.rule?.from) && j.ranks && typeof j.ranks === 'object') s = j as Store;
    } catch { /* 没有或坏了：重新读 */ }
    this.st.set(acc, s);
    return s;
  }
  private save(acc: string) {
    if (!this.d.dir) return;
    try {
      fs.mkdirSync(this.d.dir, { recursive: true });
      const f = path.join(this.d.dir, acc + '.json');
      fs.writeFileSync(f + '.tmp', JSON.stringify(this.load(acc)), { mode: 0o600 });
      fs.renameSync(f + '.tmp', f);
    } catch (err) { console.warn('[needsorder] 存盘失败', err); }
  }

  view(acc: string): NeedsOrderView {
    const s = this.load(acc);
    return { ranks: Object.fromEntries(Object.entries(s.ranks).map(([k, v]) => [k, v.tier])), ...(s.rule.old ? { old: true as const } : {}) };
  }

  /** 挂着的或规矩可能变了：攒一下再看 */
  poke(acc: string) {
    if (this.running.has(acc)) return void this.again.add(acc);
    if (this.timers.has(acc)) return;
    const t = setTimeout(() => { this.timers.delete(acc); void this.step(acc); }, ORDER.waitMs);
    t.unref?.();
    this.timers.set(acc, t);
  }

  /** 看一遍有没有要问的；没有就什么都不做 */
  async step(acc: string): Promise<void> {
    if (this.running.has(acc)) return void this.again.add(acc);
    this.running.add(acc);
    try { await this.run(acc); } catch (err) {
      this.failed(acc);
      console.warn('[needsorder] 没排成，先照默认顺序', acc, err);
    } finally { this.running.delete(acc); }
    if (this.again.delete(acc)) this.poke(acc);
  }

  /** 过一阵再试；没有能跑的电脑（没真问）的不算一次没成。规矩那几行又改了的马上重来 */
  private failed(acc: string, key?: string) {
    if (this.unasked.delete(acc)) return void this.fails.set(acc, { n: this.fails.get(acc)?.n ?? 0, at: this.now() + ORDER.retryMs, ...(key ? { key } : {}) });
    const n = (this.fails.get(acc)?.n ?? 0) + 1;
    this.fails.set(acc, { n, at: this.now() + Math.min(30 * 60_000, ORDER.retryMs * 4 ** Math.min(n - 1, 5)), ...(key ? { key } : {}) });
  }
  private async ask(acc: string, input: object): Promise<string | undefined> {
    const day = this.d.today(acc), u = this.used.get(acc);
    const cur = u?.day === day ? u : { day, n: 0 };
    this.unasked.add(acc);
    if (cur.n >= ORDER.perDay) return undefined;
    const p = this.d.ask(acc, JSON.stringify({ needsOrder: true, ...input }));
    if (!p) return undefined;
    this.unasked.delete(acc);
    this.used.set(acc, { day, n: cur.n + 1 });
    return await p;
  }

  private commit(acc: string, s: Store) {
    const was = JSON.stringify(this.view(acc));
    this.st.set(acc, s);
    this.save(acc);
    if (JSON.stringify(this.view(acc)) !== was) this.d.changed(acc);
  }

  private async run(acc: string) {
    const lines = orderLines(this.d.doc(acc)), key = lines.length ? hash(lines) : '';
    let s = this.load(acc);
    // 规矩里一句说先后的都没有：默认顺序，不用问
    if (!key) { if (s.key) this.commit(acc, { key, rule: { ...EMPTY }, ranks: {} }); return; }
    const f = this.fails.get(acc);
    if (f && this.now() < f.at && (f.key === undefined || f.key === key)) {
      if (s.key === key) await this.classify(acc, s); // 新挂的、内容变了的照问
      return;
    }
    this.missed.delete(acc);
    if (s.key !== key) {
      const rule = parseRule((await this.ask(acc, { rules: lines.map((text, i) => ({ id: i + 1, text })) })) ?? '', lines);
      if (!rule) {
        this.failed(acc, key);
        // 原来那几句已经改了 / 删了：别再照旧的排
        if (s.rule.from.some(l => !lines.includes(l))) this.commit(acc, { key: '', rule: { ...EMPTY }, ranks: {} });
        return;
      }
      const same = JSON.stringify(rule.tiers) === JSON.stringify(s.rule.tiers);
      s = { key, rule, ranks: same ? { ...s.ranks } : {} };
    }
    const done = await this.classify(acc, s);
    // 新读的规矩和各件的档一起换上，不先跳一次默认顺序；没对上的留着下次再问
    if (done) this.fails.delete(acc); else this.failed(acc, key);
  }

  /** 把还没对过档的问完；全对上了返回 true */
  private async classify(acc: string, s: Store): Promise<boolean> {
    if (!s.rule.tiers.length) { if (s !== this.load(acc)) this.commit(acc, { ...s, ranks: {} }); return true; }
    const now = this.now(), d = this.d.needs(acc), { items } = needsItems(d, now), today = this.d.today(acc);
    const facts = listAsks(d, now, ms => this.d.fmt(acc, ms)).asks; // 和 items 同样的顺序
    const rows = items.map((item, n) => {
      // 谁提的、推荐哪个和归哪档无关；“执行 AI 停下来等用户”会被当成有人在等他回话
      const { id: _id, since: _since, state: _state, by: _by, recommend: _rec, ...x } = facts[n] as Record<string, unknown>;
      const cut = (k: string, max: number) => (typeof x[k] === 'string' && (x[k] as string).length > max ? { [k]: (x[k] as string).slice(0, max) + '…' } : {});
      const fact = { ...x, ...cut('text', 400), ...cut('context', 300), ...(item.kind === 'uask' && item.a.why ? { why: item.a.why.slice(0, 200) } : {}) };
      return { item, key: rankKey(item), fact, sig: hash([s.rule.tiers, fact, s.rule.byDay ? today : '']) };
    });
    // 不在了的去掉
    const live = new Set(rows.map(r => r.key));
    let ranks = Object.fromEntries(Object.entries(s.ranks).filter(([k]) => live.has(k)));
    const late = (i: NeedsItem) => (i.kind === 'uask' && i.a.state === 'expired') || (dueOf(i) ?? Infinity) <= now;
    const missed = this.missed.get(acc) ?? new Set<string>(), once = (r: { key: string; sig: string }) => r.key + r.sig;
    this.missed.set(acc, missed);
    const todo = rows.filter(r => ranks[r.key]?.sig !== r.sig && !late(r.item) && !missed.has(once(r)));
    let ok = true;
    for (let i = 0; ok && i < todo.length; i += ORDER.batch) {
      let part = todo.slice(i, i + ORDER.batch);
      ranks = { ...ranks };
      // 答漏了、答坏了的当场再问一次；还不行就过一阵
      for (let n = 0; n < 2 && part.length; n++) {
        for (const r of part) missed.add(once(r));
        const raw = await this.ask(acc, { today, rule: s.rule.from, tiers: s.rule.tiers.map((text, n) => ({ tier: n + 1, text })), items: part.map((r, n) => ({ id: n + 1, ...r.fact })) });
        const got = parseTiers(raw ?? '', part.length, s.rule.tiers.length);
        for (const [n, tier] of got) { ranks[part[n].key] = { sig: part[n].sig, tier }; missed.delete(once(part[n])); }
        if (got.size < part.length) console.warn(`[needsorder] 问了 ${part.length} 件、答上 ${got.size} 件：${(raw || '没答').replace(/\s+/g, ' ').slice(0, 300)}`);
        part = part.filter((_, n) => !got.has(n));
        if (!raw) break;
      }
      if (part.length) ok = false;
    }
    if (s !== this.load(acc) || JSON.stringify(ranks) !== JSON.stringify(s.ranks)) this.commit(acc, { ...s, ranks });
    return ok;
  }
}
