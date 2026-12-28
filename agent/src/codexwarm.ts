// Awen 用 Codex（OpenAI）型号时的通话热备 / 保活进程池（与 claudewarm.ts、agywarm.ts 平权）。
// 原理：
// - 利用 codex app-server（stdio JSON-RPC）+ 只读沙箱 + 本地持久化 MCP 工具桥，在进入通话时（sup_warm）提前完成
//   initialize + initialized +（若用 API Key 则 login）+ thread/start，消除每次 ~3.6 秒的进程冷启动与 MCP 握手开销。
// - 用户说完话直接发 turn/start，实时监听 item/agentMessage/delta 推送流式首句；turn/completed 后进程与 threadId 继续保活，
//   通话下一句直接发增量输入（continued: true）。
// - 若热进程异常或当前版本 codex 不支持 app-server，返回 retryCold: true 退回 leadcodex.ts（codex exec）。
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { codexEffort, type EffortLevel } from '../../shared/effort';
import type { AgentConfig } from './config';
import { findCodex, type CodexCmd } from './codex';
import { nativeSearch } from './awenhands';
import { codexRunEnv, openAiAuth } from './providers';
import { LEAD_MCP_SRC, codexNetFail, codexToolsNote, startBridge, type BridgeTool, type LeadCodexResult, type ToolResult } from './leadcodex';
import { BatchEnd } from './roundend';
import { tokenUsage } from './workguard';
import { asNode } from './nodeenv';

export interface CodexWarmSpec {
  cfg: AgentConfig;
  cwd: string;
  model: string;
  effort?: EffortLevel;
  subscriptionOnly?: boolean;
  system: string;
  tools: BridgeTool[];
  cmd?: CodexCmd;
}

export interface CodexWarmRun {
  fullPrompt: string;
  deltaPrompt?: string;
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  signal: AbortSignal;
  /** 用了自带的联网搜索 */
  onSearch?: (query: string) => void;
  end?: BatchEnd;
  onTextDelta?: (delta: string) => void;
  keepAlive?: boolean;
  /** 打断/取消时是否用 turn/interrupt 保留热进程与 threadId */
  shouldKeepOnAbort?: () => boolean;
}

export interface CodexWarmResult extends LeadCodexResult {
  warm: boolean;
  session?: string;
  continued?: boolean;
  retryCold?: boolean;
  cut?: boolean;
  canceled?: boolean;
  kept?: boolean;
  inputChars?: number;
}

const tomlStr = (s: string) => JSON.stringify(s);

export function codexWarmKey(s: CodexWarmSpec): string {
  const tools = s.tools.map((t) => `${t.name}:${Object.keys(t.schema).join(',')}`).join(';');
  return [s.model, s.effort ?? '', s.subscriptionOnly ? 'sub' : '', s.system.length, tools].join('#');
}

function appServerConfigArgs(o: { model: string; effort?: EffortLevel; mcp: string; bridge: { url: string; token: string }; tools: BridgeTool[]; apiKey?: string }): string[] {
  const args = [
    'app-server',
    '-c', `model=${tomlStr(o.model)}`,
    '-c', 'sandbox_mode="read-only"',
    '-c', 'approval_policy="never"',
    '-c', 'features.apps=false',
    '-c', 'features.hooks=false',
    '-c', 'features.shell_tool=false',
    '-c', 'features.unified_exec=false',
    '-c', `mcp_servers.errand.command=${tomlStr(process.execPath)}`,
    '-c', `mcp_servers.errand.args=[${tomlStr(o.mcp)}]`,
    ...Object.entries(asNode()).flatMap(([k, v]) => ['-c', `mcp_servers.errand.env.${k}=${tomlStr(v)}`]),
    '-c', `mcp_servers.errand.env.ERRAND_LEAD_URL=${tomlStr(o.bridge.url)}`,
    '-c', `mcp_servers.errand.env.ERRAND_LEAD_TOKEN=${tomlStr(o.bridge.token)}`,
    '-c', 'mcp_servers.errand.tool_timeout_sec=120',
    '-c', 'mcp_servers.errand.startup_timeout_sec=20',
  ];
  args.push('-c', `web_search="${nativeSearch(o.tools) ? 'live' : 'disabled'}"`);
  if (o.apiKey) args.push('-c', 'cli_auth_credentials_store="ephemeral"');
  if (o.effort) args.push('-c', `model_reasoning_effort=${tomlStr(codexEffort(o.effort))}`);
  for (const { name } of o.tools) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error(`无效的 Awen 工具名：${name}`);
    args.push('-c', `mcp_servers.errand.tools.${name}.approval_mode="approve"`);
  }
  return args;
}

