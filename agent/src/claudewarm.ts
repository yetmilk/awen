// Awen 用 Claude 型号时的通话热备 / 保活进程池（与 agywarm.ts、codexwarm.ts 平权）。
// 原理：
// - Claude Agent SDK 的 query({ prompt: AsyncIterable<SDKUserMessage>, options }) 会在收到第一条用户消息之前就 spawn Claude Code CLI
//   并完成 MCP 初始化（消除每次 2~6 秒现起进程开销）。
// - 通话开启时（sup_warm）提前拉起一个热进程待命；用户说完话直接把消息推进输入流，毫秒级开始推理。
// - 开启 includePartialMessages: true，实时监听 text_delta 与 post_message 的 input_json_delta，尽早流式推送首句给前端播报。
// - 通话期间同一进程跑完一轮（收到 result）后不退出，继续活着等下一句（配合 relay 的 delta 增量输入实现 0ms 启动 + 上下文续聊）；
//   挂断或保活 TTL 到期后自动关闭释放内存。
import { createSdkMcpServer, query, tool, type Query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { EffortLevel } from '../../shared/effort';
import type { SupTool } from '../../shared/protocol';
import { sumUsage, tokenUsage } from './workguard';
import { ToolWatch, toolNamesNote, withFullToolNames, type ToolFailInfo } from './suptools';
import { BatchEnd } from './roundend';
import { nativeSearch } from './awenhands';
import { mcpContent, type ToolResult } from './leadcodex';
import type { RoundTimer } from './roundtiming';

export interface ClaudeWarmTool {
  name: SupTool;
  desc: string;
  schema: Record<string, z.ZodTypeAny>;
}

export interface ClaudeWarmSpec {
  cwd: string;
  claudePath?: string;
  model: string;
  effort?: EffortLevel;
  system: string;
  accountId: string;
  env: NodeJS.ProcessEnv | undefined;
  tools: ClaudeWarmTool[];
  allToolNames: string[];
}

export interface ClaudeWarmRun {
  /** 第一轮用全量 prompt，续聊轮用增量 prompt */
  fullPrompt: string | AsyncIterable<SDKUserMessage>;
  deltaPrompt?: string;
  /** 本轮的工具调用处理器 */
  invoke: (name: SupTool, args: Record<string, unknown>) => Promise<ToolResult>;
  timer?: RoundTimer;
  end?: BatchEnd;
  signal: AbortSignal;
  /** 用了自带的联网搜索 */
  onSearch?: (query: string) => void;
  /** 实时文本增量（用于语音通话流式首句播报） */
  onTextDelta?: (delta: string) => void;
  /** post_message 工具参数的 JSON 增量 */
  onPostMsgJsonDelta?: (jsonDelta: string) => void;
  /** 通话结束后是否保持进程存活给下一轮续聊 */
  keepAlive?: boolean;
  /** 打断/取消时是否尝试用 q.interrupt() 保留热进程与续聊会话 */
  shouldKeepOnAbort?: () => boolean;
}

export interface ClaudeWarmResult {
  ok: boolean;
  text?: string;
  error?: string;
  model?: string;
  costUsd?: number;
  usage?: ReturnType<typeof tokenUsage>;
  toolFail?: ToolFailInfo;
  /** 会话 id（用于下一轮续聊） */
  session?: string;
  /** 是否接着上一轮同一个进程续聊 */
  continued?: boolean;
  /** 是否命中热进程 */
  warm: boolean;
  /** 没产出任何内容就失败（可安全退回冷启动） */
  retryCold?: boolean;
  cut?: boolean;
  canceled?: boolean;
  /** 本轮结束后热进程与会话是否仍保持存活 */
  kept?: boolean;
  inputChars?: number;
}

/** 简单的异步推拉队列，用于向 Claude Agent SDK 持续喂入多轮用户消息 */
class AsyncQueue<T> implements AsyncIterable<T> {
  private buf: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;

  push(item: T) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.buf.push(item);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as unknown as T, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.buf.length) return Promise.resolve({ value: this.buf.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as unknown as T, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

export function claudeWarmKey(s: ClaudeWarmSpec): string {
  const tools = s.tools.map((t) => `${t.name}:${Object.keys(t.schema).join(',')}`).join(';');
  return [s.model, s.accountId, s.effort ?? '', s.claudePath ?? '', s.system.length, tools].join('#');
}

/** 单个预热/保活的 Claude Code 子进程（支持多轮持续输入） */
export class ClaudeWarmProc {
  readonly bornAt = Date.now();
  private queue = new AsyncQueue<SDKUserMessage>();
  private abort = new AbortController();
  private q: Query;
  private iter: AsyncIterator<SDKMessage>;
  private handler?: (name: SupTool, args: Record<string, unknown>) => Promise<ToolResult>;
  private busy = false;
  private dead = false;
  private _sessionId?: string;
  private _turns = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(readonly spec: ClaudeWarmSpec, readonly key: string) {
    const sys = withFullToolNames(spec.system, spec.allToolNames) + toolNamesNote(spec.tools.map((t) => t.name));
    const mcp = createSdkMcpServer({
      name: 'errand',
      version: '1.0.0',
      alwaysLoad: true,
      tools: spec.tools.map((t) =>
        tool(t.name, withFullToolNames(t.desc, spec.allToolNames), t.schema, async (args: Record<string, unknown>) => {
          if (!this.handler) return { content: [{ type: 'text' as const, text: '这一轮还没开始' }], isError: true };
          const r = await this.handler(t.name, args);
          const text = r.isError ? withFullToolNames(r.text, spec.allToolNames) : r.text;
          return { content: mcpContent({ ...r, text }), ...(r.isError ? { isError: true } : {}) };
        }),
      ),
    });
    this.q = query({
      prompt: this.queue,
      options: {
        cwd: spec.cwd,
        env: spec.env,
        abortController: this.abort,
        model: spec.model,
        ...(spec.effort ? { effort: spec.effort } : {}),
        systemPrompt: sys,
        tools: nativeSearch(spec.tools) ? ['WebSearch'] : [],
        mcpServers: { errand: mcp },
        strictMcpConfig: true,
        allowedTools: [...spec.tools.map((t) => `mcp__errand__${t.name}`), ...(nativeSearch(spec.tools) ? ['WebSearch'] : [])],
        permissionMode: 'dontAsk',
        settingSources: [],
        persistSession: false,
        includePartialMessages: true,
        maxTurns: 30,
        pathToClaudeCodeExecutable: spec.claudePath,
      },
    });
    this.iter = this.q[Symbol.asyncIterator]();
  }

  get alive(): boolean {
    return !this.dead && !this.busy;
  }

  get isBusy(): boolean {
    return !this.dead && this.busy;
  }

  get sessionId(): string | undefined {
    return this._sessionId;
  }

  /** 对 relay 上报的稳定会话 ID（优先用 SDK 返回的 session_id，兜底使用进程唯一 ID 确保首轮不丢会话） */
  get convId(): string {
    return this._sessionId || `claude-warm-${this.bornAt}`;
  }

  get turns(): number {
    return this._turns;
  }

  waitIdle(timeoutMs = 3500): Promise<boolean> {
    if (this.dead) return Promise.resolve(false);
    if (!this.busy) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(!this.dead && !this.busy);
      };
      const timer = setTimeout(() => {
        const i = this.idleWaiters.indexOf(done);
        if (i >= 0) this.idleWaiters.splice(i, 1);
        resolve(!this.dead && !this.busy);
      }, timeoutMs);
      timer.unref?.();
      this.idleWaiters.push(done);
    });
  }

  private notifyIdle() {
    for (const fn of this.idleWaiters.splice(0)) fn();
  }

  /** 在这个热进程上跑一轮（第一轮用全量，后续同进程直接续聊用增量） */
  async run(o: ClaudeWarmRun): Promise<ClaudeWarmResult> {
    if (this.dead || this.busy) return { ok: false, warm: true, retryCold: true, error: '热进程不可用' };
    this.busy = true;
    this.handler = o.invoke;
    const continued = this._turns > 0 && typeof o.deltaPrompt === 'string';
    const expected = this.spec.tools.map((t) => t.name);
    const watch = new ToolWatch(expected);
    let text = '';
    let usedModel: string | undefined;
    let sawAny = false;
    let pushed = false;
    let cut = false;
    let softInterrupted = false;
    let interruptTimer: NodeJS.Timeout | undefined;
    const usageById = new Map<string, unknown>();
    let lastMsgId: string | undefined;
    const activeToolBlocks = new Map<number, string>();

    const triggerInterrupt = () => {
      if (this.dead) return;
      void this.q.interrupt().catch(() => this.dispose());
      if (!interruptTimer) {
        interruptTimer = setTimeout(() => {
          this.dispose();
        }, 3500);
        interruptTimer.unref?.();
      }
    };

    const onAbort = () => {
      if (o.keepAlive && o.shouldKeepOnAbort?.() && pushed && !this.dead) {
        softInterrupted = true;
        triggerInterrupt();
      } else {
        this.dispose();
      }
    };
    if (o.signal.aborted) {
      this.busy = false;
      this.handler = undefined;
      this.notifyIdle();
      return { ok: false, warm: true, error: '已停止' };
    }
    o.signal.addEventListener('abort', onAbort, { once: true });

    if (o.end) {
      o.end.bindEnd(() => {
        if (cut || softInterrupted || this.dead) return;
        cut = true;
        if (o.keepAlive) {
          // 保活模式用 q.interrupt() 立刻早停当轮推理，不销毁热进程与续聊会话
          triggerInterrupt();
        } else {
          this.dispose();
        }
      });
    }

    let inputChars = 0;
    try {
      o.timer?.spawned();
      const sid = this._sessionId ?? '';
      if (continued) {
        inputChars = o.deltaPrompt!.length;
        this.queue.push({ type: 'user', message: { role: 'user', content: o.deltaPrompt! }, parent_tool_use_id: null, session_id: sid });
      } else if (typeof o.fullPrompt === 'string') {
        inputChars = o.fullPrompt.length;
        this.queue.push({ type: 'user', message: { role: 'user', content: o.fullPrompt }, parent_tool_use_id: null, session_id: sid });
      } else {
        for await (const msg of o.fullPrompt) {
          this.queue.push({ ...msg, session_id: sid });
        }
      }
      pushed = true;

      while (!this.dead) {
        const step = await this.iter.next();
        if (step.done) {
          this.dead = true;
          break;
        }
        const m = step.value;
        if (typeof (m as { session_id?: unknown }).session_id === 'string' && (m as { session_id: string }).session_id) {
          this._sessionId = (m as { session_id: string }).session_id;
        }
        if (!softInterrupted && !cut) o.signal.throwIfAborted();
        o.timer?.observe(m as any);

        if (m.type === 'stream_event' && !m.parent_tool_use_id) {
          if (cut || softInterrupted) continue;
          const ev = (m as any).event;
          if (ev?.type === 'content_block_start') {
            const blk = ev.content_block;
            if (blk?.type === 'tool_use' && typeof blk.name === 'string') {
              activeToolBlocks.set(Number(ev.index), blk.name);
            }
          } else if (ev?.type === 'content_block_delta') {
            const d = ev.delta;
            if (d?.type === 'text_delta' && typeof d.text === 'string' && d.text) {
              sawAny = true;
              o.onTextDelta?.(d.text);
            } else if (d?.type === 'input_json_delta' && typeof d.partial_json === 'string' && d.partial_json) {
              const tname = activeToolBlocks.get(Number(ev.index)) ?? '';
              if (tname === 'post_message' || tname.endsWith('__post_message')) {
                sawAny = true;
                o.onPostMsgJsonDelta?.(d.partial_json);
              }
            }
          } else if (ev?.type === 'content_block_stop') {
            activeToolBlocks.delete(Number(ev.index));
          }
          continue;
        }

        if (!cut && !softInterrupted) {
          for (const f of watch.observe(m as any)) {
            if (f.kind !== 'missing') continue;
            this.dispose();
            if (!sawAny) return { ok: false, warm: true, retryCold: true, error: f.error };
            return { ok: false, warm: true, model: usedModel, usage: sumUsage(usageById.values()), error: `Awen 工具在这一轮中途不可用了（${f.tool}：${f.error.slice(0, 160)}）`, toolFail: watch.summary() };
          }
        }

        if (m.type === 'system' && m.subtype === 'init') {
          usedModel = m.model;
          if (m.session_id) this._sessionId = m.session_id;
          const loaded = new Set(Array.isArray(m.tools) ? m.tools : []);
          const missing = expected.filter((n) => !loaded.has(`mcp__errand__${n}`));
          if (missing.length) {
            this.dispose();
            return { ok: false, warm: true, retryCold: true, error: `工具没加载上：${missing.join('、')}` };
          }
        }

        if (m.type === 'assistant' && !m.parent_tool_use_id) {
          sawAny = true;
          const id = (m.message as { id?: string }).id;
          if (id !== lastMsgId) o.end?.newOutput();
          lastMsgId = id;
          if (id && (m.message as { usage?: unknown }).usage) usageById.set(id, (m.message as { usage?: unknown }).usage);
          for (const b of m.message.content) if (b.type === 'tool_use') {
            o.end?.started(b.id);
            if (b.name === 'WebSearch') o.onSearch?.(String((b.input as { query?: unknown })?.query ?? ''));
          }
          const t = m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
          if (t && !cut && !softInterrupted) text = t;
        }

        if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message.content)) {
          for (const b of m.message.content as { type?: string; tool_use_id?: string }[]) {
            if (b?.type === 'tool_result' && b.tool_use_id) o.end?.done(b.tool_use_id);
          }
        }

        if (m.type === 'result') {
          if (interruptTimer) {
            clearTimeout(interruptTimer);
            interruptTimer = undefined;
          }
          if (m.session_id) this._sessionId = m.session_id;
          this._turns++;
          const info = { model: usedModel, costUsd: m.total_cost_usd, usage: tokenUsage(m.usage), warm: true, continued, session: this.convId, inputChars };
          const toolFail = watch.summary();
          const tf = toolFail ? { toolFail } : {};
          if (cut) {
            const kept = !!o.keepAlive && !this.dead;
            if (!kept) this.dispose();
            return { ...info, ...tf, ok: true, cut: true, kept, text: '' };
          }
          if (softInterrupted) {
            const kept = !!o.keepAlive && !this.dead;
            if (!kept) this.dispose();
            return { ...info, ...tf, ok: false, canceled: true, kept, error: '已停止' };
          }
          if (watch.onlyMisnamed() && !sawAny) {
            this.dispose();
            return { ok: false, warm: true, retryCold: true, error: watch.misnamed[0]?.error ?? '工具名不对' };
          }
          if (m.subtype !== 'success') {
            this.dispose();
            return { ...info, ...tf, ok: false, error: `异常结束（${m.subtype}）`, retryCold: !sawAny };
          }
          if (m.is_error) {
            this.dispose();
            return { ...info, ...tf, ok: false, error: String(m.result || '出错'), retryCold: !sawAny };
          }
          const kept = !!o.keepAlive && !this.dead;
          if (!kept) this.dispose();
          return { ...info, ...tf, ok: true, kept, text: (m.result?.trim() || text).slice(0, 4000) };
        }
      }

      if (cut) {
        return { ok: true, warm: true, cut: true, kept: false, continued, model: usedModel, text: '', usage: sumUsage(usageById.values()), session: this.convId, inputChars, ...(watch.summary() ? { toolFail: watch.summary() } : {}) };
      }
      this.dispose();
      return { ok: false, warm: true, usage: sumUsage(usageById.values()), retryCold: !sawAny && !softInterrupted, canceled: softInterrupted || o.signal.aborted, error: softInterrupted || o.signal.aborted ? '已停止' : 'Claude 热进程已退出' };
    } catch (err) {
      if (cut) {
        return { ok: true, warm: true, cut: true, kept: false, continued, model: usedModel, text: '', usage: sumUsage(usageById.values()), session: this.convId, inputChars };
      }
      this.dispose();
      return { ok: false, warm: true, usage: sumUsage(usageById.values()), canceled: softInterrupted || o.signal.aborted, retryCold: !sawAny && !o.signal.aborted, error: o.signal.aborted ? '已停止' : (err as Error).message || String(err) };
    } finally {
      if (interruptTimer) clearTimeout(interruptTimer);
      o.signal.removeEventListener('abort', onAbort);
      o.end?.bindEnd(undefined);
      this.handler = undefined;
      this.busy = false;
      this.notifyIdle();
    }
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    this.queue.close();
    try {
      this.abort.abort();
    } catch {}
    try {
      this.q.close();
    } catch {}
    this.notifyIdle();
  }
}

