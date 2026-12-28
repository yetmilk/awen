// Awen 一轮“话说完就收工”（2026-12-20 提速）：
// 以前调完 post_message，CLI 还会再调一次模型写一段收尾文字（relay 已经发过话、会把它丢掉），Gemini 上实测白耗 5～23 秒。
// 现在 relay 在 post_message / mark_handled 的结果里写 end: true（这一轮已经回过话、用户的新消息都有着落了），
// 电脑端等这一批工具（模型同一次回复里发出的几个调用）都跑完，就直接结束这一轮，不再调模型。
// - 同一批里排在后面的调用照常跑完：工具结果回来后等一小会儿（graceMs），看有没有同一批的下一个调用开始；
//   agy 是一个接一个地跑同一批的调用（上一个 DONE 后十几毫秒内下一个 ACTIVE），Claude 同一次回复的 tool_use 共用一个 message.id。
// - 模型已经开始了新的一次回复（不是同一批）：马上结束。
// - relay 没说 end（老 relay、还有消息没着落）：照旧跑到 CLI 自己结束。

export class BatchEnd {
  private want = false;
  private pending = new Set<string>();
  private timer?: NodeJS.Timeout;
  private fired = false;

  private onEnd?: () => void;

  constructor(private graceMs = 600) {}

  /** 到时候怎么结束（各个引擎不一样：Claude 关 query、agy 结束进程）；没绑的引擎（Codex）不提前结束 */
  bindEnd(fn: (() => void) | undefined) {
    this.onEnd = fn;
    if (!fn) this.clear();
    else this.arm();
  }

  /** relay 说这一轮可以结束了 */
  request() {
    this.want = true;
    this.arm();
  }

  /** relay 又说还不能结束（同一批里开事项有要她看的结果）：等模型看完再说 */
  cancel() {
    this.want = false;
    this.clear();
  }

  /** 一个工具调用开始了 */
  started(id: string) {
    if (this.fired) return;
    this.pending.add(id);
    this.clear();
  }

  /** 一个工具调用结束了 */
  done(id: string) {
    this.pending.delete(id);
    this.arm();
  }

  /** 模型开始了新的一次回复（不是同一批的调用）：该结束了就马上结束 */
  newOutput() {
    if (this.want && !this.pending.size) this.fire();
  }

  get requested() {
    return this.want;
  }

  get ended() {
    return this.fired;
  }

  dispose() {
    this.clear();
  }

  private arm() {
    if (!this.want || this.pending.size || this.fired || !this.onEnd) return;
    this.clear();
    this.timer = setTimeout(() => this.fire(), this.graceMs);
    this.timer.unref?.();
  }

  private clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fire() {
    if (this.fired || !this.onEnd) return;
    this.clear();
    this.fired = true;
    this.onEnd();
  }
}

/** 工具结果里写了 end: false：这个结果她得看到，先别结束 */
export const saysStay = (data: unknown): boolean => !!data && typeof data === 'object' && (data as { end?: unknown }).end === false;

/** 工具结果（relay 回的 JSON）里有没有 end: true */
export function saysEnd(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { end?: unknown }).end === true;
}
