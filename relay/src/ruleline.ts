// 规矩里的某一条：按那句话找到、改、撤、恢复（聊天里「以后照这个做」的卡片、收件箱「按你上次的做法」用；收件箱稿子见 docs/proposals/inbox-source/）。
// 做法就是「我的规矩」里的一行，不另存一套；这里只按行动那一条，其余原样。

const ITEM = /^(\s*(?:[-*+•]|\d+[.、)）])\s+)?(.*)$/;
const DATE = /\s*[（(](?:\d{2,4}-)?\d{1,2}-\d{1,2}[)）]\s*$/;
const HEAD = /^#{1,3}\s/;
const key = (s: string) => s.replace(DATE, '').replace(/[\s“”"'「」，。、；：:,.;!！?？]/g, '').toLowerCase();

export interface RuleLine {
  ln: number;
  /** 去掉日期的那句话 */
  text: string;
  /** 带日期：Awen 从你说的话里记下的 */
  learned: boolean;
}

export function ruleLines(doc: string): RuleLine[] {
  return String(doc ?? '').split('\n').flatMap((l, ln) => {
    if (!l.trim() || HEAD.test(l)) return [];
    const body = ITEM.exec(l)![2].trim();
    return body ? [{ ln, text: body.replace(DATE, '').trim(), learned: DATE.test(body) }] : [];
  });
}

/** 找这一条：先要一样的；再认只写了其中一段的（至少 8 个字，而且只对得上一条） */
export function findRule(doc: string, q: unknown): RuleLine | undefined {
  const want = key(String(q ?? '').trim().replace(/^[-*]\s+/, ''));
  if (!want) return;
  const all = ruleLines(doc);
  const same = all.find((r) => key(r.text) === want);
  if (same || want.length < 8) return same;
  const part = all.filter((r) => key(r.text).includes(want));
  return part.length === 1 ? part[0] : undefined;
}

export const cleanRule = (v: unknown) => {
  const s = String(v ?? '').trim().replace(/\s*\n\s*/g, ' ');
  if (!s) throw new Error('做法不能为空');
  if (s.length > 200) throw new Error('太长了：一句话写清楚（200 字以内）');
  return s;
};

/** 第几行在哪一节：通用 / 项目 xx */
export function sectionAt(doc: string, ln: number): string {
  for (const l of doc.split('\n').slice(0, ln).reverse()) {
    const p = /^#{1,3}\s*项目\s*[:：]?\s*(.+?)\s*$/.exec(l)?.[1];
    if (p) return '项目 ' + p;
    if (/^#{1,3}\s*通用/.test(l)) break;
    if (/^#{1,3}\s*关于你\s*$/.test(l)) return '关于你';
  }
  return '通用';
}