/** 单个预热/保活的 codex app-server 进程（已完成 initialize + thread/start） */
export class CodexWarmProc {
  readonly bornAt = Date.now();
  readonly tmp: string;
  private child?: ChildProcess;
  private bridge?: Awaited<ReturnType<typeof startBridge>>;
  private handler?: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  private _threadId = '';
  private _turns = 0;
  private dead = false;
  private busy = false;
  private idleWaiters: (() => void)[] = [];
  private tail = '';
  private onNotify?: (method: string, params: any) => void;
  private ready: Promise<void>;

  private constructor(readonly spec: CodexWarmSpec, readonly key: string) {
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-codex-warm-'));
    this.ready = this.boot();
  }

  static start(spec: CodexWarmSpec, key: string): CodexWarmProc {
    return new CodexWarmProc(spec, key);
  }

  get alive(): boolean {
    return !this.dead && !this.busy;
  }

  get isBusy(): boolean {
    return !this.dead && this.busy;
  }

  get threadId(): string {
    return this._threadId;
  }

  get turns(): number {
    return this._turns;
  }

  waitReady(): Promise<void> {
    return this.ready;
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

  private write(obj: object) {
    if (!this.dead && this.child?.stdin?.writable) this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  private req(method: string, params: object, timeoutMs = 45_000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error('Codex 热进程已关闭'));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Codex ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.write({ id, method, params });
    });
  }

  private async boot(): Promise<void> {
    const cmd = this.spec.cmd ?? findCodex(this.spec.cfg);
    if (!cmd) throw new Error('没装 Codex');
    const auth = openAiAuth(this.spec.cfg);
    if (!this.spec.cmd && !auth.chatgpt && !auth.apiKey) throw new Error('Codex 没登录');

    this.bridge = await startBridge(this.spec.tools, (name, args) =>
      this.handler ? this.handler(name, args) : Promise.resolve({ text: '这一轮还没开始', isError: true }),
    );
    const mcp = path.join(this.tmp, 'lead-mcp.mjs');
    fs.writeFileSync(mcp, LEAD_MCP_SRC);

    const env = codexRunEnv(this.spec.cfg, auth, this.spec.subscriptionOnly);
    const args = appServerConfigArgs({
      model: this.spec.model,
      effort: this.spec.effort,
      mcp,
      bridge: this.bridge,
      tools: this.spec.tools,
      apiKey: auth.apiKey,
    });
    const child = spawn(cmd.cmd, [...cmd.pre, ...args], { cwd: this.spec.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.stdin!.on('error', () => {});
    child.stderr!.setEncoding('utf8').on('data', (d: string) => (this.tail = (this.tail + d).slice(-1000)));
    child.once('error', (e) => this.failAll(e));
    child.once('close', () => this.failAll(new Error(this.tail.trim() || 'Codex 热进程退出')));

    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (this.dead) return;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.id != null && m.method) {
        this.write({ id: m.id, error: { code: -32601, message: 'Unsupported client request' } });
        return;
      }
      if (m.id != null) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(String(m.error.message || 'Codex 请求失败')));
        else p.resolve(m.result);
        return;
      }
      if (m.method) this.onNotify?.(m.method, m.params);
    });

    await this.req('initialize', { clientInfo: { name: 'awen', title: 'Awen', version: '1.0.0' } });
    this.write({ method: 'initialized' });
    if (auth.apiKey) await this.req('account/login/start', { type: 'apiKey', apiKey: auth.apiKey });
    const th = await this.req('thread/start', {
      cwd: this.spec.cwd,
      model: this.spec.model,
      approvalPolicy: 'never',
      sandbox: 'read-only',
    });
    this._threadId = String(th?.thread?.id ?? '');
    if (!this._threadId) throw new Error('Codex 没有返回 threadId');
  }

  private failAll(err: Error) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.onNotify?.('__closed', { error: err.message });
    this.notifyIdle();
    void this.bridge?.close().catch(() => {});
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }

  async run(o: CodexWarmRun): Promise<CodexWarmResult> {
    if (this.dead || this.busy) return { ok: false, warm: true, retryCold: true, error: 'Codex 热进程不可用' };
    this.busy = true;
    let callSeq = 0;
    this.handler = async (name, args) => {
      const tag = `mcp-${++callSeq}`;
      o.end?.started(tag);
      try {
        return await o.call(name, args);
      } finally {
        o.end?.done(tag);
      }
    };
    let sawOutput = false;
    let lastText = '';
    let turnId = '';
    let cut = false;
    let softInterrupted = false;
    let interruptTimer: NodeJS.Timeout | undefined;
    const continued = this._turns > 0 && typeof o.deltaPrompt === 'string';
    const textInput = continued ? o.deltaPrompt! : `${this.spec.system}${codexToolsNote(this.spec.tools)}\n\n---\n\n${o.fullPrompt}`;
    const inputChars = textInput.length;

    const triggerTurnInterrupt = () => {
      if (!turnId || this.dead) return;
      void this.req('turn/interrupt', { threadId: this._threadId, turnId }, 3000).catch(() => {});
      if (!interruptTimer) {
        interruptTimer = setTimeout(() => {
          this.dispose();
        }, 3500);
        interruptTimer.unref?.();
      }
    };

    const onAbort = () => {
      if (o.keepAlive && o.shouldKeepOnAbort?.() && !this.dead) {
        softInterrupted = true;
        triggerTurnInterrupt();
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

    try {
      await this.ready;
      // 进程刚起好、还没提交就被打断：不带会话 id 交回，进程留给下一句
      if (softInterrupted) return { ok: false, warm: true, canceled: true, kept: true, model: this.spec.model, error: '已停止' };
      let previousTotal = -1;
      const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };

      o.end?.bindEnd(() => {
        if (cut || softInterrupted || this.dead) return;
        cut = true;
        if (o.keepAlive && turnId) {
          triggerTurnInterrupt();
        } else {
          this.dispose();
        }
      });

      // turn/start 的回执可能和首批通知同一个数据包到达。等拿到轮次 ID 再核对，避免丢用量或结束信号。
      const early: [string, unknown][] = [];
      const doneP = new Promise<{ ok: boolean; status?: string; error?: string }>((resolve) => {
        this.onNotify = (method, p) => {
          if (method === '__closed') return resolve({ ok: false, error: p?.error || 'Codex 热进程退出' });
          if (!turnId) {
            if (early.length < 128 && (p?.turnId || p?.turn?.id)) early.push([method, p]);
            return;
          }
          if ((p?.threadId && p.threadId !== this._threadId) || (p?.turnId && p.turnId !== turnId)) return;
          if (method === 'item/started' && p?.item?.type === 'mcpToolCall') {
            o.end?.started(String(p.item.id ?? 'mcp'));
          } else if (method === 'item/completed' && p?.item?.type === 'mcpToolCall') {
            o.end?.done(String(p.item.id ?? 'mcp'));
          } else if (method === 'item/completed' && p?.item?.type === 'webSearch') {
            o.onSearch?.(String(p.item.query ?? ''));
          } else if (method === 'item/started' && p?.item?.type === 'agentMessage') {
            o.end?.newOutput();
          } else if (method === 'item/agentMessage/delta' && typeof p?.delta === 'string' && p.delta) {
            if (!cut && !softInterrupted) {
              sawOutput = true;
              o.onTextDelta?.(p.delta);
            }
          } else if (method === 'item/completed' && p?.item?.type === 'agentMessage' && typeof p.item.text === 'string' && p.item.text.trim()) {
            if (!cut && !softInterrupted) {
              sawOutput = true;
              lastText = p.item.text.trim();
            }
          } else if (method === 'thread/tokenUsage/updated') {
            const { total, last } = p?.tokenUsage ?? {};
            if (!last || !total || total.totalTokens === previousTotal) return;
            previousTotal = total.totalTokens;
            usage.input_tokens += last.inputTokens ?? 0;
            usage.cached_input_tokens += last.cachedInputTokens ?? 0;
            usage.output_tokens += last.outputTokens ?? 0;
          } else if (method === 'turn/completed' && p?.turn?.id === turnId) {
            resolve(
              p.turn.status === 'completed'
                ? { ok: true, status: p.turn.status }
                : { ok: false, status: p.turn.status, error: String(p.turn.error?.message || 'Codex 本轮未完成') },
            );
          }
        };
      });

      const started = await this.req('turn/start', {
        threadId: this._threadId,
        input: [{ type: 'text', text: textInput }],
      });
      turnId = String(started?.turn?.id ?? '');
      if (!turnId) throw new Error('Codex 没有返回轮次');
      for (const [method, params] of early) this.onNotify?.(method, params);
      early.length = 0;
      // 如果在 turn/start 返回前已触发早停或取消，立刻补发 turn/interrupt
      if (cut || softInterrupted) triggerTurnInterrupt();

      const res = await doneP;
      if (interruptTimer) {
        clearTimeout(interruptTimer);
        interruptTimer = undefined;
      }
      const usedUsage = usage.input_tokens || usage.output_tokens ? tokenUsage(usage) : undefined;
      if (cut) {
        this._turns++;
        const kept = !!o.keepAlive && !this.dead;
        if (!kept) this.dispose();
        return {
          ok: true,
          warm: true,
          cut: true,
          kept,
          continued,
          session: this._threadId,
          model: this.spec.model,
          text: '',
          usage: usedUsage,
          inputChars,
        };
      }
      if (softInterrupted || o.signal.aborted) {
        this._turns++;
        const kept = !!o.keepAlive && !this.dead;
        if (!kept) this.dispose();
        return {
          ok: false,
          warm: true,
          canceled: true,
          kept,
          continued,
          session: this._threadId,
          model: this.spec.model,
          error: '已停止',
          usage: usedUsage,
          inputChars,
        };
      }
      if (res.ok) {
        this._turns++;
        const kept = !!o.keepAlive && !this.dead;
        if (!kept) this.dispose();
        return {
          ok: true,
          warm: true,
          kept,
          continued,
          session: this._threadId,
          model: this.spec.model,
          text: lastText.slice(0, 4000),
          usage: usedUsage,
          inputChars,
        };
      }
      const why = res.error ?? 'Codex 本轮失败';
      const net = codexNetFail(why);
      this.dispose();
      return {
        ok: false,
        warm: true,
        model: this.spec.model,
        error: net ? `连不上 OpenAI：${why}` : `Codex：${why}`,
        ...(net ? { engineDown: 'openai' } : {}),
        retryCold: !sawOutput && !net,
        inputChars,
      };
    } catch (err) {
      if (interruptTimer) {
        clearTimeout(interruptTimer);
        interruptTimer = undefined;
      }
      if (cut) {
        return { ok: true, warm: true, cut: true, kept: false, continued, session: this._threadId || undefined, model: this.spec.model, text: '', inputChars };
      }
      const why = (err as Error).message || String(err);
      const net = codexNetFail(why);
      this.dispose();
      return {
        ok: false,
        warm: true,
        model: this.spec.model,
        error: o.signal.aborted ? '已停止' : why,
        ...(net ? { engineDown: 'openai' } : {}),
        canceled: softInterrupted || o.signal.aborted,
        retryCold: !sawOutput && !o.signal.aborted && !net,
        inputChars,
      };
    } finally {
      if (interruptTimer) clearTimeout(interruptTimer);
      o.signal.removeEventListener('abort', onAbort);
      o.end?.bindEnd(undefined);
      this.onNotify = undefined;
      this.handler = undefined;
      this.busy = false;
      this.notifyIdle();
    }
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(new Error('Codex 热进程已关闭'));
    this.pending.clear();
    try {
      this.child?.stdin?.end();
    } catch {}
    try {
      if (this.child && this.child.exitCode === null) this.child.kill();
    } catch {}
    this.notifyIdle();
    void this.bridge?.close().catch(() => {});
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }
}

