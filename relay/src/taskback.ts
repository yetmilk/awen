// 事项结果交回 Awen（事项级的通用回报通道，用户 12-21）：
// 以前“结果不直接往聊天里甩系统卡片、交回 Awen 聊天轮消化后接着聊 / 关事项 / 接下一步”只给快查转成的事项（fromQuick），
// 状态挂在查询会话的 quick.back 上；Awen 用 create_task 开的事项一律走 reportResult（系统发卡片），她接不住结果。
// 现在：
// - create_task 可带 back_to_awen → 事项上记 backToAwen。
// - 回报状态挂在事项上（TaskInfo.resultBack）：交出时间、重交次数、回过没有、这一份结果的内容；
//   快查转成的事项（fromQuick，第一次做完）也走这里，查询上照旧记 taskResult（只回传一次）。
// - 什么时候交（backPlan，directResult / managerClose / reportResult 三处都问它）：
//   · 快查转成的：第一次报做完（说没说整件事做完都算）；
//   · backToAwen：每一轮报做完（没说整件事做完）都交回她的聊天轮，由她接着办（12-21 起事项都由 Awen 看管，不再按有没有 handoff 分）；
//   · backToAwen、说了整件事做完：有终点的照旧先由她验收（managerCheck），到终点收尾（managerClose）/ 发结果（reportResult）那一份交回聊天轮，不发卡片；
//     没有终点的（普通对话里开的）直接交。
//   · 说了整件事做完的：照旧先过验收关（acceptGateTake）；核对过的事项直接收尾关掉再交（没有“待关闭”了，12-21），核对不了的先挂进“待你处理”。
// - 一份结果只交一次（key = 结果时间 + 哪种：一轮 / 做完 / 关闭）；还没轮到她又来了新的一份就换成新的。
// - 兜底：她那一轮没说话也没动作、连着出错 QBACK.tries 轮、交出 QBACK.staleMs 还没轮到她 → 照模板发给用户（事项结果卡片 / 快查模板），推送，不丢。
// server.ts 只做接线。

import type { QuickInfo, SessionEventBody, TaskInfo, TaskResultBack } from '../../shared/protocol';
import { nextStepsBlock } from './nextsteps';
import { QBACK } from './quickback';
import { taskBackPlan as quickPlan } from './quicktask';
import { RESULT, resultMessage } from './taskresult';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 哪一处在问：round 一轮做完（没说整件事做完）/ goal 说了整件事做完 / close Awen 收尾关了 / report 要往聊天发结果了 */
export type BackStage = 'round' | 'goal' | 'close' | 'report';

/**
 * 这一份结果交不交回 Awen。on：Awen 所在的电脑端认不认（不认的 backToAwen 照原来发卡片；快查转成的照原来模板发，见 deliver）。
 * quick：fromQuick 的来源查询（还在、没回传过才交）
 */
export function backPlan(
  t: Pick<TaskInfo, 'backToAwen' | 'fromQuick' | 'handoff' | 'status' | 'pauseState'>,
  o: { stage: BackStage; quick?: QuickInfo; on: boolean },
): boolean {
  if (t.pauseState) return false;
  if (t.backToAwen && o.on) {
    if (o.stage === 'close' || o.stage === 'report') return true;
    return t.status !== 'closed' && (o.stage === 'round' || !t.handoff);
  }
  if (o.stage === 'round' || o.stage === 'goal') return quickPlan(t, o.quick) === 'back';
  return false;
}

/** 这一份结果的记号：同一份只交一次 */
export function backKey(resultAt: number, why: TaskResultBack['why']): string {
  return `${resultAt}:${why}`;
}

/** 这一份交过了（还在等她 / 已经回过 / 兜底发过） */
export function backedAlready(t: Pick<TaskInfo, 'resultBack'>, key: string): boolean {
  return t.resultBack?.key === key;
}

/** 交出去的这一份 */
export function newBack(r: Omit<TaskResultBack, 'at' | 'tries' | 'key'> & { resultAt: number }, now = Date.now()): TaskResultBack {
  const { resultAt, ...rest } = r;
  return {
    ...rest,
    at: now, tries: 0, key: backKey(resultAt, r.why),
    summary: clip(r.summary, 300),
    ...(r.answer ? { answer: clip(r.answer, RESULT.answerMax) } : {}),
    ...(r.tell ? { tell: clip(r.tell, 1000) } : {}),
  };
}

