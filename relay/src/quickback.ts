// 快速查询的结果交给 Awen（用户 12-20：只读查询是给 AI 用的，不是给用户看的）：
// 查询结束（查到 / 出错 / 自动转成事项 / 转事项失败）→ 结果完整记在查询会话的 quick 上、Awen 会话里存一条看不见的 quick_back，
// 叫醒 Awen 跑一轮聊天轮，输入里带上完整结果，她消化后自己用 post_message 跟用户说（聊天里只剩“查过了”状态行）。
// 她写了话但没 post_message：算看过了，那段话只记在后台、不进聊天（roundtext.ts，12-23）。
// 兜底：她那一轮什么都没写也没动作、连着出错 QBACK.tries 轮、或者 QBACK.staleMs 内一直没轮到她（电脑不在线等）→ 照原来的模板发给用户（带按钮），不石沉大海。
// 同一轮可以带好几条结果（按交出时间排），只有结束了才标 told：不丢、不重复。server.ts 只做接线。

import type { QuickInfo, SessionEventBody, SessionMeta } from '../../shared/protocol';
import { QUICK, autoTaskMessage, endMessage } from './quickquery';
import { sourceLine } from './inboxlink';
import { silentStarter, starterFact } from './starter';
import { nextStepsBlock } from './nextsteps';
import { backView, taskFallbackBody, taskStateLine } from './quicktask';

