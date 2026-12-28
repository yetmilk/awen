// “立即发送”打断正在跑的长命令（12-23 #550：执行 AI 在跑 10 分钟的 unittest，用户点「立即发送」说“不要跑太多测试了”，一直等到命令跑完才送到）。
// 只有用户点 / Awen 明确用「立即发送」的才打断（inject 带 cut）；系统提醒、自动插话还是等手上这一步做完，不砍命令。
//
// 三家实测（2026-12-23）：
//   - Claude Code 2.1.351 / SDK 0.3.334：q.interrupt() 停掉前台命令（连子进程）、前台子代理，run_in_background 的后台任务不受影响，会话接着用。
//     顺序必须是先中断、再推消息：命令在跑时先推 priority:'now'，Claude Code 内部已经标成“中断过”（但不砍命令），之后再 interrupt() 也不起作用。
//     所以命令在跑时，不打断的插话也先扣在这里，等命令出结果再推，免得把后面真要打断的那次废掉。
//   - Codex 0.169：turn/steer 不停命令；turn/interrupt 只停这一轮，命令还在后台跑，要再用 thread/backgroundTerminals/terminate 停掉，然后同一个 thread 开新一轮（codexserver.ts）。
//   - Gemini（agy 1.5.31）：并发 session/prompt 只交棒、不停命令；session/cancel 会停命令，之后同一个会话接着发 prompt（geminiacp.ts）。
import { INJECT_PREFIX } from './inject';

/** 手上这一步刚好快做完（改文件、git status 这类）就等它一下，不砍在半截；过了这么久还在跑才打断 */
export const CUT_GRACE_MS = 2_000;

/** 发中断后最多等多久回执；没回也照样把消息送进去 */
export const INTERRUPT_WAIT_MS = 5_000;

/** 时间线上被打断的那条命令的结果（引擎自己给的是英文“用户拒绝”话术，会让人误会） */
export const CUT_RESULT = '被「立即发送」打断，没有跑完';

/** 一个正在跑的工具：cmd 命令全文（不是命令就写工具名） */
export interface Step {
  command: boolean;
  what: string;
}

const clip = (s: string, n = 300) => (s.length > n ? s.slice(0, n) + '…' : s);

export function stepOf(name: string, input: Record<string, unknown> | undefined): Step {
  const cmd = typeof input?.command === 'string' ? input.command : undefined;
  if (cmd) return { command: true, what: clip(cmd) };
  const desc = typeof input?.description === 'string' ? `：${input.description}` : '';
  return { command: false, what: clip(name + desc) };
}

/** 送给执行 AI 的插话：说清楚打断了什么、怎么接着做。没打断到东西就是普通插话 */
export function cutText(text: string, steps: readonly Step[], extra = ''): string {
  if (!steps.length) return INJECT_PREFIX + text;
  const list = steps.map((s) => `「${s.what}」`).join('、');
  return `【插话：为了让你马上看到这条，你正在跑的${list}被这条插话打断了，没有跑完。工具结果里如果写着“用户拒绝 / 停下等用户”，那是打断的固定话术，不是让你停下。` +
    `先看这条，按它接着做；和之前的安排冲突时以这条为准。这条没说到那条命令时，需要它的结果再重跑；它要是改东西的（提交、部署、写数据），先核对停在哪一步。${extra}】\n${text}`;
}

interface Held {
  id: string;
  text: string;
  cut: boolean;
}

export interface CutDeps {
  /** 推进 Claude Code（priority now）；返回 false 表示输入已经关了 */
  push(id: string, text: string): boolean;
  interrupt(): Promise<unknown>;
  /** 没送进去 */
  lost(id: string): void;
  /** 开始打断了：告诉 relay（界面显示“正在打断当前命令”） */
  cutting(ids: string[], step: Step): void;
  /** 这些工具调用被打断了 */
  stopped?(toolIds: string[]): void;
  graceMs?: number;
  waitMs?: number;
}

type SdkMsg = { type: string; parent_tool_use_id?: string | null; message?: { content?: unknown } };

/** 一个 Claude Code 进程的插话投递：知道现在有没有工具在跑，决定直接推、扣着等、还是先中断再推 */
export class ClaudeCutIn {
  private inflight = new Map<string, Step>();
  private held: Held[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;
  /** 这一轮模型已经开口了（还没开口就中断，会把这一轮原本要做的事一起丢掉） */
  private spoke = false;
  private readonly cut = new Set<string>();

  constructor(private d: CutDeps) {}

  /** 送一条（text 是没加说明的正文） */
  send(id: string, text: string, cut: boolean) {
    this.held.push({ id, text, cut });
    if (this.busy) return; // 正在中断：中断完一起推
    if (!this.inflight.size) return void this.flush();
    if (cut) this.timer ??= setTimeout(() => void this.flush(), this.d.graceMs ?? CUT_GRACE_MS);
  }

  /** 看一条 SDK 消息，记下在跑的工具；工具都做完了、或这一轮结束了就把扣着的推进去 */
  onMessage(msg: SdkMsg) {
    if (msg.parent_tool_use_id) return;
    if (msg.type === 'assistant') this.spoke = true;
    if (msg.type === 'result') {
      this.inflight.clear();
      this.spoke = false;
    }
    else if (Array.isArray(msg.message?.content)) {
      for (const b of msg.message.content as { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string }[]) {
        if (msg.type === 'assistant' && b.type === 'tool_use' && b.id) this.inflight.set(b.id, stepOf(String(b.name ?? ''), b.input));
        else if (msg.type === 'user' && b.type === 'tool_result' && b.tool_use_id) this.inflight.delete(b.tool_use_id);
      }
    }
    if (this.held.length && !this.inflight.size && !this.busy) void this.flush();
  }

  /** 这个工具调用是被我们打断的 */
  wasCut(toolId: string) {
    return this.cut.has(toolId);
  }

  private async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const steps = [...this.inflight.values()];
    // 没有工具在跑（在想、在写）也先中断：只推消息的话，刚好这时开始跑的命令就再也打不断了
    if (this.held.some((h) => h.cut) && (steps.length || this.spoke)) {
      this.busy = true;
      const ids = [...this.inflight.keys()];
      for (const id of ids) this.cut.add(id);
      if (steps.length) this.d.cutting(this.held.map((h) => h.id), steps.find((s) => s.command) ?? steps[0]);
      let t: NodeJS.Timeout | undefined;
      await Promise.race([this.d.interrupt().catch(() => {}), new Promise((r) => (t = setTimeout(r, this.d.waitMs ?? INTERRUPT_WAIT_MS)))]);
      clearTimeout(t);
      if (ids.length) this.d.stopped?.(ids);
      this.busy = false;
    }
    for (const h of this.held.splice(0)) if (!this.d.push(h.id, cutText(h.text, steps))) this.d.lost(h.id);
  }

  dispose() {
    clearTimeout(this.timer);
    this.held = [];
  }
}
