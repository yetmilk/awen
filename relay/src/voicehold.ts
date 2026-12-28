// 语音通话里“还没想完，用户又接着说”：旧的那句留在聊天里不动，先不单独回，等新说的这句到了，两句各是一条消息、一起交给 Awen。
// （以前是把前半句拼进后半句重投，越拼越长、反复打断；现在不改写任何一句话。）
// 拦住的时间有上限：新的一句迟迟没来（挂断、没听清、断网）就放开，旧的那句照常处理，不会丢。

/** 最长拦多久：略长于前端单句录音上限（45 秒） */
export const VOICE_HOLD_MS = 50_000;

export class VoiceHold {
  private held = new Map<string, { turns: Set<string>; timer: NodeJS.Timeout }>();
  /** 放开以后还记着哪几句被盖过去了：转文字慢的那句可能比后一句还晚到 */
  private past = new Map<string, Set<string>>();

  constructor(
    private onExpire: (acc: string) => void,
    private ms = VOICE_HOLD_MS,
  ) {}

  /** 用户接着说了：turnId 那一句先不单独回 */
  hold(acc: string, turnId?: string) {
    const turns = this.held.get(acc)?.turns ?? new Set<string>();
    this.release(acc);
    if (turnId) {
      turns.add(turnId);
      this.past.set(acc, (this.past.get(acc) ?? new Set()).add(turnId));
    }
    const timer = setTimeout(() => {
      this.held.delete(acc);
      this.onExpire(acc);
    }, this.ms);
    timer.unref?.();
    this.held.set(acc, { turns, timer });
  }

  active(acc: string): boolean {
    return this.held.has(acc);
  }

  /** 这一句是不是已经被用户接着说盖过去了（识别结果晚到时用） */
  covers(acc: string, turnId?: string): boolean {
    return !!turnId && !!this.held.get(acc)?.turns.has(turnId);
  }

  /** 被盖过去、已经放开了才到的那句：别抢走用户正在等的那一轮播报 */
  late(acc: string, turnId?: string): boolean {
    return !!turnId && !!this.past.get(acc)?.has(turnId);
  }

  /** 挂断：这通电话的都忘掉 */
  forget(acc: string) {
    this.past.delete(acc);
  }

  /** 新的一句到了 / 挂断：放开。返回之前是不是拦着 */
  release(acc: string): boolean {
    const h = this.held.get(acc);
    if (!h) return false;
    clearTimeout(h.timer);
    this.held.delete(acc);
    return true;
  }
}
