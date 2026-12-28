// Awen 自己从相处里学你的习惯（你 2026-12-18 定的）：用户不用有意让 Awen 记什么。
// relay 每隔一阵（默认 6 小时，攒够几句你的新话才做）把你最近在 Awen 聊天和事项里说的话（带上前一句对方说的，好看懂语境）
// 交给 Awen（只读、不带工具的一轮 trigger habits），她对照现有规矩看出新的习惯 / 偏好 / 纠正，直接改进“我的规矩”：
// 加一条、改写、几条合成一条。规矩有版本记录，可改可删可恢复。
// 不先问你（你 12-23 定的）：你自己写的条目也能改写、合并，改完在聊天里给一张前后对比，能改回原样。
// 和已有规矩相近、她又没说要合并的，这次不写，下一次回看时带着相近的条目再让她定（合成一条 / 两回事 / 不记），不为它多跑一轮。
// 这里只有纯函数；调度、读聊天、存规矩在 server.ts。
import { similarity as similar } from './friction';
import { appendRule, hasRule, overlap } from './ruledoc';
import { addTo, alike, findRules, mergeRules, nearRules, nearView, refText, rulesWithIds } from './rulemerge';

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
  /** 连续失败退避上限：避免模型不可用时高频空转 */
  maxRetryMs: num('AWEN_HABITS_MAX_RETRY_MS', 8 * 3600_000),
  /** 一次最多改几条 */
  maxEdits: 5,
  /** 等着和相近条目合并的最多留几条 */
  maxHeld: 20,
  /** 一次最多让她定几条（和 maxEdits 错开，答得完） */
  heldPerRun: 3,
  lineMax: 120,
  timeoutMs: 90_000,
};

/** 连续失败指数退避（1h -> 2h -> 4h -> 8h 封顶），避免死磕失效模型空耗重试 */
export function habitsRetryMs(fails: number): number {
  if (fails <= 1) return HABITS.retryMs;
  const max = Math.max(HABITS.retryMs, HABITS.maxRetryMs);
  return Math.min(max, HABITS.retryMs * 2 ** Math.min(fails - 1, 6));
}

export interface Said { at: number; where: string; before?: string; text: string; /** Awen 聊天里那条消息的编号 */ seq?: number }
export interface HabitEdit { section: string; line: string; /** 合并掉已有的哪几条：“[id] 原文”、id 或原文 */ replaces?: string[]; /** 看过相近的了，是两回事 */ separate?: boolean; why?: string }
/** 规矩里有相近的、先没写的一条 */
export interface HeldRule { section: string; line: string; at: number; /** 你明说了“记住”的：没再写要告诉你 */ asked?: true }
export interface HabitsAnswer { edits: HabitEdit[] }

export function habitsInput(o: { rules: string; said: Said[]; projects: string[]; removed?: { at: number; text: string }[]; tzDate: (ts: number) => string; /** 最近的决策（decisions.ts forHabits） */ decisions?: unknown[]; held?: HeldRule[] }) {
  return JSON.stringify({
    rules: rulesWithIds(o.rules),
    projects: o.projects,
    ...(o.removed?.length ? { removed: o.removed.slice(-30).map(r => ({ at: o.tzDate(r.at), text: r.text })) } : {}),
    said: o.said.slice(-HABITS.maxSaid).map((s, i) => ({ id: i + 1, when: o.tzDate(s.at), where: s.where, ...(s.before ? { before: s.before } : {}), user: s.text })),
    ...(o.decisions?.length ? { decisions: o.decisions } : {}),
    ...(o.held?.length ? { held: o.held.map(h => ({ section: h.section, line: h.line, near: nearView(nearRules(o.rules, h.line, sectionOf(h.section))) })) } : {}),
  });
}

/** 她写的节名 → 规矩里的叫法 */
const general = (s: string) => /^(通用|general)$/i.test(s);
const sectionOf = (s: string) => general(s) ? '通用' : s === '关于你' ? s : '项目 ' + s;

const clean = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, max) : '';

