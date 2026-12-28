// 执行 AI 要记进规矩（remember_rule）时的两道核对（12-24）：
//  - 规矩里已经有同样意思的：告诉它“已记过”和那条原文，不再写、也不再向用户提。
//  - 没有、它那个事项里又核对不到用户原话的：交给聊天里的 Awen 对照用户亲口说过的话定（记在 workLog.awenTodos，awentodo.ts），不让用户补话。
//    执行 AI 的转述不算原话：她要照着记，也得和用户真打过的字对得上（unsaid）。
// 只有纯函数，接线在 server.ts。
import type { WorkLog } from '../../shared/protocol';
import { overlap, overlapOf } from './ruledoc';
import { ruleItems, ruleKey, where, type RuleItem } from './ruleedit';
import { alike } from './rulemerge';

/** 和用户的原话核对不上（不是别的写不进去的原因）：交给 Awen 核对 */
export class RuleUnsaid extends Error {}

const SAME = 0.55;
/** 说的是“不要 / 别”：反着说的两句字面很像，不能当成同一条 */
const negative = (s: string) => /别(?!的|人|处)|无需|勿|禁止|不(?!过来|过|然|仅|同|管|错|清|到位)/.test(s);
const clauses = (s: string) => s.split(/[，。；、！？,;!?（）()\n]+/).map((x) => x.trim()).filter(Boolean);
/** 数字和英文词（1.5、P2、main）：换了一个就是另一回事 */
const tokens = (s: string) => new Set(s.normalize('NFKC').toLowerCase().match(/[a-z][a-z0-9_.-]*|\d+(?:[.:]\d+)*/g) ?? []);

function sameMeaning(said: string, rule: string): boolean {
  if (overlap(said, rule) < SAME) return false;
  const has = tokens(rule);
  if ([...tokens(said)].some((x) => !has.has(x))) return false;
  const parts = clauses(rule);
  return clauses(said).every((c) => {
    const { hit, ratio } = overlapOf(c, rule);
    // 多说了一层（例外、条件）：不算同一条；太短的半句只看有没有说反
    if (!hit) return c.length < 4 && !negative(c);
    if (ratio < 0.3) return false;
    const best = parts.map((p) => ({ p, n: overlap(c, p) })).sort((a, b) => b.n - a.n)[0];
    return negative(c) === negative(best.p);
  });
}

/** 规矩里已经有的同一条（只看通用和这个项目的，别的项目、“关于你”不给执行 AI）。projects：这个项目在规矩里的几个叫法；要记进通用的只看通用 */
export function knownRule(doc: string, said: string, projects: string[] = []): RuleItem | undefined {
  const names = new Set(projects.map((n) => ('项目 ' + n).toLowerCase()));
  const pool = ruleItems(doc).filter((x) => x.kind === 'global' || (x.kind === 'project' && names.has(where(x).toLowerCase())));
  return pool.find((x) => ruleKey(x.text) === ruleKey(said))
    // 默认终点管着自动做到哪一步：只认一字不差的
    ?? (/终点/.test(said) ? undefined : pool.filter((x) => sameMeaning(said, x.text)).sort((a, b) => overlap(said, b.text) - overlap(said, a.text))[0]);
}

/** 用户亲口打过的一句 */
export interface OwnSaid { at: number; where: string; text: string }

/**
 * 要记的这句和用户说过的对不对得上：同一处连着的三句合起来看（常常先说一句、再补一句），和 rememberGate 一样的宽严；
 * 再逐个半句看，多出来的条件用户没说过、规矩里原来也没有的不行。返回对不上的那部分，都对得上返回 undefined
 */
export function unsaid(rule: string, said: OwnSaid[], doc = ''): string | undefined {
  const by = new Map<string, string[]>();
  for (const s of said) by.set(s.where, [...(by.get(s.where) ?? []), s.text]);
  const near = [...by.values()].flatMap((xs) => xs.map((_, i) => xs.slice(i, i + 3).join('\n')))
    .filter((x) => { const o = overlapOf(rule, x); return o.hit >= 2 && o.ratio >= 0.4; });
  if (!near.length) return rule;
  const from = [...near, ...ruleItems(doc).map((x) => x.text)];
  // 三个字以内的半句太短，看不出来
  return clauses(rule).find((c) => c.length > 3 && !from.some((x) => overlap(c, x) >= 0.25));
}

/** 字面上最像的几句原话（给 Awen 对照） */
export const nearSaid = (rule: string, said: OwnSaid[], n = 3): OwnSaid[] =>
  said.map((s) => ({ s, n: alike(rule, s.text) })).filter((x) => x.n >= 0.2).sort((a, b) => b.n - a.n).slice(0, n).map((x) => x.s);

export type RuleCheck = { said: string; /** 要记进哪一节（规矩里的叫法） */ section: string };

/** 交给聊天里的 Awen 的那一句（awentodo.ts 的 text） */
export const checkText = (c: RuleCheck) => `核对执行 AI 想记进规矩（${c.section}）的一条：${c.said}`;

/** 她那一轮输入里跟在后面的说明和对得上的原话 */
export function checkAsk(c: RuleCheck, quotes: { when: string; where: string; text: string }[]): string {
  return ['这是执行 AI 的转述，不是用户的原话。对照用户亲口说过的：说过、以后都适用、规矩里还没有的，用 remember 记，只写用户说过的，不添条件；没说过、只是一次性安排、或规矩里已经有了的，不记。都不用找用户确认或补话，也不发到聊天，最后写一句结论就行。',
    quotes.length ? '字面上最像的用户原话：' + quotes.map((q) => `[${q.when} ${q.where}] ${q.text}`).join('；') : '系统没找到字面上像的用户原话。'].join('\n');
}

/** 她判断事项、交差时要知道的：这条规矩另有一轮在核对 / 核对过了，不然看到执行 AI 提起会再去问用户要不要记 */
export function checkFacts(w: Pick<WorkLog, 'awenTodos' | 'ledger'> | undefined): string[] {
  const open = (w?.awenTodos ?? []).flatMap((x) => x.rule ? [`“${x.rule.said}”正由聊天里的你对照用户原话核对`] : []);
  const done = (w?.ledger ?? []).filter((x) => x.by === 'awen' && DONE.test(x.text)).slice(-3).map((x) => x.text);
  const all = [...open, ...done];
  return all.length ? [`执行 AI 想记进规矩的由系统另外核对，这里不用管：不问用户要不要记，也不跟用户提。${all.join('；')}`] : [];
}
const DONE = /^Awen (?:核对过|这次没核对成)/;
