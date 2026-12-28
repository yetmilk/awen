// 删掉 / 改写用户规矩（设置 › 我的规矩那份短文）里已有的一条：Awen 的 edit_rule 用。
// - 先定位到唯一的一条（原文、能唯一认出它的一段、或候选给的 id）；找不到或对上多条都不动，报错里列出候选
// - 只动那一行，其余原样；存版本、撤销走 memory.ts
// 怎么算一条和设置页（public/memrules.js）一致：每个列表行一条；不带横线的段落也算一条，紧挨着列表的小标题不算。
import crypto from 'node:crypto';
import { ABOUT, HEAD, PROJECT, endpointProblem, overlap } from './ruledoc';

const ITEM = /^(\s*(?:[-*+•]|\d+[.、)）])\s+)(.*)$/;
const TAGS = /（(?:Awen |秘书|总管)记）/g;
const DATES = /(?:\s*（\d{1,2}-\d{1,2}）)+\s*$/; // 只认全角，和设置页一致：“(16-9)”是用户自己的内容

export interface RuleItem {
  /** 第几行 */
  ln: number;
  /** 行首的横线 / 编号 */
  pre: string;
  /** 正文：不带日期和“Awen 记”标记 */
  text: string;
  /** Awen 记的（带日期或标记） */
  aw: boolean;
  kind: 'global' | 'project' | 'about';
  project?: string;
  id: string;
}

const strip = (s: string) => s.replace(TAGS, '').replace(DATES, '').trim();
/** 比对用：不分大小写、全半角，不看空白和标点；数字里的“1.5”“18:00”和“> % +”这类改变意思的符号留着 */
export const ruleKey = (s: string) => strip(s).normalize('NFKC').toLowerCase()
  .replace(/[\p{P}\p{S}\s]/gu, (c, i: number, all: string) => (/[<>=≤≥≠+%]/.test(c) || (/[.:,/-]/.test(c) && /\d/.test(all[i - 1] ?? '') && /\d/.test(all[i + 1] ?? '')) ? c : ''));
/** 含有这一段，且两头没有把一个数字切开（“最多 1”对不上“最多 10”“最多 1.5”） */
function hasPart(text: string, part: string) {
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    const cutHead = /^\d/.test(part) && /\d[.:,/-]?$/.test(text.slice(0, i));
    const cutTail = /\d$/.test(part) && /^[.:,/-]?\d/.test(text.slice(i + part.length));
    if (!cutHead && !cutTail) return true;
  }
  return false;
}