/** 读她的回答；格式不对返回 undefined（下次再试） */
export function parseHabits(raw: string): HabitsAnswer | undefined {
  let a: { edits?: unknown };
  try {
    const s = String(raw ?? '').trim();
    a = JSON.parse(s.startsWith('{') ? s : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch { return; }
  if (!Array.isArray(a?.edits)) return;
  const edits: HabitEdit[] = [];
  for (const e of a.edits as Record<string, unknown>[]) {
    const line = clean(e?.line, HABITS.lineMax);
    if (!line) continue;
    const section = clean(e?.section, 40).replace(/^项目\s*[:：]?\s*/, '') || '通用';
    const replaces = (Array.isArray(e?.replaces) ? e.replaces : [e?.replaces]).map(x => clean(x, 300).replace(/（\d{2}-\d{2}）$/, '')).filter(Boolean).slice(0, 10);
    const why = clean(e?.why, 200);
    edits.push({ section, line, ...(replaces.length ? { replaces } : {}), ...(e?.separate === true ? { separate: true } : {}), ...(why ? { why } : {}) });
    if (edits.length >= HABITS.maxEdits) break;
  }
  return { edits };
}

/**
 * 写之前对照已有的规矩，分成两份：write 直接写；held 规矩里有相近的、她没说怎么办，下次再定。
 * before 是上次留下的：她已经看过相近的条目，还是没说合并也没说是两回事的，就不记了。
 */
export function sortHabits(doc: string, edits: HabitEdit[], before: HeldRule[], now: number): { write: HabitEdit[]; held: HeldRule[] } {
  const out = { write: [] as HabitEdit[], held: [] as HeldRule[] };
  for (const e of edits) {
    const { items } = findRules(doc, e.replaces ?? [], sectionOf(e.section));
    if (!items.length && !e.separate && !hasRule(doc, e.line) && nearRules(doc, e.line, sectionOf(e.section)).length) {
      if (!before.some(h => similar(h.line, e.line) >= 0.6)) out.held.push({ section: e.section, line: e.line, at: now });
      continue;
    }
    out.write.push({ ...e, replaces: items.length ? items.map(x => `[${x.id}] ${x.text}`) : undefined });
  }
  return out;
}

/** 你删掉 / 改掉的条目不自动加回来，除非删了之后你又说起过。她看的可能是删之前的话、删之前的规矩，所以不能只靠她自己避开 */
export function guardRemoved(edits: HabitEdit[], removed: { at: number; text: string }[], said: Said[]): HabitEdit[] {
  return edits.filter(e => {
    const near = removed.filter(r => similar(e.line, r.text) >= 0.8 || overlap(e.line, r.text) >= 0.85);
    const at = Math.max(...near.map(r => r.at));
    return !near.length || said.some(s => s.at > at && overlap(e.line, s.text) >= 0.4);
  });
}

/** 改进规矩：几条合成一条，或在对应一节末尾加一条（一样的不加）。返回新全文和真改了的条目 */
export function applyHabits(doc: string, edits: HabitEdit[], date: string, o: { confirmed?: boolean } = {}): { doc: string; applied: string[] } {
  let text = String(doc ?? '');
  const applied: string[] = [];
  for (const e of edits) {
    // 你点过【记下】的旧卡片：不带日期
    const row = o.confirmed ? e.line : `${e.line}（${date}）`;
    const refs = ([] as string[]).concat(e.replaces ?? []); // 旧版存下的是一个字符串
    const items = findRules(text, refs, sectionOf(e.section)).items;
    if (items.length) {
      // 要放进的那个项目还没有一节：留在原来那条的位置
      const to = general(e.section) || e.section === '关于你' || hasSection(text, e.section) ? { section: sectionOf(e.section) } : undefined;
      text = mergeRules(text, items, row, to).doc;
      applied.push(e.line);
      continue;
    }
    if (hasRule(text, e.line)) continue;
    const before = text;
    if (e.section === '关于你') text = addTo(text, row, '关于你');
    else if (general(e.section) || hasSection(text, e.section)) text = appendRule(text, row, general(e.section) ? undefined : e.section);
    // 没有这个项目的一节：放进通用（写明是哪个项目的）
    else if (!hasRule(text, `${e.section}：${e.line}`)) text = appendRule(text, `${e.section}：${row}`);
    if (text !== before) applied.push(e.line);
  }
  return { doc: text, applied };
}

const hasSection = (doc: string, section: string) =>
  new RegExp('^#\\s*项目[:：]\\s*' + section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'im').test(doc);

/**
 * 看出来的分两份（together.ts）：直接记的、攒着等一起过的。要动已有规矩的（replaces）攒着；你明说了“记住”、只是这次才合进去的，照你说的办。
 * 用户规矩里改过怎么记的（togetherrules.ts learnMode），照改过的来
 */
export function splitHabits(edits: HabitEdit[], mode: { holdNew: boolean; holdEdit: boolean }, asked: HeldRule[]): { now: HabitEdit[]; hold: HabitEdit[] } {
  const out = { now: [] as HabitEdit[], hold: [] as HabitEdit[] };
  for (const e of edits) {
    const told = asked.some(h => h.asked && alike(e.line, h.line) >= 0.26);
    (!told && (e.replaces?.length ? mode.holdEdit : mode.holdNew) ? out.hold : out.now).push(e);
  }
  return out;
}

/** 你明说了“记住”、这次她没写进规矩的（觉得已有的够了）：要告诉你一声 */
export const unwritten = (held: HeldRule[], written: HabitEdit[]) => held.filter(h => h.asked && !written.some(e => alike(e.line, h.line) >= 0.26));
