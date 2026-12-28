/**
 * 秘书 / 负责 AI 每一轮的 errand 工具有没有真的加载上。
 *
 * 工具是进程内 MCP 服务器（createSdkMcpServer）提供的。Claude Code 启动时如果这个服务器没连上
 * （init 消息里 mcp_servers 的 errand 是 failed / pending），这一轮就是“没有任何 errand 工具”在跑：
 * 模型只能照系统提示里写的名字（send_to_worker、say、update_status…）去调，全部报
 * “No such tool available”，这一轮白跑，用户看到的是负责 AI 什么都没做。
 *
 * 所以在 init 时核对：工具没齐就关掉这次 query 重开（这时还没请求模型，不花钱），
 * 重试几次还不行就让这一轮明确失败（错误里写清楚是工具没加载上），不让模型盲调。
 */

import type { LeadToolFail } from '../../shared/protocol';

export const TOOL_PREFIX = 'mcp__errand__';
/** 一轮最多重开几次 query（含第一次） */
export const TOOLS_LOAD_TRIES = 3;
/** 每次重开前等多久（毫秒，第 n 次重开等 n 倍） */
export const TOOLS_LOAD_BACKOFF_MS = 1500;

type InitLike = { tools?: unknown; mcp_servers?: unknown };

/** init 消息里缺了哪些 errand 工具（返回不带前缀的名字；init 没带 tools 字段时按全缺算） */
export function missingTools(init: InitLike, expected: readonly string[]): string[] {
  const have = new Set(Array.isArray(init.tools) ? init.tools.filter((t): t is string => typeof t === 'string') : []);
  return expected.filter((name) => !have.has(TOOL_PREFIX + name));
}

/** init 消息里 errand 服务器的状态（connected / failed / pending…；没有就是 undefined） */
export function awenServerStatus(init: InitLike): string | undefined {
  if (!Array.isArray(init.mcp_servers)) return undefined;
  const s = init.mcp_servers.find((x) => x && typeof x === 'object' && (x as { name?: unknown }).name === 'errand') as { status?: unknown } | undefined;
  return typeof s?.status === 'string' ? s.status : undefined;
}

export class ToolsNotLoaded extends Error {
  constructor(
    readonly missing: string[],
    readonly status: string | undefined,
  ) {
    super(
      `Awen 工具没加载上（内置工具服务器${status ? `状态 ${status}` : '没有连上'}，缺 ${missing.length} 个：${missing.slice(0, 5).join('、')}${missing.length > 5 ? '…' : ''}），本轮没有执行`,
    );
  }
}

