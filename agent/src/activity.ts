// 工人“还在动”的信号（不进时间线）：主会话在等子任务（子代理）、长命令在跑、在想的时候，时间线上可能十几分钟没有新事件，
// relay 只看时间线就会把事项判成“已停：工人在跑，但 N 分钟没有任何动作”（12-17 #235：主会话派了子任务，子任务干了 16 分钟，看板却显示已停）。
// 这里把 SDK 吐出来、但不进时间线的消息（子代理的消息、task_progress、tool_progress、思考进度……）算成“有动作”，
// 每个会话最多每分钟告诉 relay 一次（AgentToRelay 的 activity），relay 拿它和时间线的最后事件取较晚的那个。
// 只有心跳、不带任何真实进展的工具调用（tool_progress.heartbeat）超过 HEARTBEAT_MAX_S 就不再算：真卡死的工具不能一直撑着“在干活”。

export const ACTIVITY_THROTTLE_MS = 60_000;
/** 单个工具只靠心跳撑着多久以后不再算有动作（前台 Bash 最长 10 分钟，子代理有自己的消息，不靠这个） */
export const HEARTBEAT_MAX_S = 60 * 60;

type Msg = { type?: string; subtype?: string; heartbeat?: boolean; elapsed_time_seconds?: number };

/** 这条 SDK 消息算不算工人在推进（result 是这一轮结束，另有事件，不算） */
export function isProgress(msg: Msg): boolean {
  if (!msg || typeof msg !== 'object' || msg.type === 'result') return false;
  if (msg.type === 'tool_progress' && msg.heartbeat) return (msg.elapsed_time_seconds ?? 0) < HEARTBEAT_MAX_S;
  return true;
}

/** 按会话节流：有进展时最多每 ACTIVITY_THROTTLE_MS 调一次 send */
export class ActivityPulse {
  private last = new Map<string, number>();
  constructor(private send: (sessionId: string) => void, private throttleMs = ACTIVITY_THROTTLE_MS, private now = () => Date.now()) {}

  observe(sessionId: string, msg: Msg): void {
    if (!isProgress(msg)) return;
    const t = this.now();
    if (t - (this.last.get(sessionId) ?? -Infinity) < this.throttleMs) return;
    this.last.set(sessionId, t);
    try { this.send(sessionId); } catch {}
  }

  forget(sessionId: string): void {
    this.last.delete(sessionId);
  }
}

/**
 * Codex 工人：长命令 / MCP 调用在跑时，Codex 在它结束前不吐任何事件（兼容模式完全没有输出流），
 * 记下还没结束的工具（item.started 到 item.completed），在跑、且没超过 HEARTBEAT_MAX_S 就算还在动（跟 Claude 的 tool_progress 心跳一样）。
 */
export class InflightTools {
  private started = new Map<string, number>();
  constructor(private now = () => Date.now()) {}

  note(ev: { type?: string; item?: { id?: unknown; type?: string } }): void {
    const id = String(ev?.item?.id ?? '');
    if (!id || ev.item?.type === 'agent_message' || ev.item?.type === 'reasoning') return;
    if (ev.type === 'item.started') this.started.set(id, this.now());
    else if (ev.type === 'item.completed') this.started.delete(id);
  }

  alive(): boolean {
    const t = this.now();
    for (const at of this.started.values()) if (t - at < HEARTBEAT_MAX_S * 1000) return true;
    return false;
  }
}
