// “立即发送”（插话）：工人正在跑时，把一条排队的消息马上送进正在跑的 Claude Code 进程。
//
// 实测（Claude Code 2.1.334 / agent SDK 0.3.334，2026-12-09）：流式输入里推一条 priority:'now' 的用户消息，
//   - 模型正在想 / 正在写：当前这一轮马上停下，紧接着单独开一轮处理这条消息；
//   - 正在跑命令：等这条命令跑完（不砍断）再停下、开新一轮。用户 / Awen 点「立即发送」要马上打断的，见 cutin.ts。
// 被截断的那一轮会先出一个 result（success 且没有正文，或 error_during_execution），它不是这一轮的结论，不能当成“做完了 / 出错了”报出去，
// 也不能因此关输入（关了输入，新消息那一轮跑完进程就退出、后台任务也停）。
// 新一轮第一条 assistant 消息带 user_message_uuid(s)，等于我们推进去时给的 uuid：看到它才算“送达”，告诉 relay 把消息从排队里拿掉、记进时间线。
// 进程没等到就结束了（停止、出错、换进程）：没送达的都报失败，relay 放回排队，不丢消息。

/** 电脑端 hello 里的功能名：有它 relay 才会发 inject */
export const INJECT_FEATURE = 'inject_now';

type Msg = { type: string; parent_tool_use_id?: string | null; user_message_uuid?: string; user_message_uuids?: string[] };

/** 一个 Claude Code 进程里“推进去了、还没看到工人开始处理”的插话。纯状态，方便测试 */
export class InjectTracker {
  private pending = new Set<string>();

  /** 还有没送达的插话 */
  get size() {
    return this.pending.size;
  }

  add(id: string) {
    this.pending.add(id);
  }

  /** 看一条 SDK 消息：返回这条消息确认送达的插话 id */
  onMessage(msg: Msg): string[] {
    if (!this.pending.size || msg.type !== 'assistant' || msg.parent_tool_use_id) return [];
    const ids = msg.user_message_uuids?.length ? msg.user_message_uuids : msg.user_message_uuid ? [msg.user_message_uuid] : [];
    const hit = ids.filter((id) => this.pending.has(id));
    for (const id of hit) this.pending.delete(id);
    return hit;
  }

  /** 这一条没送进去：不再等它（返回是不是还在等） */
  take(id: string): boolean {
    return this.pending.delete(id);
  }

  /** 进程要结束了：剩下没送达的全部取出（报失败、放回排队） */
  drain(): string[] {
    const ids = [...this.pending];
    this.pending.clear();
    return ids;
  }
}

/** 不能插话的原因（undefined 表示可以） */
export function injectRefusal(o: {
  live: boolean;
  parked: boolean;
  ended: boolean;
  canResume: boolean;
  sameModel: boolean;
}): string | undefined {
  if (!o.live || o.ended || o.parked) return '这一轮刚好结束了';
  if (!o.canResume) return '系统的执行消息要等这一轮做完再发';
  if (!o.sameModel) return '换了模型，要等这一轮做完再发';
  return undefined;
}

/** 插话前面加的说明：实测（Haiku）插进来的消息会被当成普通补充、照旧按原计划做完，要讲明这是改主意 */
export const INJECT_PREFIX = '【插话：你还在做上一条时新发来的。先看这条，按它调整接下来的做法；和之前的安排冲突时以这条为准】\n';

/** 插话截断了一轮、等新一轮开始最多等多久（实测 1 秒左右就开始）；过了就算失败，relay 放回排队 */
export const INJECT_WAIT_MS = 5 * 60_000;

/** 插话失败时给 relay 的原因：进程没等到工人处理就结束了 */
export const INJECT_LOST = '这一轮结束了，没来得及处理';