/** Codex 通话热备 / 保活池（最多保活 1 个热进程） */
export class CodexWarmPool {
  private proc?: CodexWarmProc;
  private ttlTimer?: NodeJS.Timeout;
  private maxAgeMs = 15 * 60_000;

  warm(spec: CodexWarmSpec, ttlMs = 90_000): void {
    const key = codexWarmKey(spec);
    if (this.proc?.isBusy || (this.proc?.key === key && this.proc.alive && Date.now() - this.proc.bornAt < this.maxAgeMs)) {
      this.armTtl(ttlMs);
      return;
    }
    this.drop();
    this.armTtl(ttlMs);
    try {
      const p = CodexWarmProc.start(spec, key);
      this.proc = p;
      p.waitReady()
        .then(() => console.log(`[codexwarm] 已预热 Codex 通话进程（${spec.model}）`))
        .catch((err) => {
          console.warn(`[codexwarm] 预热失败：${(err as Error).message}`);
          if (this.proc === p) this.proc = undefined;
        });
    } catch (err) {
      console.warn(`[codexwarm] 预热异常：${(err as Error).message}`);
    }
  }

  acquire(spec: CodexWarmSpec, wantConv?: string): CodexWarmProc | undefined {
    const key = codexWarmKey(spec);
    const p = this.proc;
    if (!p || p.key !== key || !p.alive || Date.now() - p.bornAt >= this.maxAgeMs) return undefined;
    if (p.turns > 0 && wantConv && p.threadId !== wantConv) return undefined;
    if (p.turns > 0 && !wantConv) return undefined;
    return p;
  }

  async acquireWait(spec: CodexWarmSpec, wantConv?: string, waitMs = 3500): Promise<CodexWarmProc | undefined> {
    const key = codexWarmKey(spec);
    const p = this.proc;
    if (p && p.key === key && p.isBusy && Date.now() - p.bornAt < this.maxAgeMs) {
      await p.waitIdle(waitMs);
    }
    return this.acquire(spec, wantConv);
  }

  replenish(spec: CodexWarmSpec, ttlMs = 90_000): void {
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
