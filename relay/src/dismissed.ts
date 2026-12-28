// 用户划掉（dismissed）「待你处理」卡片后的静默判断：
// 在该事项没有新的实质执行进展或用户重新发起交互前，后台巡查、3 天回查、重启恢复与验收/定稿门控严禁把旧卡重新翻回「待你处理」。

export interface DismissedMark {
  at: number;
  finishedAt?: number;
  lastSeq?: number;
}

export function markDismissed(meta: { finishedAt?: number; lastSeq?: number }, now = Date.now()): DismissedMark {
  return {
    at: now,
    ...(meta.finishedAt != null ? { finishedAt: meta.finishedAt } : {}),
    ...(meta.lastSeq != null ? { lastSeq: meta.lastSeq } : {}),
  };
}

/**
 * 该事项是否仍停留在“用户已划掉待处理卡，且此后没有新的实质执行进展”的状态。
 * - 主路径看 task.workLog.dismissed；
 * - 兼容升级前已划掉的旧事项：若无 workLog.dismissed，可传入 decisions 中最近一次 pending dismissed 的 doneAt 与用户最后发言时间。
 */
export function isDismissedIdle(
  task: { workLog?: { dismissed?: DismissedMark } } | undefined,
  session: { state?: string; queued?: unknown[]; finishedAt?: number } | undefined,
  legacy?: { dismissedAt?: number; lastUserAt?: number },
): boolean {
  if (!task || !session) return false;
  if (session.state === 'running' || (session.queued?.length ?? 0) > 0) return false;
  const d = task.workLog?.dismissed;
  if (d) {
    if (session.finishedAt != null) {
      if (d.finishedAt != null ? session.finishedAt > d.finishedAt : session.finishedAt > d.at) return false;
    }
    return true;
  }
  const at = legacy?.dismissedAt;
  if (!at) return false;
  if (session.finishedAt != null && session.finishedAt > at) return false;
  if (legacy?.lastUserAt != null && legacy.lastUserAt > at) return false;
  return true;
}

/** 划掉前如果是验收/定稿/收尾等待类状态文案，顺手清掉，避免事项看板仍显示“等你定稿/等你验收” */
export function dismissedStatusText(statusText: string | undefined): string | undefined {
  if (!statusText) return undefined;
  return /^(?:等你定稿|等你验收|做完了，等你看一眼再关)/.test(statusText) ? '已划掉待处理' : undefined;
}
