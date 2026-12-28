// 记规矩之前先对照已有的：找相近的条目、把几条合成一条。
// Awen 当场记（remember）、回看你的话（habits.ts）、事项里说的“记住……”（执行 AI 的 remember_rule）三条路共用。
// 这里只管“有没有相近的、怎么合”；是不是同一件事、合成什么，由 Awen 定。
import { overlapOf, appendRule } from './ruledoc';
import type { LearnedRule } from '../../shared/inbox';
import { ruleItems, ruleKey, where, type RuleItem } from './ruleedit';

/** 多像算相近：拿真实规矩校准的，说同一件事的在 0.29 以上，不相干的在 0.24 以下 */
const NEAR = 0.26;
/** 两句话有多像：谁的话被另一句盖住得多，按多的那边算 */
export const alike = (a: string, b: string) => { const p = overlapOf(a, b), q = overlapOf(b, a); return p.hit >= 2 ? Math.max(p.ratio, q.ratio) : 0; };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 和这句话相近的已有条目（最像的在前，最多 5 条）；section 是要记进的那一节（where 的写法）。
 *  记进某个项目的只看这个项目和通用；记进通用的全看。默认终点那一行有自己的写法，不算 */
export function nearRules(doc: string, said: string, section = '通用'): RuleItem[] {
  return ruleItems(doc)
    .filter((x) => (section === '通用' || x.kind === 'global' || same(where(x), section)) && !/^默认终点\s*[:：]/.test(x.text))
    .map((x) => ({ x, s: alike(said, x.text) }))
    .filter(({ s }) => s >= NEAR)
    .sort((p, q) => q.s - p.s)
    .slice(0, 5)
    .map(({ x }) => x);
}

export const nearView = (xs: RuleItem[]) => xs.map((x) => ({ id: x.id, section: where(x), text: x.text }));

/** 带 id 的规矩全文（给 Awen 看，合并时按 id 指） */
export function rulesWithIds(doc: string): string {
  const lines = String(doc ?? '').split('\n');
  for (const x of ruleItems(doc)) lines[x.ln] = `${x.pre}[${x.id}] ${lines[x.ln].slice(x.pre.length)}`;
  return lines.join('\n');
}

const REF = /^\s*(?:[-*]\s+)?\[?([0-9a-f]{8})\]?(?:\s+|$)/;
/** “[id] 原文”去掉 id */
export const refText = (ref: string) => ref.replace(REF, '').trim();

/** 按 id 或原文找到要合并的条目；section 给了，只写原文的就只在这一节里找 */
export function findRules(doc: string, refs: string[], section?: string): { items: RuleItem[]; missing: string[] } {
  const all = ruleItems(doc);
  const items: RuleItem[] = [], missing: string[] = [];
  for (const ref of refs) {
    const id = REF.exec(ref)?.[1];
    const want = ruleKey(refText(ref));
    const pool = section ? all.filter((x) => same(where(x), section)) : all;
    let hit = id ? all.find((x) => x.id === id) : undefined;
    if (!hit && want) {
      const exact = pool.filter((x) => ruleKey(x.text) === want);
      const part = want.length >= 8 ? pool.filter((x) => ruleKey(x.text).includes(want)) : [];
      hit = exact[0] ?? (part.length === 1 ? part[0] : undefined);
    }
    if (!hit) missing.push(ref);
    else if (!items.some((x) => x.ln === hit!.ln)) items.push(hit);
  }
  return { items, missing };
}

/** 在某一节末尾加一行（section 是 where 的写法；“关于你”放最后，只给 Awen 自己看，没有就新建） */
export function addTo(doc: string, row: string, section: string, aliases: string[] = []): string {
  if (section !== '关于你') return appendRule(doc, row, /^项目 (.+)$/.exec(section)?.[1], aliases);
  const lines = doc.replace(/\s+$/, '').split('\n');
  const at = lines.findIndex((l) => /^#{1,3}\s*关于你\s*$/.test(l));
  if (at < 0) return [...lines, '', '# 关于你', '- ' + row].join('\n') + '\n';
  let end = lines.findIndex((l, i) => i > at && /^#{1,3}\s/.test(l));
  if (end < 0) end = lines.length;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, '- ' + row);
  return lines.join('\n') + '\n';
}

/** 一模一样的那一条：先在说的那一节里找，那一节没有、全文又只有一条才算 */
export function exactRule(doc: string, text: string, section?: string): RuleItem | undefined {
  const hits = ruleItems(doc).filter((x) => ruleKey(x.text) === ruleKey(text));
  return hits.find((x) => section && same(where(x), section)) ?? (hits.length === 1 ? hits[0] : undefined);
}

/**
 * 用一句话换掉这几条：放在第一条的位置，其余的拿掉。to 给了（要记进的那一节）而这几条都不在那一节，就全拿掉、加到那一节末尾。
 * row 是整行正文（带不带日期由调用方定）
 */
export function mergeRules(doc: string, items: RuleItem[], row: string, to?: { section: string; aliases?: string[] }): { doc: string; section: string } {
  const keep = to ? items.find((x) => same(where(x), to.section)) : items[0];
  const drop = new Set(items.filter((x) => x !== keep).map((x) => x.ln));
  const next = doc.split('\n').flatMap((l, i) => (i === keep?.ln ? [(keep.pre || '- ') + row] : drop.has(i) ? [] : [l])).join('\n');
  if (keep) return { doc: next, section: where(keep) };
  return { doc: addTo(next, row, to!.section, to!.aliases), section: to!.section };
}

/** 两版规矩差在哪：改写 / 合并成了哪条（before 是原来的）、新加的、去掉的。只变了日期不算 */
export function ruleDiff(before: string, after: string): LearnedRule[] {
  const k = (x: RuleItem) => where(x) + '\n' + x.text;
  const old = ruleItems(before), now = ruleItems(after);
  const had = new Set(old.map(k)), has = new Set(now.map(k));
  const gone = old.filter((x) => !has.has(k(x)));
  const taken = new Set<RuleItem>();
  const out: LearnedRule[] = now.filter((x) => !had.has(k(x))).map((x) => {
    const from = gone.filter((g) => !taken.has(g) && (g.text === x.text || alike(x.text, g.text) >= NEAR));
    from.forEach((g) => taken.add(g));
    return { text: x.text, section: where(x), ...(from.length ? { changed: true, before: from.map((g) => ({ text: g.text, section: where(g) })) } : {}) };
  });
  // 只改了一条、说法差得远对不上的：就是那一条改的
  const left = gone.filter((g) => !taken.has(g));
  if (left.length === 1 && out.length === 1 && !out[0].before && out[0].section === where(left[0])) return [{ ...out[0], changed: true, before: [{ text: left[0].text, section: where(left[0]) }] }];
  return [...out, ...left.map((g) => ({ text: g.text, section: where(g), off: true }))];
}

export const changeTitle = (xs: LearnedRule[]) => {
  const n = (f: (x: LearnedRule) => unknown) => xs.filter(f).length;
  const add = n((x) => !x.off && !x.changed), mod = n((x) => !x.off && x.changed), del = n((x) => x.off);
  return `你的规矩动了 ${xs.length} 条：` + [add && `新记 ${add}`, mod && `改写 ${mod}`, del && `删掉 ${del}`].filter(Boolean).join('、');
};
