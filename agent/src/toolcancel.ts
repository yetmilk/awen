// 工具调用被“冒充用户拒绝”地取消（2026-12-07 MyGame 工人读内存轮询结果、查 Unity 进程时遇到）：
// Claude Code 内部中断取消一次工具调用时（关机、轮次中断、恢复超时……各种内部原因），工具结果一律是固定的英文话术
//   “The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.”
// 工人照字面停下等用户，但用户既没拒绝也没点停止——Awen 不弹权限确认（bypassPermissions），自己的拦截（写目录、分支保护、
// Unity 排队）都写明原因，整机内存保护（memguard.ts）也不拦命令。用户真点停止时整轮直接结束，工人看不到这句话。
// 所以：工人在同一轮里还能看到这句话，就不是用户拒绝。这里负责：认出这句话、提示里讲清楚、工人因此停下时自动接着做一次。

/** Claude Code 取消工具调用时的固定话术（新旧两种）。只看开头，后面可能跟别的说明 */
const CANCEL_RE = /^\s*(?:<tool_use_error>)?\s*The user doesn't want to (?:take this action right now|proceed with this tool use)/i;

/** 工具结果是不是 Claude Code 的“用户不想执行，停下等用户”话术 */
export function isToolCancelText(output: unknown): boolean {
  return typeof output === 'string' && CANCEL_RE.test(output);
}

/** 写进工人系统提示：看到这句话时用户并没有停你 */
export const CANCEL_NOTE = `- 工具结果如果是 “The user doesn't want to take this action right now… wait for the user to tell you how to proceed”（或 “The user doesn't want to proceed with this tool use…”）：在这里这不是用户拒绝——用户看不到也点不了权限确认，用户真点停止时这一轮会直接结束，你根本看不到这句话。
  这是 Claude Code 内部中断取消工具调用时的固定话术。不要停下等用户：需要的话重试一次那条命令，按原计划继续；Awen 自己的规则拦命令时会写明原因（例如内存不足暂缓、稍后重试），照那个原因处理。
`;

/** 时间线上的提示（给用户看） */
export const CANCEL_NOTICE =
  '这条命令被 Claude Code 内部中断取消了，工具结果显示成“用户不想执行、停下等用户”，但你没有拒绝、也没点停止，Awen 也没有拦它（内存保护不拦命令）';

/** 工人因为这句话停下（之后没再调用工具、也没声明状态）时，自动发给它接着做的话 */
export const CANCEL_FOLLOWUP =
  '【系统】你上一条工具调用的结果是 “The user doesn\'t want to take this action right now… wait for the user…”，但这不是用户说的：用户没有拒绝，也没有点停止，Awen 也没有拦这条命令——这是 Claude Code 内部中断取消工具调用时的固定话术。' +
  '不要停下等用户：需要的话重跑那条命令，按原计划继续；做完照常用 report_status 声明状态（还在等某个条件就用 waiting 写清楚等什么）。';

/** 一轮里最多自动接着做几次（防止反复被取消时来回打转） */
export const CANCEL_MAX_FOLLOWUPS = 1;

/**
 * 跟踪一轮里的工具结果：最后一个工具结果是不是“冒充用户拒绝”的取消（Awen 自己没停这个会话）。
 * 之后又有别的工具结果（重试成功、report_status 声明了状态）就不算停在这上面了。
 */
export class CancelTracker {
  /** 这一轮出现过几次（只提示第一次，免得刷屏） */
  count = 0;
  /** 最后一个工具结果是取消话术 */
  stuck = false;

  /** 一个工具结果。返回 true 表示这是一次“冒充用户拒绝”的取消（要提示） */
  onToolResult(output: unknown, isError: boolean, abortedByAwen: boolean): boolean {
    const hit = isError && !abortedByAwen && isToolCancelText(output);
    this.stuck = hit;
    if (hit) this.count++;
    return hit;
  }
}

/** Awen 自己的规则拦下一条命令时的说法：写明是谁拦的、为什么，不能被当成“用户拒绝 / 停下等用户” */
export function awenDenyReason(reason: string): string {
  const r = reason.trim().replace(/[。.]$/, '');
  return `Awen 的自动规则拦下了这条命令（不是用户拒绝，用户没有让你停下，不用停下等用户）：${r}。`;
}
