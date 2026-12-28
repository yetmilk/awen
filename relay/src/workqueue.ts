// 发给工人的消息排队：合并、自动插话、记录（[wq] 日志）。
//
// - 合并：工人这一轮做完时，把排在最前面的一串普通消息合成一条发出（每条带时间和来源编号，冲突以后面的为准）；
//   系统授权的执行消息（source user-confirmed：合并 / 部署 / 冲突处理）要新进程带一次性授权标记，不合并，照旧单独发、保持先后顺序。
// - 插话（injectnow.ts）也用这里的合并：后台转达按批次插入，手动插话只送选中那条。
// - 自动插话：普通消息排队超过 AUTO_NOW_MS、工人还在跑，系统自动插话一次；失败就继续排队，不再重试（每条消息只自动试一次）。
//   用户在会话页选择排队的消息不参与自动插话。
// - 记录：每条发给工人的消息都在时间线的 user 事件里记下送达方式（via）、入队时间（queuedAt）、合了几条（merged）；
//   服务器日志写一行 “[wq] …”，上线后靠它对比改前改后（grep '\[wq\]'）。
import type { MessageSource, QueuedMessage } from '../../shared/protocol';

/** 自动插话的阈值：普通消息排队超过这么久、工人还在跑，就自动插话一次。默认 2 分钟，环境变量 WQ_AUTO_NOW_MS 可改（0 = 关掉） */
export const AUTO_NOW_DEFAULT_MS = 2 * 60_000;
export function autoNowMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.WQ_AUTO_NOW_MS;
  if (v == null || v.trim() === '') return AUTO_NOW_DEFAULT_MS;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : AUTO_NOW_DEFAULT_MS;
}
export const AUTO_NOW_MS = autoNowMs();
/** 多久检查一次要不要自动插话（WQ_TICK_MS 可改） */
export const WQ_TICK_MS = Number(process.env.WQ_TICK_MS) > 0 ? Number(process.env.WQ_TICK_MS) : 15_000;

/** 送达方式：direct 工人空闲直接发 / queue 排队后这一轮做完发 / now 插话 */
export type Via = 'direct' | 'queue' | 'now';

/** 能合并、能插话的普通消息（系统授权的执行消息不行） */
export const mergeable = (q: Pick<QueuedMessage, 'source'>) => q.source !== 'user-confirmed';

/** 工人这一轮做完时一起发出的那一批：队首是系统授权消息就只发它；否则是队首连续的一串普通消息（碰到系统授权消息就停，保持先后） */
export function headBatch(queue: readonly QueuedMessage[]): QueuedMessage[] {
  if (!queue.length) return [];
  if (!mergeable(queue[0])) return [queue[0]];
  const out: QueuedMessage[] = [];
  for (const q of queue) {
    if (!mergeable(q) || (q.source === 'delegate') !== (queue[0].source === 'delegate')) break; // 发起人的话不和用户的合成一条
    out.push(q);
  }
  return out;
}

/** 插话要带上的：队里所有还没在送的普通消息 */
export function nowBatch(queue: readonly QueuedMessage[]): QueuedMessage[] {
  const all = queue.filter((q) => mergeable(q) && !q.now);
  return all.filter((q) => (q.source === 'delegate') === (all[0].source === 'delegate'));
}

const SOURCE_LABEL: Record<string, string> = {
  user: '用户',
  lead: 'Awen',
  supervisor: 'Awen 转达',
  'supervisor-button': '用户（点了 Awen 的按钮）',
  'ask-answer': '用户（回答了问题）',
  share: '用户（分享）',
  'auto-resume': '系统（自动继续）',
  secretary: 'Awen',
  'artifact-check': '系统（成品校验失败）',
  'deliver-limit': '系统（成品超出显示上限）',
  'user-confirmed': '系统（已授权执行）',
  delegate: '发起人（通过代表，不是用户本人）',
  'wait-wake': '系统（在等的事没人叫醒，叫你查结果）',
};
export const sourceLabel = (s?: MessageSource) => SOURCE_LABEL[s ?? 'user'] ?? s ?? '用户';

/** 合并后的文字：只有一条就是原文；多条加一句说明，每条带编号、时间、来源 */
export function mergeText(items: readonly Pick<QueuedMessage, 'text' | 'ts' | 'source'>[], fmt: (ts: number) => string): string {
  if (items.length === 1) return items[0].text;
  const head = `以下是你忙的时候收到的 ${items.length} 条消息，冲突时以后面的为准：`;
  return [head, ...items.map((q, i) => `【${i + 1}】${fmt(q.ts)} 来自${sourceLabel(q.source)}：\n${q.text}`)].join('\n\n');
}

/**
 * 合并后这条消息算谁发的：都一样就是它；混着用户自己打的字算用户（算用户处理了待办）；
 * 否则有负责 AI 的算负责 AI（电脑端给它加“事项负责 AI”的标）；再不然取第一条的。
 */
export function mergedSource(items: readonly Pick<QueuedMessage, 'source'>[]): MessageSource | undefined {
  const srcs = new Set(items.map((q) => q.source ?? 'user'));
  if (srcs.size <= 1) return items[0]?.source;
  if (srcs.has('user')) return undefined;
  if (srcs.has('lead')) return 'lead';
  return items[0].source;
}

/** 该不该自动插话：有普通消息（不是用户自己打的字）没在送、没自动试过、排了超过 ms */
export function autoNowDue(queue: readonly QueuedMessage[], now: number, ms: number): boolean {
  if (ms <= 0) return false;
  return queue.some((q) => mergeable(q) && (q.source ?? 'user') !== 'user' && !q.now && !q.autoNow && now - q.ts >= ms);
}

/** [wq] 日志：一行，key=value，方便 grep / 统计 */
export function wqLog(event: string, fields: Record<string, string | number | boolean | undefined>) {
  const kv = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'string' && /\s/.test(v) ? JSON.stringify(v) : v}`)
    .join(' ');
  console.log(`[wq] ${event} ${kv}`);
}

/** 时间线 user 事件里的送达记录 */
export function deliveryInfo(via: Via, items?: readonly Pick<QueuedMessage, 'ts'>[]): { via: Via; queuedAt?: number; merged?: number } {
  if (!items?.length) return { via };
  return { via, queuedAt: Math.min(...items.map((q) => q.ts)), ...(items.length > 1 ? { merged: items.length } : {}) };
}
