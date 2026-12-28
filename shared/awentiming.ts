// Awen（秘书 / 判断轮）一轮的分段耗时：电脑端量好随 sup_done 交给 relay，relay 和自己量的（排队、派发）拼成一行日志。
// 只有时间和次数，不带提示词、回复、工具参数这些内容。

/** 一次工具调用的统计（按工具名合并） */
export interface AwenToolStat {
  name: string;
  /** 调了几次 */
  n: number;
  /** 合计耗时（毫秒，电脑端发给 relay 到收到回复） */
  ms: number;
  /** 其中失败几次 */
  fail?: number;
}

/** 电脑端这一轮的分段耗时（毫秒）。没量到的段不写 */
export interface AwenAgentTiming {
  /** claude：Claude Code（Agent SDK）/ codex / gemini */
  engine: 'claude' | 'codex' | 'gemini';
  /** 电脑端收到 sup_run 的时间（epoch 毫秒） */
  recvAt: number;
  /** 等只读核对空位（同时最多 3 个判断轮） */
  slotWaitMs?: number;
  /** 起了几次 CLI（账号切换、工具没加载上重开都算一次） */
  attempts?: number;
  /** 最后一次：调起 CLI 到收到 init（子进程启动 + 登录 + MCP 连接），毫秒 */
  initMs?: number;
  /** init 里 MCP 服务器的状态（例如 errand:connected） */
  mcp?: string;
  /** init 到第一条模型输出 */
  firstOutMs?: number;
  firstTextMs?: number;
  maxTextGapMs?: number;
  /** 模型调用次数（按 assistant 消息 id 算）和合计耗时（不含工具执行） */
  modelCalls?: number;
  modelMs?: number;
  /** 工具调用合计 */
  toolCalls?: number;
  toolMs?: number;
  tools?: AwenToolStat[];
  /** SDK result 里报的：总耗时、API 耗时、轮数 */
  sdkMs?: number;
  apiMs?: number;
  turns?: number;
  /** 电脑端收到到发回 sup_done 的总耗时 */
  totalMs: number;
  /** Gemini：用的是提前起好的 agy 进程（true）/ 现起的（false） */
  warm?: boolean;
  /** relay 说话说完了，这一批调用跑完就收工（没等 CLI 再调一次模型） */
  cut?: boolean;
  /** 真接着上一轮的会话（用的是增量输入） */
  continued?: boolean;
  /** 实际交给模型的输入字数（续聊时是增量那份） */
  inputChars?: number;
  /** Gemini CLI 各步原始值，与整轮 usage 分列，不能相加。 */
  steps?: { index: number; input: number; cached: number; output: number; thinking: number }[];
}

/** 毫秒写成人看的：850ms / 3.2s / 1m05s */
export function fmtMs(ms: number | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** 工具统计写成一段：read_task×2 0.4s, post_message 1.6s（按耗时从大到小，最多 8 个） */
export function fmtTools(tools: AwenToolStat[] | undefined): string {
  if (!tools?.length) return '';
  return [...tools]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 8)
    .map((t) => `${t.name}${t.n > 1 ? `×${t.n}` : ''} ${fmtMs(t.ms)}${t.fail ? ` 失败${t.fail}` : ''}`)
    .join(', ');
}

/** 收到的 timing 只留认得的字段（relay 不信电脑端发来的结构） */
export function cleanAgentTiming(x: unknown): AwenAgentTiming | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
  const engine = o.engine === 'codex' || o.engine === 'gemini' ? o.engine : 'claude';
  const totalMs = n(o.totalMs);
  const recvAt = n(o.recvAt);
  if (totalMs == null || recvAt == null) return undefined;
  const out: AwenAgentTiming = { engine, recvAt, totalMs };
  for (const k of ['slotWaitMs', 'attempts', 'initMs', 'firstOutMs', 'firstTextMs', 'maxTextGapMs', 'modelCalls', 'modelMs', 'toolCalls', 'toolMs', 'sdkMs', 'apiMs', 'turns', 'inputChars'] as const) {
    const v = n(o[k]);
    if (v != null) out[k] = v;
  }
  if (typeof o.mcp === 'string' && o.mcp) out.mcp = o.mcp.slice(0, 80);
  for (const k of ['warm', 'cut', 'continued'] as const) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  if (Array.isArray(o.steps)) {
    const steps = o.steps.slice(0, 100).flatMap(step => {
      if (!step || typeof step !== 'object') return [];
      const index = n(step.index);
      if (index == null) return [];
      return [{ index, input: n(step.input) ?? 0, cached: n(step.cached) ?? 0,
        output: n(step.output) ?? 0, thinking: n(step.thinking) ?? 0 }];
    });
    if (steps.length) out.steps = steps;
  }
  if (Array.isArray(o.tools)) {
    const tools = o.tools
      .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string')
      .slice(0, 40)
      .map((t) => ({ name: String(t.name).slice(0, 60), n: n(t.n) ?? 0, ms: n(t.ms) ?? 0, ...(n(t.fail) ? { fail: n(t.fail) } : {}) }));
    if (tools.length) out.tools = tools;
  }
  return out;
}