/** Claude 通话热备 / 保活池（最多保活 1 个热进程，挂断或超时自动释放） */
export class ClaudeWarmPool {
  private proc?: ClaudeWarmProc;
  private ttlTimer?: NodeJS.Timeout;
  private maxAgeMs = 15 * 60_000;

  warm(spec: ClaudeWarmSpec, ttlMs = 90_000): void {
    const key = claudeWarmKey(spec);
    if (this.proc?.isBusy || (this.proc?.key === key && this.proc.alive && Date.now() - this.proc.bornAt < this.maxAgeMs)) {
      this.armTtl(ttlMs);
      return;
    }
    this.drop();
    this.armTtl(ttlMs);
    try {
      this.proc = new ClaudeWarmProc(spec, key);
      console.log(`[claudewarm] 已预热 Claude 通话进程（${spec.model}）`);
    } catch (err) {
      console.warn(`[claudewarm] 预热失败：${(err as Error).message}`);
    }
  }

  acquire(spec: ClaudeWarmSpec, wantConv?: string): ClaudeWarmProc | undefined {
    const key = claudeWarmKey(spec);
    const p = this.proc;
    if (!p || p.key !== key || !p.alive || Date.now() - p.bornAt >= this.maxAgeMs) return undefined;
    if (p.turns > 0 && wantConv && p.convId !== wantConv && p.sessionId !== wantConv) return undefined;
    if (p.turns > 0 && !wantConv) return undefined;
    return p;
  }

