// Awen 自己从相处里学你的习惯（你 2026-12-18 定的）：用户不用有意让 Awen 记什么。
// relay 每隔一阵（默认 6 小时，攒够几句你的新话才做）把你最近在 Awen 聊天和事项里说的话（带上前一句对方说的，好看懂语境）
// 交给 Awen（只读、不带工具的一轮 trigger habits），她对照现有规矩看出新的习惯 / 偏好 / 纠正，直接改进“我的规矩”：
// 加一条，或者替换掉被你推翻的旧条目。不问你；聊天里轻轻记一笔改了什么，规矩有版本记录，可改可删可恢复。
// 她觉得比较重要、拿不准的，和涉及谁说了算的（放宽权限、改默认终点）她会出来问你一句【记下】【不用】，你点了记下才写（问不问由她判断），
// 写成你自己的条目（不带日期，夜里整理不动它）。
// 她记的条目末尾带日期（MM-DD），夜里整理时只整理这些（见 agent 的 CONSOLIDATE_PROMPT）。这里只有纯函数；调度、读聊天、存规矩在 server.ts。
import { addLines } from './awendefaults';
import { similarity as similar } from './friction';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const HABITS = {
  /** 多久回看一次 */
  everyMs: num('AWEN_HABITS_MS', 6 * 3600_000),
  /** 多久看一次到没到时候 */
  checkMs: num('AWEN_HABITS_CHECK_MS', 10 * 60_000),
  /** 攒够几句你的新话才回看 */
  minNew: num('AWEN_HABITS_MIN', 6),
  /** 一次最多带几句 */
  maxSaid: 80,
  /** 没回看成（电脑不在线、判断失败）多久后再试 */
  retryMs: num('AWEN_HABITS_RETRY_MS', 3600_000),
  /** 一次最多改几条 */
  maxEdits: 5,
  lineMax: 120,
  timeoutMs: 90_000,
};

export interface Said { at: number; where: string; before?: string; text: string }
export interface HabitEdit { section: string; line: string; replaces?: string; /** 要先问你 */ ask?: boolean; why?: string }

export function habitsInput(o: { rules: string; said: Said[]; projects: string[]; tzDate: (ts: number) => string }) {
  return JSON.stringify({
    rules: o.rules.slice(0, 20000),
    projects: o.projects,
    said: o.said.slice(-HABITS.maxSaid).map(s => ({ when: o.tzDate(s.at), where: s.where, ...(s.before ? { before: s.before } : {}), user: s.text })),
  });
}

const clean = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, max) : '';

export function parseHabits(raw: string): HabitEdit[] {
  let a: unknown;
  try {
    const s = String(raw ?? '').trim();
    a = JSON.parse(s.startsWith('{') ? s : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch { return []; }
  const list = (a as { edits?: unknown })?.edits;
  if (!Array.isArray(list)) return [];
  const out: HabitEdit[] = [];
  for (const e of list) {
    const line = clean((e as HabitEdit)?.line, HABITS.lineMax);
    if (!line) continue;
    const section = clean((e as HabitEdit)?.section, 40) || '通用';
    const replaces = clean((e as HabitEdit)?.replaces, 300).replace(/（\d{2}-\d{2}）$/, '');
    const why = clean((e as HabitEdit)?.why, 200);
    // 要不要先问你，由她自己判断（不在代码里兜底）
    const ask = (e as HabitEdit)?.ask === true;
    out.push({ section, line, ...(replaces ? { replaces } : {}), ...(ask ? { ask: true } : {}), ...(why ? { why } : {}) });
    if (out.length >= HABITS.maxEdits) break;
  }
  return out;
}

/** 改进规矩：替换被推翻的旧条目，或在对应一节末尾加一条（意思已有的不加）。返回新全文和真改了的条目 */
export function applyHabits(doc: string, edits: HabitEdit[], date: string, o: { confirmed?: boolean } = {}): { doc: string; applied: string[] } {
  let text = String(doc ?? '');
  const applied: string[] = [];
  for (const e of edits) {
    // 你点了记下的：算你自己的条目（不带日期）；她自己记的带日期
    const row = o.confirmed ? e.line : `${e.line}（${date}）`;
    if (e.replaces) {
      // 只替换同一节里她自己记的（带日期的条目）；你点了记下的也能替换你写的。标题行一律不动
      const lines = text.split('\n');
      const section0 = /^(通用|general)$/i.test(e.section) ? undefined : e.section;
      let cur: string | undefined;
      const i = lines.findIndex(l => {
        const h = /^#\s*项目[:：]\s*(.+?)\s*$/.exec(l) ?? /^#\s*(关于你)\s*$/.exec(l);
        if (/^#/.test(l)) { cur = h?.[1]; return false; }
        return (cur ?? undefined)?.toLowerCase() === section0?.toLowerCase() && /^\s*[-*]\s/.test(l) && (o.confirmed || /（\d{2}-\d{2}）\s*$/.test(l)) &&
          l.replace(/^\s*[-*]\s*/, '').replace(/（\d{2}-\d{2}）\s*$/, '').trim() === e.replaces;
      });
      if (i >= 0) {
        lines[i] = '- ' + row;
        text = lines.join('\n');
        applied.push(e.line);
        continue;
      }
    }
    if (e.section === '关于你') {
      const next = addAbout(text, row, e.line);
      if (next !== text) { text = next; applied.push(e.line); }
      continue;
    }
    const section = /^(通用|general)$/i.test(e.section) ? undefined : e.section;
    // 意思已有的不加（不带日期比对，日期会拉低相似度）
    if (addLines(text, [e.line], section) === text && (!section || hasSection(text, section))) continue;
    let next = addLines(text, [row], section);
    // 没有这个项目的一节：放进通用（写明是哪个项目的）
    if (next === text && section && !hasSection(text, section)) {
      if (addLines(text, [`${section}：${e.line}`]) === text) continue;
      next = addLines(text, [`${section}：${row}`]);
    }
    if (next !== text) {
      text = next;
      applied.push(e.line);
    }
  }
  return { doc: text, applied };
}

const hasSection = (doc: string, section: string) =>
  new RegExp('^#\\s*项目[:：]\\s*' + section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'im').test(doc);

/** 记进“# 关于你”（放在全文最后，只给 Awen 自己看）；没有这一节就新建；意思已有的不加 */
function addAbout(doc: string, row: string, plain: string): string {
  const lines = doc.replace(/\s+$/, '').split('\n');
  let at = lines.findIndex(l => /^#\s*关于你\s*$/.test(l));
  if (at < 0) return [...lines, '', '# 关于你', '- ' + row].join('\n') + '\n';
  let end = lines.findIndex((l, i) => i > at && /^#\s/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(at + 1, end).map(l => l.replace(/^\s*[-*]\s*/, '').replace(/（\d{2}-\d{2}）\s*$/, '').trim()).filter(Boolean);
  if (body.some(b => similar(b, plain) >= 0.5)) return doc;
  while (end > at + 1 && !lines[end - 1].trim()) end--;
  lines.splice(end, 0, '- ' + row);
  return lines.join('\n') + '\n';
}
