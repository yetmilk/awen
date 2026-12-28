// 秘书替你开的事项有结果了：结果摘要自动发回秘书聊天（标明哪个事项、附事项卡片），并推送一次。
// 以前事项做完自动关闭后只在事项聊天里写结果、推一句 60 字的结论，秘书聊天里什么都没有：
// 你在秘书那边问的问题（秘书开事项去查），答案留在事项里，回到秘书聊天看不到，得自己再问一遍。
// 现在：你在秘书聊天里交代 / 问的事（秘书 create_task 开的事项、复盘提案“开事项去改”）、Awen 看管的事项做完了（含办不成），
// relay 在秘书聊天里发一条“「X」有结果了”：一句结论 + 完整结果，附事项卡片。
// 不发的：你自己在网页上开的事项（你在事项里看）、你 / 秘书亲手关的。
// 推送：做完时只推这一条（点了进秘书聊天），不再另推“做完了”。
import type { SessionEventBody, TaskInfo } from '../../shared/protocol';
import { SUP_TITLE_MAX } from '../../shared/protocol';
import { nextOptions, nextStepsBlock } from './nextsteps';
import type { TaskCloser } from './tasks';

export const RESULT = {
  /** 结果里完整答案（outcome.answer）最多多少字（完整结果，不截半） */
  answerMax: 4000,
  /** 模板里接在结论后面的那一段汇报最多多少字 */
  excerptMax: 170,
};

type SupMsgBody = Extract<SessionEventBody, { kind: 'sup_msg' }>;

/**
 * 这个事项的结果要不要发回秘书聊天：你在秘书聊天里交代 / 问的（fromChat）、Awen 看管的（不管是不是在她这里开的）。
 * 没有 fromChat 的旧事项：秘书开的
 */
export function reportsToSecretary(t: Pick<TaskInfo, 'createdBy' | 'fromChat' | 'handoff'>): boolean {
  return !!t.fromChat || !!t.handoff || t.createdBy === 'supervisor';
}

/** 谁关的才发：执行会话做完了。你自己关、秘书关的不发（你已经知道了） */
export function closeReports(by: TaskCloser | undefined): boolean {
  return by === 'done';
}

/** mark_done 的 answer：去掉首尾空白，超长的按上限截（截了说明一句去事项里看全文） */
export function cleanAnswer(a: unknown): string | undefined {
  const s = String(a ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) return undefined;
  return s.length > RESULT.answerMax ? `${s.slice(0, RESULT.answerMax)}…\n（太长了，后面的在事项聊天里）` : s;
}

/** 结果消息里系统要原样保留的部分（Awen 用自己的话说结论，这些接在后面）：留着没合并的改动、建议下一步 */
export function resultKeep(o: { leftover?: string; nextSteps?: string[]; decided?: string }): string[] {
  return [o.decided ?? '', o.leftover ? `⚠ 留着没合并的改动：${o.leftover}` : '', o.nextSteps?.length ? nextStepsBlock(o.nextSteps) : ''].filter(Boolean);
}

/** 秘书聊天里的那一条：开头一句“「X」有结果了 / 办不成”，正文是一句结论 + 完整结果，附事项卡片 */
export function resultMessage(
  t: Pick<TaskInfo, 'id' | 'title'>,
  o: { result: string; answer?: string; failed?: boolean; by?: TaskCloser; leftover?: string; nextSteps?: string[]; closed?: boolean; /** 他在事项页拍过的板（pagereview.ts） */ decided?: string },
): SupMsgBody {
  const name = shortName(t.title, SUP_TITLE_MAX - 6);
  const title = o.failed ? `「${name}」办不成` : o.closed ? `「${name}」做完了` : `「${name}」有结果了`;
  // Awen 聊天里只说一两句（结果 + 依据），执行 AI 的完整汇报留在事项里；完整内容放 full，只给 Awen 自己看（追问时照它答）
  const result = briefOf(o.result);
  const answer = o.answer?.trim();
  // 两句结论后面接执行 AI 汇报的开头一段（Awen 没接上、照模板发时也看得明白做了什么；她接上了会换成她自己的话）
  const lead = answer && answer !== o.result.trim() ? excerptOf(answer, RESULT.excerptMax) : '';
  const parts = [result, lead];
  const full = [o.result.trim(), answer && answer !== o.result.trim() ? answer : ''].filter(Boolean).join('\n\n');
  if (o.decided) parts.push(o.decided);
  if (o.leftover) parts.push(`⚠ 留着没合并的改动：${o.leftover}`);
  // 建议下一步：单独列出来，卡片下自动加【开事项去做：X】【不用】（系统加，不靠秘书记得问）
  const steps = o.nextSteps ?? [];
  if (steps.length) parts.push(nextStepsBlock(steps));
  const detail = parts.filter(Boolean).join('\n\n');
  const options = nextOptions({ task: t.id }, steps);
  return { kind: 'sup_msg', text: `${title}\n\n${detail}`, title, detail, full, taskCards: [t.id], result: t.id, alert: true, ...(options.length ? { options, needsYou: true } : {}) };
}

/** 推送：标题“「X」有结果了”，正文一句结论（点了进秘书聊天看完整结果） */
export function resultPush(t: Pick<TaskInfo, 'title'>, o: { result: string; failed?: boolean }): { title: string; body: string } {
  const name = shortName(t.title, 24);
  return { title: o.failed ? `「${name}」办不成` : `「${name}」有结果了`, body: o.result.trim() };
}

/** 秘书输入里的这一条：标明是系统发的某事项的结果（不是秘书自己说的），完整带上 */
export function resultLine(e: { title?: string; detail?: string; text: string; full?: string }): string {
  // 聊天里那几句（含没合并的改动、建议下一步）+ 完整汇报，都给 Awen
  return `系统发的事项结果：${e.title ?? ''}\n${e.full ? `${e.detail ?? ''}\n\n完整汇报：\n${e.full}` : e.detail ?? e.text}`;
}

/** 聊天里那一两句：取结论的前两句，最多 160 字（去掉 Markdown 标题、列表符号） */
export function briefOf(text: string): string {
  const s = String(text ?? '').replace(/^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const parts = s.match(/[^。！？!?]+[。！？!?]?/g) ?? [];
  let out = '';
  for (const p of parts.slice(0, 2)) out += p;
  out = out.trim() || s;
  return out.length > 160 ? out.slice(0, 159) + '…' : out;
}

/** 汇报开头一段：去掉 Markdown 符号，保留分行，在 max 字以内的最后一个换行处截断 */
export function excerptOf(text: string, max: number): string {
  const s = String(text ?? '').replace(/\r\n/g, '\n').replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/`/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const nl = cut.lastIndexOf('\n');
  return (nl > max / 2 ? cut.slice(0, nl) : cut).trimEnd() + '\n…（完整的在事项里）';
}

function shortName(title: string, max: number): string {
  const s = title.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
}

/** 执行 AI 这一轮交的结果（正文 + 建议下一步），给 Awen 判断做完后收尾时原样沿用（不拿叫醒她的提示当结果） */
export function keptAnswer(o: Pick<NonNullable<TaskInfo['outcome']>, 'answer' | 'nextSteps'> | undefined): string | undefined {
  if (!o) return undefined;
  const steps = o.nextSteps?.length ? `建议下一步：\n${o.nextSteps.map(s => `- ${s}`).join('\n')}` : '';
  return [o.answer?.trim() ?? '', steps].filter(Boolean).join('\n\n') || undefined;
}
