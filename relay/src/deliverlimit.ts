// 工人交的成品图片 / 视频超过“一个事项每小时最多显示几件”（DELIVER_LIMITS.perTaskHour）时：
// 超出的件不登记、不显示，但不再悄悄丢掉——
// - 工人会话、事项聊天里各出一条提示，写明哪几件没显示；
// - 自动发消息告诉交件的工人（工具返回时 relay 还没处理，工人不知道），让它合并后再交或过一会儿再交。
// 以前上限是 20 件且只打一行日志，工具还回“已交、会显示”，超出的件用户看不到也没人知道。

/** 超出的件：显示用的名字（工作目录里的相对路径） */
export function skippedNames(names: string[], max = 12): string {
  const shown = names.slice(0, max).map((n) => String(n).replace(/[`\n]/g, ' '));
  return `${shown.join('、')}${names.length > max ? ` 等 ${names.length} 件` : ''}`;
}

/** 工人会话 / 事项聊天里的提示 */
export function overLimitNotice(names: string[], limit: number, who?: string): string {
  return `${who ? `工人「${who}」` : '这个事项'}这一小时交的图片 / 视频超过 ${limit} 件，这 ${names.length} 件没有显示：${skippedNames(names)}。已告诉工人合并后过一会儿再交。`;
}

/** 自动发回给工人的话 */
export function overLimitWorkerText(names: string[], limit: number, waitMin: number): string {
  const wait = Math.max(1, Math.ceil(waitMin));
  return (
    `【系统自动检查】你刚才在 report_status 里交的图片 / 视频，这个事项最近一小时已经显示了 ${limit} 件（上限），` +
    `这 ${names.length} 件没有显示给用户：${skippedNames(names, 50)}。\n` +
    `请先把它们合并（例如多段录屏拼成一个视频、多张截图拼成一张图），约 ${wait} 分钟后额度空出来再用 report_status 交；` +
    `没显示的这些不算交过，再交不会被当成重复。不急的话也可以在最后的总结里写明文件路径，用户在工人会话里能看到。`
  );
}

/** 同一会话一小时内最多自动发回几次（别来回打转） */
export const OVER_LIMIT_FEEDBACK_PER_HOUR = 2;
const feedbackLog = new Map<string, number[]>();

/** 这次还能不能自动发回（能就记一次） */
export function takeOverLimitSlot(sessionId: string, now = Date.now()): boolean {
  const recent = (feedbackLog.get(sessionId) ?? []).filter((t) => now - t < 3600_000);
  const ok = recent.length < OVER_LIMIT_FEEDBACK_PER_HOUR;
  if (ok) recent.push(now);
  feedbackLog.set(sessionId, recent);
  return ok;
}