/** 核对 init：缺工具就抛 ToolsNotLoaded */
export function assertToolsLoaded(init: InitLike, expected: readonly string[]) {
  const missing = missingTools(init, expected);
  if (missing.length) throw new ToolsNotLoaded(missing, awenServerStatus(init));
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

/**
 * 跑一次 query（once 里在 init 时调 check 核对工具）；工具没加载上就等一下重开，最多 tries 次。
 * 中途丢了工具（ToolsLost）也一样重开。别的错误原样抛出；最后一次还是不行就抛 ToolsNotLoaded / ToolsLost。
 */
export async function runWithToolsLoaded<T>(
  expected: readonly string[],
  signal: AbortSignal,
  once: (check: (init: InitLike) => void) => Promise<T>,
  opts: { tries?: number; backoffMs?: number; onRetry?: (err: ToolsNotLoaded | ToolsLost, attempt: number) => void } = {},
): Promise<T> {
  const tries = Math.max(1, opts.tries ?? TOOLS_LOAD_TRIES);
  const backoff = opts.backoffMs ?? TOOLS_LOAD_BACKOFF_MS;
  for (let i = 1; ; i++) {
    try {
      return await once((init) => assertToolsLoaded(init, expected));
    } catch (err) {
      // 工具没加载上 / 中途丢了（ToolsLost 只在还没做过事时抛）：关掉重开
      if (!(err instanceof ToolsNotLoaded || err instanceof ToolsLost) || i >= tries || signal.aborted) throw err;
      opts.onRetry?.(err, i);
      await sleep(backoff * i, signal);
      signal.throwIfAborted();
    }
  }
}

/*
 * ── 轮次中途的工具失败（12-13 事项「星岛均衡」11:30 / 11:55 / 13:26 三轮）──
 * init 时工具都在（上面的核对没拦），但负责 AI 调 read_worker / list_workers / say / mark_done 全报“不可用”，
 * 这一轮还被记成成功（ok: true），事项停在“已停”没人发现；失败原文也没有落盘，事后查不了。
 * 所以每一轮都盯着流里的 tool_use / tool_result：
 *   - 每次 errand 工具失败都把原文写进电脑端日志（agent-error.log），以后能查；
 *   - “No such tool available”（工具丢了）：还没做过事就关掉重开（和 init 没加载上一样），做过事就停下来报 toolFail；
 *   - 和服务器之间的失败（超时 / 断开 / 这一轮已经结束）：照常跑完，最后在 sup_done 里带 toolFail，交给 relay 判断要不要重开、提醒用户。
 */

/**
 * 工具失败的种类：missing 模型手里没有这个工具；infra 发到服务器失败（超时 / 断开 / 轮次已结束）；business 服务器正常拒绝（参数不对等，不算故障）；
 * misnamed 模型用了不带前缀的简称（say、update_status…）去调，带前缀的真工具其实在（见下面 toolNamesNote）
 */
export type ToolFailKind = 'missing' | 'infra' | 'business' | 'misnamed';

const MISSING_RE = /No such tool available|is not a tool you can call|tool .{0,40}not (?:found|available)/i;
const INFRA_RE = /服务器响应超时|和服务器的连接断开了|这一轮已经结束|Connection closed|MCP error -32000|transport (?:closed|error)|SDK MCP server .{0,30}not found/i;

export function classifyToolError(text: string): ToolFailKind {
  if (MISSING_RE.test(text)) return 'missing';
  if (INFRA_RE.test(text)) return 'infra';
  return 'business';
}

/** 一轮里 errand 工具的故障汇总（报给 relay 的 sup_done.toolFail） */
export type ToolFailInfo = LeadToolFail;

/** 工具在轮次中途丢了（No such tool available）：和 ToolsNotLoaded 一样可以关掉重开 */
export class ToolsLost extends Error {
  constructor(
    readonly tool: string,
    readonly raw: string,
  ) {
    super(`Awen 工具在这一轮中途不可用了（${tool}：${raw.slice(0, 160)}）`);
  }
}

type Block = { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown };
type MsgLike = { type?: unknown; message?: { content?: unknown } };

/** tool_result 的内容转成文字 */
export function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n');
  return '';
}

const bare = (name: string) => (name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name);

/**
 * 盯一轮的消息流。observe 每条消息调一次；返回这条消息里新出现的故障（没有就是空数组）。
 * 只管 errand 工具：带 mcp__errand__ 前缀的、或者不带前缀但名字是 errand 工具的（模型照系统提示里的名字直接调）。
 */
export class ToolWatch {
  private names = new Map<string, string>();
  okCalls = 0;
  failures: { tool: string; kind: 'missing' | 'infra'; error: string }[] = [];
  /** 用简称调、报 No such tool 的次数（工具其实在，模型换带前缀的名字就能调通） */
  misnamed: { tool: string; error: string }[] = [];
  constructor(private expected: readonly string[]) {}

  private isAwen(name: string) {
    return name.startsWith(TOOL_PREFIX) || this.expected.includes(name);
  }

