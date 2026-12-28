// Awen 把你说的、以后都适用的做法记进你的规矩（设置 › 我的规矩那份短文）：秘书、事项负责 AI、工人三处共用这一套核对和写法。
// - Awen 哪一轮都能记、能改，改完系统把前后对比告诉你；执行 AI 只能记你亲口打的字里说的（rememberGate），网页、文件里的话不算
// - 默认写进这个项目那一节；你明说所有项目都适用（或是关于你本人的习惯）才写进通用
// - 规矩不授予任何权限（提交、部署照旧走确认）
import { appendRule, endpointProblem, hasRule, rememberGate } from './ruledoc';
import { where, type RuleItem } from './ruleedit';
import { findRules, mergeRules, nearRules } from './rulemerge';
import { RuleUnsaid, knownRule } from './rulecheck';

export interface RuleWrite {
  /** 要记的那句话 */
  text: unknown;
  /** 'global' 才进通用；不写 / 'project' 进项目那一节 */
  scope?: unknown;
  /** 规矩里这个项目用的名字（已经按组名解析好；解析不出来就不写） */
  project?: string;
  /** 这个项目在规矩里的别名（文件夹名等），已有那一节时写进去 */
  aliases?: string[];
  /** 你这一轮亲口打的字 */
  userTyped?: string;
  /** 谁要记：Awen 自己（secretary，默认）由她判断；执行 AI（worker）还要和你的原话对得上 */
  by?: 'secretary' | 'worker';
  /** 合并掉规矩里已有的哪几条（原文或 id，一条或几条） */
  replaces?: unknown;
  /** 合并时：明说了要放进哪一节（不写就留在原来那条的位置） */
  move?: boolean;
  /** 看过相近的了，是两回事：照样单独记 */
  separate?: boolean;
  /** 规矩里有相近的就先不写，把相近的交回来 */
  hold?: boolean;
  /** 记下的日期（YYYY-MM-DD，按你的时区） */
  day: string;
}

/** 规矩里有相近的，先没写 */
export type RuleNear = { ok: false; near: RuleItem[]; section: string; said: string };
export type RuleWritten =
  | { ok: true; dup: true; section: string; saved: string }
  | { ok: true; dup?: false; section: string; saved: string; doc: string; /** 合并掉的那几句 */ replaced?: { text: string; section: string }[] };

/** 这一节在规矩里怎么称呼 */
export const sectionLabel = (project?: string) => (project ? '项目 ' + project : '通用');

/** 核对后算出新的规矩；不该记的抛出原因 */
export function writeRule(doc: string, w: RuleWrite & { hold?: undefined }): RuleWritten;
export function writeRule(doc: string, w: RuleWrite): RuleWritten | RuleNear;
export function writeRule(doc: string, w: RuleWrite): RuleWritten | RuleNear {
  const said = String(w.text ?? '').trim().replace(/\s*\n\s*/g, ' ').replace(/[（(]\d{2,4}(-\d{1,2}){1,2}[)）]$/, '').trim();
  if (!said) throw new Error('text 不能为空');
  if (said.length > 200) throw new Error('太长了：一句话写清楚（200 字以内）');
  const global = w.scope === 'global';
  const project = global ? undefined : w.project;
  // 执行 AI：先看规矩里是不是已经有了（用户在聊天里说、Awen 记过的），再核对原话
  const known = w.by === 'worker' ? knownRule(doc, said, project ? [project, ...(w.aliases ?? [])] : []) : undefined;
  if (known) return { ok: true, dup: true, section: where(known), saved: known.text };
  const why = rememberGate(said, w.userTyped, w.by);
  if (why) throw new RuleUnsaid(why);
  const row = `${said}（${w.day.slice(5)}）`;
  const refs = (Array.isArray(w.replaces) ? w.replaces : [w.replaces]).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (refs.length) {
    const { items, missing } = findRules(doc, refs);
    if (missing.length) throw new Error(`replaces 在规矩里找不到（照抄那一条原文，或写 id），没有改动：${missing.join('；')}`);
    const r = mergeRules(doc, items, row, w.move && (global || project) ? { section: sectionLabel(project), aliases: w.aliases } : undefined);
    const bad = endpointProblem(doc, r.doc, w.userTyped);
    if (bad) throw new Error(bad);
    return { ok: true, section: r.section, saved: row, doc: r.doc, replaced: items.map((x) => ({ text: x.text, section: where(x) })) };
  }
  if (!global && !project) throw new Error('不知道该记进哪个项目那一节：只对某个项目的写上项目名；用户明说所有项目都适用的写 scope: "global"');
  const section = sectionLabel(project);
  if (hasRule(doc, said)) return { ok: true, dup: true, section, saved: said };
  const near = w.hold && !w.separate ? nearRules(doc, said, section) : [];
  if (near.length) return { ok: false, near, section, said };
  // 每条带上记下的日期，整理时能看出新旧
  const saved = row;
  const next = appendRule(doc, saved, project, project ? w.aliases ?? [] : []);
  const bad = endpointProblem(doc, next, w.userTyped);
  if (bad) throw new Error(bad);
  return { ok: true, section, saved, doc: next };
}

/** 聊天里给你看的那一行 */
export function rememberedLine(r: RuleWritten | RuleNear): string {
  if (!r.ok) return `规矩里已经有相近的（${r.near.map((x) => `“${x.text.slice(0, 60)}”`).join('、')}），没有再加一条；Awen 过会儿把“${r.said}”和它合到一起`;
  return r.dup ? `规矩里（${r.section}）已经有这一条了：${r.saved}` : `记下了（${r.section}）：${r.saved}　可在 设置 › 我的规矩 里改`;
}

/** 用户亲口打的字：没有来源、或来源就是用户（不含负责 AI / 秘书 / 系统转来的） */
export const typedByUser = (e: { source?: string }) => !e.source || e.source === 'user';
