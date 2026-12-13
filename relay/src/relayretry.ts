// 秘书后台协调轮出错（电脑断开、超时、模型报错）时，负责 AI 的留言怎么办：
// 以前一律标成“处理过了”，留言就丢了（复盘里“秘书转话遗漏”的来源之一）。
// 现在：这一轮还没对外做过任何事（没转话、没留备注、没开事项……）的，留言放回去下一轮重试；
// 已经做过一部分的（不知道哪些转过了，重来会转两次），或者重试次数用完的，才放弃——放弃时告诉用户。

/** 一条留言最多跟着几轮出错的协调轮（第 N 次还出错就放弃，告诉用户） */
export const RELAY_RETRY_MAX = 3;

export interface RelayRetryItem {
  id: string;
  /** 之前已经跟着出错的协调轮失败过几次 */
  tries?: number;
}

/**
 * 协调轮结束后，带进来的留言分成：处理过了（done）、放回去重试（retry）、放弃（giveUp，要告诉用户）。
 * touched：这一轮已经对外做过事（转话、备注、开事项、发消息、动电脑……）。
 */
export function relayRoundPlan(r: { ok: boolean; touched: boolean; items: RelayRetryItem[]; max?: number }): { done: string[]; retry: string[]; giveUp: string[] } {
  const ids = r.items.map((x) => x.id);
  if (r.ok) return { done: ids, retry: [], giveUp: [] };
  if (r.touched) return { done: [], retry: [], giveUp: ids };
  const max = r.max ?? RELAY_RETRY_MAX;
  const retry = r.items.filter((x) => (x.tries ?? 0) + 1 < max).map((x) => x.id);
  return { done: [], retry, giveUp: ids.filter((id) => !retry.includes(id)) };
}

/** 放弃时在秘书聊天里告诉用户的一句（列出哪几个事项的留言没处理、为什么） */
export function relayLostText(items: { taskTitle: string; text: string }[], error: string, touched: boolean): string {
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);
  const lines = items.slice(0, 5).map((x) => `- 「${x.taskTitle}」：${clip(String(x.text ?? '').replace(/\s+/g, ' ').trim(), 80)}`);
  const more = items.length > 5 ? `\n- ……还有 ${items.length - 5} 条` : '';
  const why = touched ? '这一轮已经转出去一部分，没法确定剩下的有没有转到，没有自动重来（免得同一条转两次）' : `重试了 ${RELAY_RETRY_MAX} 次都没成`;
  return `秘书的后台协调轮出错（${clip(error, 80)}），${items.length} 条负责 AI 的留言可能没处理：${why}。\n${lines.join('\n')}${more}\n需要的话点进对应事项看看，或者让秘书再转一次。`;
}