export function ruleItems(doc: string): RuleItem[] {
  const lines = String(doc ?? '').split('\n');
  const seen = new Map<string, number>();
  const out: RuleItem[] = [];
  let kind: RuleItem['kind'] = 'global';
  let project: string | undefined;
  lines.forEach((line, ln) => {
    if (!line.trim()) return;
    const h = HEAD.exec(line);
    if (h) {
      // 认不出的标题归在当前节里（和 ruledoc.ts sections 一致）
      const p = PROJECT.exec(h[1]);
      if (p) { kind = 'project'; project = p[1].trim(); }
      else if (/^通用/.test(h[1])) { kind = 'global'; project = undefined; }
      else if (ABOUT.test(h[1])) { kind = 'about'; project = undefined; }
      return;
    }
    const it = ITEM.exec(line);
    if (!it) {
      const next = lines.slice(ln + 1).find((l) => l.trim());
      if (next && ITEM.test(next) && !HEAD.test(next)) return; // 小标题
    }
    const body = it ? it[2] : line.trim();
    const text = strip(body);
    // id 由节 + 整行算出来：内容没变就一直是它；一模一样的几行按出现次序区分
    const base = JSON.stringify([kind, project?.toLowerCase(), line.trim()]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push({ ln, pre: it ? it[1] : '', text, aw: text !== body.trim(), kind, ...(project ? { project } : {}),
      id: crypto.createHash('sha1').update(base + n).digest('hex').slice(0, 8) });
  });
  return out;
}

export const where = (x: RuleItem) => (x.kind === 'project' ? '项目 ' + x.project : x.kind === 'about' ? '关于你' : '通用');
const listed = (xs: RuleItem[]) => xs.slice(0, 8).map((x) => `\n[${x.id}] ${where(x)}：${x.text}`).join('') + (xs.length > 8 ? `\n……还有 ${xs.length - 8} 条` : '');

export interface RuleEdit {
  action: unknown;
  match?: unknown;
  id?: unknown;
  scope?: unknown;
  /** 只在这个项目一节里找：说的名字、规矩里用的名字、别名 */
  projects?: string[];
  text?: unknown;
  /** 用户这一轮亲口打的字（放宽默认终点时核对） */
  userTyped?: string;
  /** 今天（YYYY-MM-DD，按用户的时区） */
  day: string;
}

function locate(doc: string, w: RuleEdit): RuleItem {
  const all = ruleItems(doc);
  const id = String(w.id ?? '').trim().replace(/^\[|\]$/g, '');
  if (id) {
    const x = all.find((i) => i.id === id);
    if (!x) throw new Error(`没有 id 是 ${id} 的条目（可能已经改过或删掉了），没有改动`);
    return x;
  }
  const want = ruleKey(String(w.match ?? ''));
  if (!want) throw new Error('要写 match（那一条的原文或其中一段）或 id');
  const names = (w.projects ?? []).map((n) => n.trim().toLowerCase());
  const kind = names.length ? 'project' : w.scope === 'global' || w.scope === 'project' || w.scope === 'about' ? w.scope : undefined;
  const pool = all.filter((x) => (!kind || x.kind === kind) && (!names.length || names.includes(x.project!.toLowerCase())));
  const find = (xs: RuleItem[]) => {
    const same = xs.filter((x) => ruleKey(x.text) === want);
    return same.length ? same : xs.filter((x) => hasPart(ruleKey(x.text), want));
  };
  const hits = find(pool);
  if (hits.length > 1) throw new Error(`对上了 ${hits.length} 条，没有改动。候选：${listed(hits)}`);
  if (hits.length === 1) {
    // 太短的片段碰巧只对上一条，不能当成就是它
    if (ruleKey(hits[0].text) !== want && want.length < 4) throw new Error(`“${String(w.match).trim()}”太短，认不准，没有改动。候选：${listed(hits)}`);
    return hits[0];
  }
  const elsewhere = kind ? find(all) : [];
  if (elsewhere.length) throw new Error(`这一节里没有这条，没有改动。别的地方有：${listed(elsewhere)}`);
  const said = String(w.match);
  const near = all.map((x) => ({ x, s: Math.max(overlap(said, x.text), overlap(x.text, said)) })).filter((r) => r.s >= 0.3).sort((a, b) => b.s - a.s).slice(0, 5).map((r) => r.x);
  throw new Error(`规矩里没有这条，没有改动。${near.length ? '相近的：' + listed(near) : '也没有相近的'}`);
}

/** 算出删 / 改之后的全文；定位不到唯一一条、或不该改的抛出原因 */
export function editRule(doc: string, w: RuleEdit): { doc: string; section: string; before: string; after?: string } {
  if (w.action !== 'delete' && w.action !== 'update') throw new Error('action 要写 delete 或 update');
  const x = locate(doc, w);
  const lines = doc.split('\n');
  let after: string | undefined;
  if (w.action === 'delete') lines.splice(x.ln, 1);
  else {
    after = strip(String(w.text ?? '').trim().replace(/\s*\n\s*/g, ' ').replace(/^[-*]\s+/, ''));
    if (!after) throw new Error('update 要写 text（改成的内容）');
    if (!x.pre && HEAD.test(after)) throw new Error('这一条不能改成标题（# 开头）');
    // 原来就更长的条目，改的时候不逼着缩短
    const max = Math.max(200, x.text.length);
    if (after.length > max) throw new Error(`太长了：一句话写清楚（${max} 字以内）`);
    if (after === x.text) throw new Error('和原来一样，没有改动');
    const dup = ruleItems(doc).find((i) => i.ln !== x.ln && where(i) === where(x) && ruleKey(i.text) === ruleKey(after!));
    if (dup) throw new Error(`这一节里已经有一样的了，没有改动：${listed([dup])}`);
    // Awen 记的更新日期；用户自己写的照旧不带日期
    lines[x.ln] = x.pre + after + (x.aw ? `（${w.day.slice(5)}）` : '');
  }
  const next = lines.join('\n');
  const bad = endpointProblem(doc, next, w.userTyped);
  if (bad) throw new Error(bad);
  return { doc: next, section: where(x), before: x.text, ...(after ? { after } : {}) };
}

/** 新的一版里又写回来的、用户从那一节删掉过的条目 */
export function broughtBack(next: string, removed: { text: string; section: string }[]): string | undefined {
  return ruleItems(next).find((x) => removed.some((r) => r.text === x.text && r.section === where(x)))?.text;
}