/** 交出去、还没回过用户的（按交出时间） */
export function pendingTaskBacks<T extends Pick<TaskInfo, 'resultBack'>>(list: Iterable<T>): T[] {
  return [...list].filter((t) => t.resultBack && !t.resultBack.told).sort((a, b) => a.resultBack!.at - b.resultBack!.at);
}

/** 这一份现在的说法（给 Awen 看） */
export function backStateLine(t: Pick<TaskInfo, 'status' | 'handoff'>, b: TaskResultBack): string {
  if (b.failed) return '执行 AI 说办不成';
  if (b.why === 'closed') return 'Awen 推进到终点、核对过，事项已经关了';
  if (b.why === 'done') return t.status === 'closed' ? '执行 AI 说整件事做完了，事项已关' : '执行 AI 说整件事做完了，事项还开着、系统没另发结果，收尾（接着办、关事项）由你来';
  return '执行 AI 做完了一轮（没说整件事做完，可能还有没办的）';
}

/** 用户轮输入里的一节：这一轮交回给她的事项结果（完整的） */
export function taskBackSection(
  list: (Pick<TaskInfo, 'id' | 'no' | 'title' | 'status' | 'handoff' | 'fromQuick'> & { resultBack?: TaskResultBack; quickQ?: string })[],
  D: (x: unknown) => string,
  at: (ts: number) => string,
): string {
  if (!list.length) return '';
  let room = QBACK.totalMax;
  const rows = list.map((t) => {
    const b = t.resultBack!;
    const answer = b.answer && b.answer !== b.summary ? clip(b.answer, Math.max(800, Math.min(RESULT.answerMax, room))) : '';
    room -= answer.length;
    return [
      `### 事项${t.no ? ` #${t.no}` : ''}「${D(t.title)}」[task:${t.id}]（${at(b.at)} 交回）`,
      ...(t.fromQuick ? [`来源：查询 ${t.fromQuick}${t.quickQ ? `（问：${D(clip(t.quickQ, 300))}）` : ''}，只读查不完自动转成的事项；事项查完了一轮`] : []),
      `状态：${D(backStateLine(t, b))}`,
      `结论：${D(b.summary)}`,
      ...(answer ? [`完整汇报：\n${D(answer)}`] : []),
      ...(b.nextSteps?.length ? [`执行 AI 写的建议下一步：\n${D(nextStepsBlock(b.nextSteps))}`] : []),
      ...(b.leftover ? [`系统核对：${D(b.leftover)}`] : []),
      ...(b.tell ? [`你验收时说要告诉用户的话：${D(b.tell)}`] : []),
    ].join('\n');
  });
  return (
    `## 事项交回给你的结果（${list.length} 条；系统没往聊天里发结果卡片，用户还没看到）\n` +
    `系统核对：这一轮你既没有 post_message、也没有开事项 / 转话 / 关事项等动作时，系统把这几条照模板发给用户。\n\n` +
    rows.join('\n\n')
  );
}

/** 兜底：照模板发给用户的那条（普通事项：事项结果卡片；快查转成的由调用方用快查模板） */
export function taskBackFallback(t: Pick<TaskInfo, 'id' | 'title' | 'status' | 'done'>, b: TaskResultBack): Extract<SessionEventBody, { kind: 'sup_msg' }> {
  const closed = b.why === 'closed' || (b.why === 'done' && t.status === 'closed');
  const msg = resultMessage(t, {
    result: b.summary, answer: b.answer, failed: b.failed, by: 'done', leftover: b.leftover, nextSteps: b.nextSteps, closed,
  });
  if (!b.tell) return msg;
  const detail = [b.tell.trim(), msg.detail ?? ''].filter(Boolean).join('\n\n');
  return { ...msg, text: `${msg.title}\n\n${detail}`, detail };
}

/** 她这一轮结束后，交给她的那几条怎么办：told 回过了 / retry 再交一轮 / fallback 照模板发 */
export function taskBackVerdict(r: { ok: boolean; replied: boolean; acted: boolean }, tries: number): 'told' | 'retry' | 'fallback' {
  if (r.ok) return r.replied || r.acted ? 'told' : 'fallback';
  return tries + 1 >= QBACK.tries ? 'fallback' : 'retry';
}

/** 交出太久还没轮到她 */
export function backStale(b: TaskResultBack, now = Date.now()): boolean {
  return now - b.at > QBACK.staleMs;
}
