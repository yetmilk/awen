// 秘书替你开的事项有结果了：结果摘要自动发回秘书聊天（标明哪个事项、附事项卡片），并推送一次。
// 以前事项做完自动关闭后只在事项聊天里写结果、推一句 60 字的结论，秘书聊天里什么都没有：
// 你在秘书那边问的问题（秘书开事项去查），答案留在事项里，回到秘书聊天看不到，得自己再问一遍。
// 现在：你在秘书聊天里交代 / 问的事（秘书 create_task 开的事项、复盘提案“开事项去改”）关闭时——负责 AI 标做完（含办不成）、观察期到期、
// 负责 AI 按你的话关掉——relay 在秘书聊天里发一条“「X」有结果了”：一句结论 + 完整结果（负责 AI mark_done 的 answer；
// 旧版负责 AI 没有 answer 时取它最后在事项里对你说的话），附事项卡片。
// 不发的：你自己在网页上开的事项（你在事项里看）、替别的事项办事的帮忙事项（结果回给求助的事项）、你 / 秘书亲手关的。
// 推送：负责 AI 标做完时只推这一条（点了进秘书聊天），不再另推“做完了”；观察期到期本来就推“已确认完成”，这里只发消息不再推。
import type { SessionEvent, SessionEventBody, TaskInfo } from '../../shared/protocol';
import { SUP_TITLE_MAX } from '../../shared/protocol';
import { nextOptions, nextStepsBlock } from './nextsteps';
import type { TaskCloser } from './tasks';

export const RESULT = {
  /** mark_done 的 answer 最多多少字（完整结果，不截半） */
  answerMax: 4000,
  /** 没写 answer 时，从事项聊天里取负责 AI 最后说的话：最多往前看几条 */
  lookback: 200,
};

type SupMsgBody = Extract<SessionEventBody, { kind: 'sup_msg' }>;

/**
 * 这个事项的结果要不要发回秘书聊天：你在秘书聊天里交代 / 问的（fromChat，后来又被 assign_help 指派去帮别的事项也算，
 * 结果两边都回：求助的事项照常收 finish_help），不是替别的事项开的帮忙事项。
 * 没有 fromChat 的旧事项：秘书开的、而且不在帮别的事项
 */
export function reportsToSecretary(t: Pick<TaskInfo, 'createdBy' | 'helpFor' | 'helpDepth' | 'fromChat'>): boolean {
  if (t.fromChat) return true;
  return t.createdBy === 'supervisor' && !t.helpFor?.length && !t.helpDepth;
}

/** 谁关的才发：负责 AI 标做完 / 观察期到期 / 负责 AI 按你的话关掉。你自己关、秘书关的不发（你已经知道了） */
export function closeReports(by: TaskCloser | undefined): boolean {
  return by === 'done' || by === 'watch' || by === 'lead';
}

/** mark_done 的 answer：去掉首尾空白，超长的按上限截（截了说明一句去事项里看全文） */
export function cleanAnswer(a: unknown): string | undefined {
  const s = String(a ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) return undefined;
  return s.length > RESULT.answerMax ? `${s.slice(0, RESULT.answerMax)}…\n（太长了，后面的在事项聊天里）` : s;
}

/**
 * 没写 answer 时的完整结果：负责 AI 在这次（since 之后）最后对你说的话（不是系统消息、不是转来的话）。
 * 和一句结论差不多的（只是复述）不要
 */
export function lastLeadWords(events: SessionEvent[], since: number, result: string): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.ts < since) break;
    if (e.kind !== 'lead_msg' || e.system || e.relayed || e.migrated || e.answered) continue;
    const text = e.text.trim();
    if (!text) continue;
    if (text.replace(/\s+/g, '').length <= result.replace(/\s+/g, '').length + 20) return undefined;
    return cleanAnswer(text);
  }
  return undefined;
}

/** 秘书聊天里的那一条：开头一句“「X」有结果了 / 办不成”，正文是一句结论 + 完整结果，附事项卡片 */
export function resultMessage(
  t: Pick<TaskInfo, 'id' | 'title'>,
  o: { result: string; answer?: string; failed?: boolean; by?: TaskCloser; leftover?: string; nextSteps?: string[] },
): SupMsgBody {
  const name = shortName(t.title, SUP_TITLE_MAX - 6);
  const title = o.failed ? `「${name}」办不成` : o.by === 'lead' ? `「${name}」已关闭` : `「${name}」有结果了`;
  const result = o.result.trim();
  const parts = [result ? `**${o.failed ? '没办成' : '结论'}**：${result}` : ''];
  const answer = o.answer?.trim();
  if (answer && answer !== result) parts.push(answer);
  if (o.leftover) parts.push(`⚠ 留着没合并的改动：${o.leftover}`);
  // 建议下一步：单独列出来，卡片下自动加【开事项去做：X】【不用】（系统加，不靠秘书记得问）
  const steps = o.nextSteps ?? [];
  if (steps.length) parts.push(nextStepsBlock(steps));
  parts.push('（来自事项「' + t.title.replace(/\s+/g, ' ').trim() + '」，点下面的卡片进去看过程；还有问题直接在这里接着问，或者在事项里说，事项会重新打开）');
  const detail = parts.filter(Boolean).join('\n\n');
  const options = nextOptions({ task: t.id }, steps);
  return { kind: 'sup_msg', text: `${title}\n\n${detail}`, title, detail, taskCards: [t.id], result: t.id, alert: true, ...(options.length ? { options, needsYou: true } : {}) };
}

/** 推送：标题“「X」有结果了”，正文一句结论（点了进秘书聊天看完整结果） */
export function resultPush(t: Pick<TaskInfo, 'title'>, o: { result: string; failed?: boolean }): { title: string; body: string } {
  const name = shortName(t.title, 24);
  return { title: o.failed ? `「${name}」办不成` : `「${name}」有结果了`, body: o.result.trim() };
}

/** 秘书输入里的这一条：标明是系统发的某事项的结果（不是秘书自己说的），完整带上 */
export function resultLine(e: { title?: string; detail?: string; text: string }): string {
  return `系统发的事项结果：${e.title ?? ''}\n${e.detail ?? e.text}`;
}

function shortName(title: string, max: number): string {
  const s = title.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
}
