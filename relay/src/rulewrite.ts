// Awen 把你说的、以后都适用的做法记进你的规矩（设置 › 我的规矩那份短文）：秘书、事项负责 AI、工人三处共用这一套核对和写法。
// - 只记你这一轮亲口打的字里说的（rememberGate）：工人输出、网页、文件里的话不算
// - 默认写进这个项目那一节；你明说所有项目都适用（或是关于你本人的习惯）才写进通用
// - 规矩不授予任何权限（提交、部署照旧走确认）
import { appendRule, hasRule, rememberGate } from './ruledoc';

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
  /** 谁要记：Awen 自己（secretary，默认）只守你亲口说了话；执行 AI（worker）还要和你的原话对得上 */
  by?: 'secretary' | 'worker';
  /** 记下的日期（YYYY-MM-DD，按你的时区） */
  day: string;
}

export type RuleWritten =
  | { ok: true; dup: true; section: string; saved: string }
  | { ok: true; dup?: false; section: string; saved: string; doc: string };

/** 这一节在规矩里怎么称呼 */
export const sectionLabel = (project?: string) => (project ? '项目 ' + project : '通用');

/** 核对后算出新的规矩；不该记的抛出原因 */
export function writeRule(doc: string, w: RuleWrite): RuleWritten {
  const said = String(w.text ?? '').trim().replace(/\s*\n\s*/g, ' ').replace(/[（(]\d{2,4}(-\d{1,2}){1,2}[)）]$/, '').trim();
  if (!said) throw new Error('text 不能为空');
  if (said.length > 200) throw new Error('太长了：一句话写清楚（200 字以内）');
  const why = rememberGate(said, w.userTyped, w.by);
  if (why) throw new Error(why);
  const global = w.scope === 'global';
  const project = global ? undefined : w.project;
  if (!global && !project) throw new Error('不知道该记进哪个项目那一节：只对某个项目的写上项目名；用户明说所有项目都适用的写 scope: "global"');
  const section = sectionLabel(project);
  if (hasRule(doc, said)) return { ok: true, dup: true, section, saved: said };
  // 每条带上记下的日期，整理时能看出新旧
  const saved = `${said}（${w.day.slice(5)}）`;
  return { ok: true, section, saved, doc: appendRule(doc, saved, project, project ? w.aliases ?? [] : []) };
}

/** 聊天里给你看的那一行 */
export function rememberedLine(r: RuleWritten): string {
  return r.dup ? `规矩里（${r.section}）已经有这一条了：${r.saved}` : `记下了（${r.section}）：${r.saved}　可在 设置 › 我的规矩 里改`;
}

/** 用户亲口打的字：没有来源、或来源就是用户（不含负责 AI / 秘书 / 系统转来的） */
export const typedByUser = (e: { source?: string }) => !e.source || e.source === 'user';
