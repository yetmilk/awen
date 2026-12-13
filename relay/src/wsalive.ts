// WebSocket 心跳判活：纯逻辑（不碰网络），server.ts 每 30 秒对每条连接调用一次 keepAlive。
//
// 原来的规则：每 30 秒 ping 一次，到下一次还没收到 pong 就断开。问题：relay 刚往这条连接发了一大条消息（负责 AI 这一轮带的截图，
// 1~2MB），对方下行又慢（12-12 实测 VPS → 家里台式机只有约 20KB/s）时，ping 排在大消息后面，要一分多钟才到对方，pong 自然超时，
// relay 就把一台好好的电脑判成断开：负责 AI 这一轮被打断 → 自动接上又带着同样的截图 → 又被断开……事项一直停着，
// 秘书转话、系统催办叫起的轮次也全被这样打断（12-12 事项 47513af0：16:50 ~ 17:29 连续 8 轮都在开跑 30~50 秒后“电脑断开”）。
// 现在：没收到 pong，但还在往对方发数据（发送缓冲里还有东西 / 刚发过大消息、按慢速估算还没发完）或者刚收到过对方的消息，都不算死；
// 最多宽限 maxGraceMs（从上一次确认活着算），真死了的连接照样会被断开。

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const WS_ALIVE = {
  /** 心跳间隔 */
  tickMs: 30_000,
  /** 估算大消息要发多久时按的最慢下行速度（字节 / 秒） */
  slowBps: num('WS_SLOW_BPS', 8 * 1024),
  /** 多大的消息算“大消息”，要记下来给宽限 */
  bigBytes: 64 * 1024,
  /** 没收到 pong 时最多宽限多久（从上一次确认活着算） */
  maxGraceMs: num('WS_MAX_GRACE_MS', 5 * 60_000),
};
export type WsAliveCfg = typeof WS_ALIVE;

export interface AliveState {
  /** 上一次 ping 之后收到过 pong */
  pong: boolean;
  /** 上一次确认对方活着的时间（pong 或收到消息） */
  aliveAt: number;
  /** 上一次收到对方消息的时间 */
  recvAt?: number;
  /** 最近发的大消息按慢速估算发完的时间 */
  sendUntil?: number;
}

export function newAlive(now: number): AliveState {
  return { pong: true, aliveAt: now };
}

/** 发了一条消息：大消息按慢速估算要发多久，累加到 sendUntil（几条大消息排着队时一起算） */
export function noteSend(s: AliveState, bytes: number, now: number, cfg: WsAliveCfg = WS_ALIVE) {
  if (bytes < cfg.bigBytes) return;
  const ms = Math.ceil((bytes / Math.max(1, cfg.slowBps)) * 1000);
  s.sendUntil = Math.max(s.sendUntil ?? 0, now) + ms;
}

/** 收到 pong */
export function notePong(s: AliveState, now: number) {
  s.pong = true;
  s.aliveAt = now;
}

/** 收到对方的消息：对方活着（它的事件循环在跑），但不当成 pong（下行是不是通的还要看 ping） */
export function noteRecv(s: AliveState, now: number) {
  s.recvAt = now;
  s.aliveAt = now;
}

/** 每条连接的判活状态（server.ts 的 send 和心跳共用；连接没了自动回收） */
const states = new WeakMap<object, AliveState>();
export function aliveOf(ws: object, now = Date.now()): AliveState {
  let s = states.get(ws);
  if (!s) states.set(ws, (s = newAlive(now)));
  return s;
}
/** 往这条连接发了 bytes 字节（只记大消息） */
export function sentOn(ws: object, bytes: number, now = Date.now()) {
  if (bytes >= WS_ALIVE.bigBytes) noteSend(aliveOf(ws, now), bytes, now);
}

/** 这次心跳要不要留着这条连接：true 就再 ping 一次，false 就断开 */
export function keepAlive(s: AliveState, now: number, buffered: number, cfg: WsAliveCfg = WS_ALIVE): boolean {
  if (s.pong) return true;
  if (now - s.aliveAt >= cfg.maxGraceMs) return false;
  // pong 可能是被我们自己排在前面的大消息挡住了：还在发就再等等
  if (buffered > 0) return true;
  if (s.sendUntil != null && now < s.sendUntil) return true;
  // 对方刚发来过消息：它活着
  if (s.recvAt != null && now - s.recvAt < cfg.tickMs) return true;
  return false;
}
