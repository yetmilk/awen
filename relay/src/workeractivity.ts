// 工人最后一次“有动作”的时间：时间线的最后事件（s.updatedAt）和电脑端报的“还在动”（AgentToRelay 的 activity，
// 子任务在跑、长命令在跑、在想，见 agent/src/activity.ts）取较晚的那个。
// 看板的“已停 / N 分钟没有任何动作”（taskstate.ts）、卡住催办（stall.ts）、给秘书的事项现状、摩擦记录都按这个算，
// 不然主会话在等子任务时（时间线上十几分钟没新事件）会被误判成已停（12-17 #235）。
// 只存内存：relay 重启后丢了也只是退回按时间线算，电脑端一分钟内会再报。时间用 relay 收到的时间，不信电脑的时钟。

const seen = new Map<string, number>();
const MAX = 20_000;

/** 电脑端报：这个会话还在动 */
export function noteWorkerActivity(sessionId: string, at = Date.now()): void {
  if (!sessionId) return;
  if ((seen.get(sessionId) ?? 0) < at) seen.set(sessionId, at);
  if (seen.size > MAX) {
    // 只留最近的一半（老会话早就不在跑了）
    const keep = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX / 2);
    seen.clear();
    for (const [k, v] of keep) seen.set(k, v);
  }
}

/** 工人最后一次有动作的时间 */
export function workerLastAt(s: { id: string; updatedAt?: number; workerAt?: number }): number {
  return Math.max(s.workerAt ?? s.updatedAt ?? 0, seen.get(s.id) ?? 0);
}

/** 只给测试用 */
export function resetWorkerActivity(): void {
  seen.clear();
}