  async acquireWait(spec: ClaudeWarmSpec, wantConv?: string, waitMs = 3500): Promise<ClaudeWarmProc | undefined> {
    const key = claudeWarmKey(spec);
    const p = this.proc;
    if (p && p.key === key && p.isBusy && Date.now() - p.bornAt < this.maxAgeMs) {
      await p.waitIdle(waitMs);
    }
    return this.acquire(spec, wantConv);
  }

  replenish(spec: ClaudeWarmSpec, ttlMs = 90_000): void {
    if (this.proc && (this.proc.alive || this.proc.isBusy)) {
      this.armTtl(ttlMs);
      return;
    }
    this.warm(spec, ttlMs);
  }

  drop(): void {
    clearTimeout(this.ttlTimer);
    this.ttlTimer = undefined;
    if (this.proc) {
      this.proc.dispose();
      this.proc = undefined;
    }
  }

  get hasWarm(): boolean {
    return !!this.proc?.alive;
  }

  // 保活超时或通话结束只回收空闲进程。打断走单独的 sup_stop，断线仍强制 drop。
  releaseIdle(): void {
    if (this.proc?.isBusy) this.armTtl(10_000);
    else this.drop();
  }

  private armTtl(ttlMs: number): void {
    clearTimeout(this.ttlTimer);
    const ms = Math.max(10_000, Math.min(600_000, ttlMs));
    this.ttlTimer = setTimeout(() => this.releaseIdle(), ms);
    this.ttlTimer.unref?.();
  }
}
