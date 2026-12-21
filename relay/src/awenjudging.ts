// Awen 正在判断的执行会话（事项停下来问 / 卡住 / 没说清楚，系统叫醒她看下一步）。
// 判断期间系统不把这个会话的待处理当成“在等你”的提醒发进聊天：她判断完要你拍板（或叫不醒、没处理）再发，
// 免得同一件事系统转一次、她又说一次（12-18 #232 合不合 release 发了两次）。

/** 判断最长算多久：超过了就当她没在判断（防止哪条路漏了收尾，提醒永远发不出去） */
export const JUDGING_MAX_MS = 10 * 60_000;

export class AwenJudging {
  private on = new Map<string, number>();
  private seq = 0;
  /** 开始判断：返回这次的凭证（同一个会话又停下来、又开了一次判断时，旧的那次收尾不能清掉新的） */
  start(sid: string, now = Date.now()): number {
    const token = ++this.seq;
    this.on.set(sid, now);
    this.tokens.set(sid, token);
    return token;
  }
  end(sid: string, token: number) {
    if (this.tokens.get(sid) !== token) return;
    this.on.delete(sid);
    this.tokens.delete(sid);
  }
  private tokens = new Map<string, number>();
  has(sid: string, now = Date.now()): boolean {
    const at = this.on.get(sid);
    if (at == null) return false;
    if (now - at > JUDGING_MAX_MS) {
      this.on.delete(sid);
      this.tokens.delete(sid);
      return false;
    }
    return true;
  }
}
