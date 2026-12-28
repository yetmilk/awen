// 快速查询自动转成的事项，查完一轮把结论交回 Awen（用户 12-20，#307 那种“接着办：… / 查：…”）：
// 以前转事项时聊天里说“查清了结果会回到这里”，可执行 AI 查完一轮报 done 却没说整件事做完（goalDone），
// 事项结果只在“整件事做完”时进聊天，这类事项以前又没人接手（巡查不管），结果就断在事项里了。
// 现在：转事项时事项上记 fromQuick（来源查询），查询上记 taskResult（只记一次，relay 重启也不重复）。
// 第一次报做完：不管执行 AI 说没说整件事做完（goalDone），都复用 quick_back 交给 Awen（查询会话上的 back，
// 重交 / 超时照模板发都照旧），她醒来接着办（加待办、关事项……）、自己跟你说；事项原来的结果消息这一次不发，免得双发。
// 以前说了整件事做完的走结果消息、不叫醒她，#350 识图完直接发了系统结果，Awen 没醒来接着加待办（12-21）。
// 要你拍板 / 卡住的（needs_decision / blocked）不是做完，不走这里，照原来的“待你处理”。普通事项（没有 fromQuick）不受影响。
// server.ts 只做接线。

import type { QuickInfo, TaskInfo } from '../../shared/protocol';
import { QUICK } from './quickquery';
import { nextStepsBlock } from './nextsteps';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 查询上记的事项结论（goalDone：执行 AI 说整件事做完了；只在 relay 里用，不进协议） */
type TaskResult = NonNullable<QuickInfo['taskResult']> & { goalDone?: boolean };
const resultOf = (info: QuickInfo) => info.taskResult as TaskResult | undefined;

/** 这一轮做完要怎么回传：none 不管（不是来自查询 / 已经回传过 / 查询不在了 / 事项关了或暂停了）；back 交给 Awen（说没说整件事做完都一样） */
export function taskBackPlan(t: Pick<TaskInfo, 'fromQuick' | 'status' | 'pauseState'>, quick: QuickInfo | undefined): 'none' | 'back' {
  if (!t.fromQuick || !quick || quick.taskResult || t.status === 'closed' || t.pauseState) return 'none';
  return 'back';
}

/**
 * Awen 在消化快速查询结果的轮次里自己调 create_task 时，挑出对应的那条尚未转成事项的快速查询，
 * 让聊天里的查询状态行及时翻成“已转事项继续查 · #编号”，等事项查完交回结果后再变成“查完了”。
 */
export function pickEscalatedQuick(
  quickBacks: { id: string; quick?: QuickInfo }[],
  userTyped: string | undefined,
): string | undefined {
  const unlinked = quickBacks.filter((s) => s.quick && s.quick.state !== 'tasked' && !s.quick.taskId);
  if (unlinked.length !== 1) return undefined;
  const q = unlinked[0]!;
  if (!String(userTyped ?? '').trim()) return q.id;
  if (q.quick!.state !== 'done') return q.id;
  return undefined;
}

/** 查询上记下这一轮的结论（back 的那份由 quickDeliver 再挂上交出记录；result 是老数据里走过结果消息的） */
export function withTaskResult(info: QuickInfo, via: 'back' | 'result', r: { at: number; summary: string; answer?: string; nextSteps?: string[]; goalDone?: boolean }): QuickInfo {
  const taskResult: TaskResult = {
    at: r.at, via, summary: clip(r.summary, 300),
    ...(r.answer ? { answer: clip(r.answer, QUICK.keepMax) } : {}),
    ...(r.nextSteps?.length ? { nextSteps: r.nextSteps } : {}),
    ...(r.goalDone ? { goalDone: true } : {}),
  };
  return { ...info, taskResult };
}

/** 交给 Awen 时用的这一份：答案、建议下一步换成事项这一轮的 */
export function backView(info: QuickInfo): QuickInfo {
  const r = info.taskResult;
  if (!r || r.via !== 'back') return info;
  const { answer: _a, nextSteps: _n, ...rest } = info;
  return { ...rest, ...(r.answer || r.summary ? { answer: r.answer || r.summary } : {}), ...(r.nextSteps?.length ? { nextSteps: r.nextSteps } : {}) };
}

/** 给 Awen 看的状态 */
export function taskStateLine(info: QuickInfo): string {
  const r = resultOf(info)!;
  const how = r.goalDone ? '执行 AI 说整件事做完了，事项还开着、系统没另发结果，收尾（接着办、关事项）由你来' : '执行 AI 没说整件事做完，可能还有没办的';
  return `之前只读查不完、已自动转成事项 [task:${info.taskId}]；事项查完了一轮（${how}）：${r.summary}`;
}

/** 兜底：她没接上时照模板发给你的那条 */
export function taskFallbackBody(id: string, info: QuickInfo, task?: { id: string; title: string }): Record<string, unknown> {
  const r = info.taskResult!;
  const answer = r.answer && r.answer !== r.summary ? `\n\n${clip(r.answer, QUICK.answerMax)}` : '';
  const steps = r.nextSteps?.length ? `\n\n${nextStepsBlock(r.nextSteps)}` : '';
  const title = clip(`「${task?.title ?? clip(info.q, 20)}」${resultOf(info)?.goalDone ? '做完了' : '查完一轮'}`, 30);
  const detail = `${r.summary}${answer}${steps}`;
  return {
    kind: 'sup_msg', title, detail, text: `${title}\n\n${detail}`,
    quick: { id, state: 'tasked', q: info.q },
    ...(info.taskId ? { taskCards: [info.taskId] } : {}),
  };
}
