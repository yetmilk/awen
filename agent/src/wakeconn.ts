// 系统唤醒 / 解锁 / 网络恢复后的快速重连与僵尸连接探活：
// - 已断开且正在退避等待时：立即取消定时器、清零退避计数并重连；
// - 仍处于 OPEN/CONNECTING 时：发一次 ping 探活，probeMs 内无任何响应即判定为休眠半开连接，立刻 terminate 并极速重连。

export interface WakeSocket {
  readyState: number;
  ping(): void;
  terminate(): void;
}

export interface WakeOptions {
  quitting: boolean;
  ws: WakeSocket | null;
  openState: number;
  connectingState: number;
  connect: () => void;
  resetRetry: () => void;
  log?: (msg: string) => void;
}

export type WakeAction = 'ignored' | 'reconnect_now' | 'probing' | 'terminated' | 'closing';

export class WakeReconnect {
  private reconnectTimer: NodeJS.Timeout | undefined;
  private probeTimer: NodeJS.Timeout | undefined;
  private fastWake = false;
  readonly probeMs: number;

  constructor(probeMs?: number) {
    const envMs = Number(process.env.ERRAND_WAKE_PROBE_MS);
    this.probeMs = probeMs ?? (envMs > 0 ? envMs : 3000);
  }

  schedule(delayMs: number, fn: () => void) {
    this.clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      fn();
    }, delayMs);
  }

  clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  /** 收到 pong / ping / 数据 / 消息：连接确实活着，取消探活超时 */
  onActivity() {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
    }
  }

  /** 连接关闭时清理探活定时器，并返回本次是否应采用极速重连 */
  consumeFastWake(): boolean {
    this.onActivity();
    const v = this.fastWake;
    this.fastWake = false;
    return v;
  }

  wake(reason: string | undefined, opts: WakeOptions): WakeAction {
    if (opts.quitting) return 'ignored';
    const why = reason || 'wake';
    const log = opts.log ?? ((m: string) => console.log(m));
    log(`[agent] 收到唤醒重连通知（${why}）`);
    opts.resetRetry();

    const sock = opts.ws;
    if (!sock) {
      this.clearReconnect();
      opts.connect();
      return 'reconnect_now';
    }

    if (sock.readyState === opts.openState) {
      if (this.probeTimer) return 'probing';
      try {
        sock.ping();
      } catch {
        this.fastWake = true;
        sock.terminate();
        return 'terminated';
      }
      this.probeTimer = setTimeout(() => {
        this.probeTimer = undefined;
        if (sock.readyState === opts.openState) {
          log(`[agent] 唤醒探活超时（${this.probeMs}ms，${why}），强制断开立即重连`);
          this.fastWake = true;
          sock.terminate();
        }
      }, this.probeMs);
      this.probeTimer.unref?.();
      return 'probing';
    }

    if (sock.readyState === opts.connectingState) {
      if (this.probeTimer) return 'probing';
      this.probeTimer = setTimeout(() => {
        this.probeTimer = undefined;
        if (sock.readyState === opts.connectingState) {
          log(`[agent] 唤醒后握手卡住（${this.probeMs}ms，${why}），强制重置重连`);
          this.fastWake = true;
          sock.terminate();
        }
      }, this.probeMs);
      this.probeTimer.unref?.();
      return 'probing';
    }

    this.fastWake = true;
    return 'closing';
  }
}