  observe(m: unknown): { tool: string; kind: ToolFailKind; error: string }[] {
    const msg = m as MsgLike;
    const content = msg?.message?.content;
    if (!Array.isArray(content)) return [];
    const out: { tool: string; kind: ToolFailKind; error: string }[] = [];
    for (const b of content as Block[]) {
      if (!b || typeof b !== 'object') continue;
      if (msg.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') this.names.set(b.id, b.name);
      if (msg.type !== 'user' || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
      const name = this.names.get(b.tool_use_id);
      const text = toolResultText(b.content);
      // 名字没记下（不该发生）时按报错内容判断：No such tool 一定是我们关心的
      if (name ? !this.isAwen(name) : !MISSING_RE.test(text)) continue;
      if (!b.is_error) {
        this.okCalls++;
        continue;
      }
      let kind = classifyToolError(text);
      const tool = bare(name ?? (text.match(/No such tool available:\s*([\w-]+)/)?.[1] ?? '?'));
      // 12-13「做 Awen 的下载页」：模型照系统提示里的简称调 say / update_status，带前缀的工具其实都在。
      // 这不是工具丢了：不能整轮关掉重开（重开还是会这么调），让模型看到报错后换带前缀的名字接着调
      if (kind === 'missing' && name && !name.startsWith(TOOL_PREFIX) && this.expected.includes(name)) kind = 'misnamed';
      if (kind === 'misnamed') this.misnamed.push({ tool, error: text.slice(0, 300) });
      else if (kind !== 'business') this.failures.push({ tool, kind, error: text.slice(0, 300) });
      out.push({ tool, kind, error: text });
    }
    return out;
  }

  /** 这一轮的故障汇总（没有故障就是 undefined） */
  /** 这一轮只有“用简称调”的失败、一次也没调通：模型一直没改过来 */
  onlyMisnamed(): boolean {
    return this.misnamed.length > 0 && this.okCalls === 0 && this.failures.length === 0;
  }

  /** 这一轮的故障汇总（没有故障就是 undefined）。用简称调错、后来调通了的不算故障；一次都没调通就按 missing 报 */
  summary(): ToolFailInfo | undefined {
    const first = this.failures.find((f) => f.kind === 'missing') ?? this.failures[0];
    if (first) return { kind: first.kind, tool: first.tool, error: first.error, failed: this.failures.length, okCalls: this.okCalls };
    if (!this.onlyMisnamed()) return undefined;
    const m = this.misnamed[0];
    return { kind: 'missing', tool: m.tool, error: `用简称调用（应为 ${TOOL_PREFIX}${m.tool}）：${m.error}`.slice(0, 300), failed: this.misnamed.length, okCalls: 0 };
  }
}

/**
 * 把文字里提到的 errand 工具简称（say、update_status、send_to_worker…）改成真实调用名（mcp__errand__say…）。
 *
 * 12-13 14:04–14:36 两台电脑 16 轮负责 AI 失败，报错全是 “No such tool available: update_status” 这种不带前缀的名字
 * （带前缀的完整名一次也没报过不存在）：模型照系统提示 / relay 报错里写的简称去调。所以发给 Claude 的系统提示和
 * relay 回的报错（“先 say(awaitUser) …”）里不再出现简称，模型看到的名字就是能调的名字。
 * 只换整词（前后不是字母、数字、下划线），已经带前缀的不会再加一遍。Codex 那条路工具名本来就不带前缀，不要用。
 */
export function withFullToolNames(text: string, names: readonly string[]): string {
  const list = [...new Set(names)].filter((n) => /^[A-Za-z][\w-]*$/.test(n)).sort((a, b) => b.length - a.length);
  if (!list.length || !text) return text;
  const re = new RegExp(`(?<![A-Za-z0-9_])(${list.join('|')})(?![A-Za-z0-9_])`, 'g');
  return text.replace(re, (n) => TOOL_PREFIX + n);
}

/**
 * 附在秘书 / 负责 AI 系统提示末尾：写清工具的真实调用名。
 * 系统提示里的工具名已经用 withFullToolNames 换成完整名；但输入（relay 写的说明、工人的回复）里还可能有简称，
 * 模型有时照简称调，报 “No such tool available”，然后整轮放弃（12-13 14:20–14:31 连续多轮）。
 */
export function toolNamesNote(names: readonly string[]): string {
  if (!names.length) return '';
  const ex = names.includes('say') ? 'say' : names[0];
  return `

## 工具的调用名（重要）
工具的真实调用名都带前缀 ${TOOL_PREFIX}，例如 ${ex} 要调 ${TOOL_PREFIX}${ex}。输入、工具结果里出现不带前缀的简称（${names.slice(0, 4).join('、')}…）时，指的就是带前缀的那个工具。
这一轮能用的工具（完整调用名）：${names.map((n) => TOOL_PREFIX + n).join('、')}。
万一报 “No such tool available”，多半是名字没带前缀：马上换成带前缀的完整名字重调，不要说工具不可用，也不要因此放弃这一轮。`;
}

/**
 * 发给 Claude 的系统提示：工具简称换成调用全名，末尾写清这一轮有哪些工具。
 * 没有工具的轮次（判断、验收、转述、回看规矩）原样发：那里出现的名字是要模型照抄的动作名，不是工具。
 * 12-22 判断轮的 restart_agent 被换成 mcp__errand__restart_agent，Awen 照着回、系统不认，重启就推给了用户。
 */
export function fullNameSystem(system: string, all: readonly string[], tools: readonly string[]): string {
  return tools.length ? withFullToolNames(system, all) + toolNamesNote(tools) : system;
}

/** 只读的工具：服务器响应超时时可以原样再调一次（不会重复做事） */
export const READ_ONLY_TOOLS = new Set(['list_workers', 'read_worker', 'check_commit', 'list_closed_tasks', 'list_tasks', 'read_task', 'read_chat', 'read_decisions']);

/** 只读工具调服务器：超时再试一次（别的错误、写操作不重试） */
export async function callWithRetry<T>(name: string, call: () => Promise<T>, tries = 2): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await call();
    } catch (err) {
      if (i >= tries || !READ_ONLY_TOOLS.has(name) || !/服务器响应超时/.test((err as Error).message)) throw err;
    }
  }
}
