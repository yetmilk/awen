// Awen 主聊天只留三类（12-19 用户定的“聊天只留咱俩对话和最终交差，其他全挪出去”，排查见 docs/proposals/awen-chat-denoise/）：
//  1. 你和 Awen 的对话和磨合（交代事情、聊方案、快速查询、记规矩、要你在聊天里确认的卡片）；
//  2. 事项最终交差：做完了 / 办不成，两三句结论加事项卡片；
//  3. 真要商量或出故障的事（Awen 自己说的话、电脑端更新 / 重启失败、磁盘满了这类要你处理的故障）。
// 其余的按这里的规则分流（只是投递层的路由，不替 Awen 判断说什么）：
//  - 等你拍板 / 动手 / 验收、4 小时没处理的重提：只在“待你处理”里（强提醒推送照发），不再往聊天里同步一条；
//  - 事项中间轮次的结果：只在事项时间线里；聊天里每段（开始 / 重新打开以来）只交一次差，关掉时的“做完了”、办不成照发；
//  - 常规运维（自动更新 / 重启开始了、成功了、内存紧张系统在自己处理、停了 2 小时没人动）：不进聊天，失败了才说。

/**
 * 这件“在等你”的提醒要不要在聊天里说：m: 电脑端更新失败 / 要手动重启、a: 桌面 App 没更新上、d: 磁盘空间不足（故障，要你处理）说；
 * t: / s: 事项和会话在等你（在待你处理里）、mem: 内存紧张（系统在自动处理）不说
 */
export function remindInChat(id: string): boolean {
  return id.startsWith('m:') || id.startsWith('a:') || id.startsWith('d:');
}

/** 事项这一段的起点（开始 / 重新打开）：聊天里每段只交一次差 */
export function resultEpisode(t: { createdAt: number; reopened?: { at: number } }): number {
  return t.reopened?.at ?? t.createdAt;
}

/** 更新 / 重启电脑端的结果要不要进聊天：Awen 自己发起的，成功了不说（她拿到结果自己决定说不说），没成才说 */
export function machineOpInChat(o: { byAwen: boolean; ok: boolean }): boolean {
  return !o.byAwen || !o.ok;
}
