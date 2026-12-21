// 事项执行 AI 一轮停下没声明状态（pending.kind === 'unreported'，“没说清楚”）归 Awen 判断（12-21 事项“过滤事项执行 AI 没说清楚卡片”）。
// 以前这种待处理在叫醒 Awen 之前就写进会话、她回 pass 时还推送到手机，网页“待你处理”、角标也直接列出来，绕过了 Awen。
// 现在：属于事项（direct）的没说清楚不进“待你处理”、不推送、不在聊天里提醒；看板算“等 Awen”，她没接上就走补叫（ball.ts）。
// 真要你处理的由 Awen 用 ask_user 登记（和 list_asks 一致）。不属于事项的普通会话照旧。
// 网页 relay/public/needsfilter.js 用同样的规则，改这里也要改那里。

/** 这个会话的待处理是不是“事项执行 AI 没说清楚”（归 Awen，不直接找你） */
export function awenOwnsUnclear(pending: { kind: string } | undefined, owner: { direct?: boolean } | undefined): boolean {
  return pending?.kind === 'unreported' && !!owner?.direct;
}