export const QBACK = {
  /** 交给 Awen 的结果最多多少字（不按聊天短消息截） */
  answerMax: QUICK.keepMax,
  /** 一轮输入里所有结果加起来最多多少字（太多的后面几条先截短） */
  totalMax: 30_000,
  /** 她那一轮出错，最多再交几轮，之后照模板发 */
  tries: 2,
  /** 交出后这么久还没轮到她（电脑不在线、一直排不上），照模板发 */
  staleMs: Number(process.env.QUICK_BACK_STALE_MS) || 6 * 60_000,
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 电脑端（Awen 所在的那台）认不认“结果交给 Awen”：认的才这样走，旧版照原来发 */
export const BACK_FEATURE = 'quick_back';

/** Awen 会话里那条看不见的记录（网页据此把“正在查”状态行改成“查过了”） */
export function backEvent(id: string, raw: QuickInfo): Extract<SessionEventBody, { kind: 'quick_back' }> {
  const info = backView(raw); // 转成的事项查完一轮：交的是事项的结论（quicktask.ts）
  return {
    kind: 'quick_back',
    id,
    state: info.state,
    q: clip(info.q, QUICK.qMax),
    ...(info.answer ? { answer: clip(info.answer, 600) } : {}),
    ...(info.reason ? { reason: clip(info.reason, 300) } : {}),
    ...(info.nextSteps?.length ? { nextSteps: info.nextSteps } : {}),
    ...(info.taskId ? { taskId: info.taskId } : {}),
    ...(info.back?.note ? { note: info.back.note } : {}),
    ...(info.taskResult?.via === 'back' ? { taskResult: true } : {}),
  };
}

/** 交出去、还没回过用户的（按交出时间） */
export function pendingBacks(list: Iterable<SessionMeta>): SessionMeta[] {
  return [...list].filter((s) => s.quick?.back && !s.quick.back.told).sort((a, b) => a.quick!.back!.at - b.quick!.back!.at);
}

/** 查询现在的说法（给 Awen 看） */
function stateLine(info: QuickInfo): string {
  if (info.taskResult?.via === 'back') return taskStateLine(info);
  switch (info.state) {
    case 'done': return '查到了';
    case 'failed': return `没查成：${info.reason ?? '出错'}`;
    case 'tasked': return `只读查不完（${info.back?.was === 'timeout' ? '超时' : info.reason || '要改东西'}），系统已自动转成事项 [task:${info.taskId}] 接着查（带上了已查到的）`;
    case 'needs_task': return `只读办不了：${info.reason ?? '要改东西'}`;
    case 'timeout': return `查了 ${Math.round(QUICK.timeoutMs / 60_000) || 1} 分钟没查完，停了`;
    default: return info.state;
  }
}

/** 用户轮输入里的一节：这一轮交给她的查询结果（完整的） */
export function backSection(list: SessionMeta[], D: (x: unknown) => string, at: (ts: number) => string): string {
  if (!list.length) return '';
  let room = QBACK.totalMax;
  const rows = list.map((s) => {
    const info = backView(s.quick!);
    const answer = info.answer ? clip(info.answer, Math.max(800, Math.min(QBACK.answerMax, room))) : '';
    room -= answer.length;
    return [
      `### 查询 ${s.id}（${at(info.at)} 开始，${at(info.endedAt ?? info.back!.at)} 结束）`,
      `问：${D(info.q)}`,
      ...(info.starter ? [`谁起的：${D(starterFact(info.starter))}`] : []),
      ...sourceLine(info.inbox),
      `状态：${D(stateLine(info))}`,
      ...(info.back?.note ? [`系统补充：${D(info.back.note)}`] : []),
      ...(answer ? [`结果：\n${D(answer)}`] : ['结果：（没有）']),
      ...(info.nextSteps?.length ? [`查询里写的建议下一步：\n${D(nextStepsBlock(info.nextSteps))}`] : []),
    ].join('\n');
  });
  const allSilent = list.every((s) => silentStarter(s.quick?.starter));
  return (
    `## 快速查询的结果（${list.length} 条，是你之前用 quick_query 开的；只交给你，用户在聊天里只看到“查过了”）\n` +
    (allSilent
      ? `系统核对：要跟用户说话用 post_message；没有用户新消息的轮次里没调用它，你最后写的话只记在后台，不进聊天。这是后台 / 自主发起的只读查询，不需要告诉用户时不用调用 post_message，不调用也不会往聊天发消息。\n\n`
      : `系统核对：要跟用户说话用 post_message；没有用户新消息的轮次里没调用它，你最后写的话只记在后台，不进聊天。这一轮什么都没写、也没有开事项 / 转话 / 再查等动作时，系统把这几条照原样发给用户。\n\n`) +
    rows.join('\n\n')
  );
}

/** 聊天记录里的一行（之后的轮次看得到交给过她什么） */
export function historyLine(e: Extract<SessionEventBody, { kind: 'quick_back' }>, at: string, D: (x: unknown) => string): string {
  const what = e.taskResult ? `转成的事项 [task:${e.taskId}] 查完一轮` : e.state === 'tasked' ? `已自动转成事项 [task:${e.taskId}]` : e.state === 'done' ? '查到了' : e.state === 'failed' ? `没查成：${e.reason ?? ''}` : e.state;
  return `[${at} 系统交给你的快速查询结果，用户没看到原文] 问：${D(clip(e.q, 200))}；${D(what)}${e.answer ? `：${D(clip(e.answer, 300))}` : ''}`;
}

/** 兜底：照模板发给用户的那条（她没接上时；答案按聊天短消息截） */
export function fallbackBody(id: string, info: QuickInfo, task?: { id: string; title: string }): Record<string, unknown> {
  if (info.taskResult?.via === 'back') return taskFallbackBody(id, info, task);
  const short: QuickInfo = { ...info, ...(info.answer ? { answer: clip(info.answer, QUICK.answerMax) } : {}) };
  if (info.state === 'tasked' && task) return autoTaskMessage(id, { ...short, state: info.back?.was === 'timeout' ? 'timeout' : 'needs_task' }, task);
  return endMessage(id, short);
}

/** 她这一轮结束后，交给她的那几条怎么办：told 回过了 / retry 再交一轮 / fallback 照模板发；silent（后台/自主查询）正常结束允许静默消化 */
export function backVerdict(r: { ok: boolean; replied: boolean; acted: boolean; silent?: boolean }, tries: number): 'told' | 'retry' | 'fallback' {
  if (r.ok) return r.replied || r.acted || r.silent ? 'told' : 'fallback';
  return tries + 1 >= QBACK.tries ? 'fallback' : 'retry';
}
