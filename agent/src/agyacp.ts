// Awen 用 Gemini 型号时的通话热备 / 保活进程池（基于 agy acp，stdio JSON-RPC 2.0，与 claudewarm.ts、codexwarm.ts 平权）。
// 优势：
// - 通话开启（sup_warm）即提前完成 initialize → session/new（或 session/resume）→ session/set_model，消除 ~16-20s 冷启动；
// - 实时接收 session/update（agent_message_chunk）流式推首句给前端 TTS；
// - post_message 返回 end:true 时发 session/cancel 立刻早停当轮推理而不销毁热进程；
// - 用户语音打断或思考期接着说取消当轮时发 session/cancel 优雅中断并保留热进程与 sessionId，下一句直接继续发增量输入；
// - 若当前电脑的 agy 不支持 acp 或启动阶段失败，返回 retryFallback: true 由 supervisor 平滑回退到 agy -p 兼容模式。
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { SupImage } from '../../shared/protocol';
import type { GeminiCmd } from './gemini';
import { isMediaBudgetError, terminalMediaBudgetError } from '../../shared/gemini';
import { AGY_LOGIN_ERR, AGY_NEEDS_LOGIN } from './geminirun';
import { writeCompressedSupImage } from './geminimedia';
import { imageAsFile } from './awenhands';
import { LEAD_MCP_SRC, codexNetFail, startBridge, type BridgeTool, type ToolResult } from './leadcodex';
import { BatchEnd } from './roundend';
import { tokenUsage } from './workguard';
import { asNode } from './nodeenv';

const STARTUP_TIMEOUT_MS = 45_000;
const CANCEL_TIMEOUT_MS = 3_500;

export interface AgyAcpWarmSpec {
  cmd: GeminiCmd;
  model: string;
  system: string;
  tools: BridgeTool[];
  env: NodeJS.ProcessEnv;
  account?: string;
  resume?: string;
}

export interface AgyAcpWarmRun {
  fullPrompt: string;
  deltaPrompt?: string;
  images?: SupImage[];
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  signal: AbortSignal;
  end?: BatchEnd;
  onTextDelta?: (delta: string) => void;
  keepAlive?: boolean;
  /** 打断/取消时是否尝试用 session/cancel 保留热进程与会话 */
  shouldKeepOnAbort?: () => boolean;
}

export interface AgyAcpWarmResult {
  ok: boolean;
  text?: string;
  error?: string;
  model?: string;
  usage?: ReturnType<typeof tokenUsage>;
  engineDown?: string;
  warm: boolean;
  cut?: boolean;
  canceled?: boolean;
  kept?: boolean;
  session?: string;
  continued?: boolean;
  inputChars?: number;
  /** 尚未发过 prompt 就失败（例如旧版 agy 不支持 acp）：安全回退 agy -p */
  retryFallback?: boolean;
  /** 历史图片累计超过 24MB 媒体上限，已销毁旧热进程，建议改用全新会话重跑 */
  mediaBudgetExceeded?: boolean;
}

function isAuthError(err: { code?: number; message?: string } | undefined): boolean {
  if (!err) return false;
  return err.code === -32000 || AGY_NEEDS_LOGIN.test(String(err.message ?? ''));
}

function isMissingSessionError(msg: string): boolean {
  return /failed to read session|conversation|session|not found/i.test(msg);
}

/** 自定义 agent：屏蔽 agy 内置壳命令/写文件工具与全局规则，只留 errand MCP 工具 */
function awenAcpAgentMd(system: string): string {
  return [
    '---',
    'name: awen-call',
    'description: Awen 语音通话（仅使用 errand 工具）',
    'excludeDefaultComponents: true',
    'inheritCustomizations: false',
    'hidden: true',
    '---',
    '# Awen',
    system.replace(/^#/gm, '\\#'),
    '',
  ].join('\n');
}

/** 仅放行 errand MCP 工具、errand 懒加载工具说明或读本进程图片目录的权限请求，拒绝命令执行与写文件 */
export function pickSafePermissionOption(params: any, imgDir: string): string | undefined {
  const tc = params?.toolCall ?? params;
  const kind = String(tc?.kind ?? '').toLowerCase();
  const name = String(tc?.name ?? tc?.title ?? '').toLowerCase();
  const rawInput = JSON.stringify(tc?.rawInput ?? tc?.args ?? '').toLowerCase();
  const isErrandMcp =
    name.includes('errand') ||
    name.includes('call_mcp_tool') ||
    name.includes('mcp__errand__') ||
    rawInput.includes('"servername":"errand"') ||
    rawInput.includes('mcp__errand__');
  const isReadTool = kind === 'read' || name.includes('read_file') || name.includes('view_file');
  const normInput = rawInput.replace(/\\\\/g, '/');
  const normImgDir = imgDir.toLowerCase().replace(/\\/g, '/');
  const isImgRead = isReadTool && normImgDir.length > 0 && normInput.includes(normImgDir);
  const isErrandSchemaRead = isReadTool && /\/mcp\/errand\/[^"\\]*\.json/.test(normInput);
  const opts = Array.isArray(params?.options) ? params.options : [];
  if (isErrandMcp || isImgRead || isErrandSchemaRead) {
    const hit =
      opts.find((o: any) => o?.kind === 'allow_always') ??
      opts.find((o: any) => o?.kind === 'allow_once') ??
      opts.find((o: any) => typeof o?.optionId === 'string' && /allow/i.test(o.optionId));
    return typeof hit?.optionId === 'string' ? hit.optionId : undefined;
  }
  const deny =
    opts.find((o: any) => o?.kind === 'reject_once') ??
    opts.find((o: any) => o?.kind === 'reject_always') ??
    opts.find((o: any) => typeof o?.optionId === 'string' && /reject|deny/i.test(o.optionId));
  return typeof deny?.optionId === 'string' ? deny.optionId : undefined;
}

export function agyAcpWarmKey(s: AgyAcpWarmSpec): string {
  const tools = s.tools.map((t) => `${t.name}:${Object.keys(t.schema).join(',')}`).join(';');
  const env = ['HOME', 'GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_HOME'].map((k) => s.env[k] ?? '').join('|');
  return [s.cmd.cmd, s.model, s.account ?? '', env, s.system.length, tools].join('#');
}

export class AgyAcpWarmProc {
  readonly bornAt = Date.now();
  readonly tmp: string;
  readonly work: string;
  readonly imgDir: string;
  private child?: ChildProcess;
  private bridge?: Awaited<ReturnType<typeof startBridge>>;
  private handler?: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  private _sessionId = '';
  private _actualModel: string;
  private _turns = 0;
  private dead = false;
  private busy = false;
  private idleWaiters: (() => void)[] = [];
  private tail = '';
  private needsLogin = false;
  private onUpdate?: (u: Record<string, any>) => void;
  private ready: Promise<void>;
  private resumedInitial = false;

  private constructor(readonly spec: AgyAcpWarmSpec, readonly key: string) {
    this._actualModel = spec.model;
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-agy-acp-warm-'));
    fs.chmodSync(this.tmp, 0o700);
    this.work = path.join(this.tmp, 'work');
    this.imgDir = path.join(this.work, 'img');
    fs.mkdirSync(path.join(this.work, '.agents', 'agents'), { recursive: true });
    fs.mkdirSync(this.imgDir, { recursive: true });
    this.ready = this.boot();
  }

  static start(spec: AgyAcpWarmSpec, key: string): AgyAcpWarmProc {
    return new AgyAcpWarmProc(spec, key);
  }

  get alive(): boolean {
    return !this.dead && !this.busy;
  }

  get isBusy(): boolean {
    return !this.dead && this.busy;
  }

  get sessionId(): string {
    return this._sessionId;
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
    if (!this.dead && this.child?.stdin?.writable) {
      try {
        this.child.stdin.write(JSON.stringify(obj) + '\n');
      } catch {}
    }
  }

  private req(method: string, params: object, timeoutMs = STARTUP_TIMEOUT_MS): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(new Error('Gemini ACP 热进程已关闭'));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Gemini ACP ${method} 超时`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private async boot(): Promise<void> {
    this.bridge = await startBridge(this.spec.tools, (name, args) =>
      this.handler ? this.handler(name, args).then((r) => imageAsFile(r, this.imgDir)) : Promise.resolve({ text: '这一轮还没开始', isError: true }),
    );
    const mcp = path.join(this.tmp, 'lead-mcp.mjs');
    fs.writeFileSync(mcp, LEAD_MCP_SRC);
    fs.writeFileSync(path.join(this.work, '.agents', 'agents', 'awen-call.md'), awenAcpAgentMd(this.spec.system));

    const child = spawn(this.spec.cmd.cmd, [...this.spec.cmd.pre, 'acp', '--agent', 'awen-call', '--include-default-customizations=false'], {
      cwd: this.work,
      env: this.spec.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdin!.on('error', () => {});
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      this.tail = (this.tail + d).slice(-2000);
      if (AGY_NEEDS_LOGIN.test(d)) {
        this.needsLogin = true;
        this.failAll(new Error(AGY_LOGIN_ERR));
      }
    });
    child.once('error', (e) => this.failAll(new Error(`启动 Antigravity ACP 失败：${e.message}`)));
    child.once('close', (code) => this.failAll(new Error(this.needsLogin ? AGY_LOGIN_ERR : this.tail.trim() || `Gemini ACP 热进程退出（${code}）`)));

    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (this.dead) return;
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) {
        if (AGY_NEEDS_LOGIN.test(trimmed)) {
          this.needsLogin = true;
          this.failAll(new Error(AGY_LOGIN_ERR));
        }
        return;
      }
      let m: any;
      try {
        m = JSON.parse(trimmed);
      } catch {
        return;
      }
      const { id, method, params: p, result, error } = m;
      if (id != null && method) {
        if (method === 'session/request_permission') {
          const optionId = pickSafePermissionOption(p, this.imgDir);
          if (optionId) {
            this.write({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId } } });
            return;
          }
        }
        this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported client request' } });
        return;
      }
      if (id != null) {
        const pend = this.pending.get(id);
        if (!pend) return;
        this.pending.delete(id);
        if (error) {
          if (isAuthError(error)) this.needsLogin = true;
          const e = Object.assign(new Error(isAuthError(error) ? AGY_LOGIN_ERR : String(error.message || 'Gemini ACP 请求失败')), { code: error.code });
          pend.reject(e);
        } else {
          pend.resolve(result);
        }
        return;
      }
      if (method === 'session/update' && p?.update && (!this._sessionId || !p.sessionId || p.sessionId === this._sessionId)) {
        this.onUpdate?.(p.update);
      }
    });

    await this.req('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'awen', version: '1.0.0' },
    });
    const mcpServers = [
      {
        name: 'errand',
        command: process.execPath,
        args: [mcp],
        env: [
          ...Object.entries(asNode()).map(([name, value]) => ({ name, value })),
          { name: 'ERRAND_LEAD_URL', value: this.bridge.url },
          { name: 'ERRAND_LEAD_TOKEN', value: this.bridge.token },
        ],
      },
    ];
    let sessRes: any;
    if (this.spec.resume) {
      try {
        sessRes = await this.req('session/resume', { sessionId: this.spec.resume, cwd: this.work, mcpServers });
        this.resumedInitial = true;
      } catch (err) {
        if (this.needsLogin || !isMissingSessionError((err as Error).message)) throw err;
        sessRes = await this.req('session/new', { cwd: this.work, mcpServers });
      }
    } else {
      sessRes = await this.req('session/new', { cwd: this.work, mcpServers });
    }
    const sid = typeof sessRes?.sessionId === 'string' ? sessRes.sessionId : '';
    if (!sid) throw new Error('Gemini ACP 未返回 sessionId');
    this._sessionId = sid;
    const curModel = typeof sessRes?.models?.currentModelId === 'string' ? sessRes.models.currentModelId : undefined;
    if (this.spec.model && curModel !== this.spec.model) {
      await this.req('session/set_model', { sessionId: sid, modelId: this.spec.model });
      this._actualModel = this.spec.model;
    } else if (curModel) {
      this._actualModel = curModel;
    }
  }

  private failAll(err: Error) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.notifyIdle();
    void this.bridge?.close().catch(() => {});
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }

  async run(o: AgyAcpWarmRun): Promise<AgyAcpWarmResult> {
    if (this.dead || this.busy) return { ok: false, warm: true, retryFallback: true, error: 'Gemini ACP 热进程不可用' };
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

    let submitted = false;
    let sawOutput = false;
    let cut = false;
    let softInterrupted = false;
    let cancelTimer: NodeJS.Timeout | undefined;
    let lastText = '';
    let curMsgId: string | undefined;
    let curText = '';
    const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };

    const sendCancel = () => {
      if (!this._sessionId || this.dead) return;
      this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this._sessionId } });
      if (!cancelTimer) {
        cancelTimer = setTimeout(() => {
          this.dispose();
        }, CANCEL_TIMEOUT_MS);
        cancelTimer.unref?.();
      }
    };

    const onAbort = () => {
      if (o.keepAlive && o.shouldKeepOnAbort?.() && !this.dead) {
        softInterrupted = true;
        if (submitted) sendCancel(); // 还没提交的：进程起好后直接空着交回，别为一次打断丢掉热进程
      } else {
        this.dispose();
      }
    };

    if (o.signal.aborted) {
      this.busy = false;
      this.handler = undefined;
      this.notifyIdle();
      return { ok: false, warm: true, error: '已停止', model: this._actualModel };
    }
    o.signal.addEventListener('abort', onAbort, { once: true });

    let inputChars = 0;
    try {
      await this.ready;
      // 没发过任何输入：不带会话 id 交回（relay 下一轮照样发全量），进程留给下一句
      if (softInterrupted) return { ok: false, warm: true, canceled: true, kept: true, model: this._actualModel, error: '已停止' };
      const continued = (this._turns > 0 || this.resumedInitial) && typeof o.deltaPrompt === 'string';
      const refs: string[] = [];
      (o.images ?? []).forEach((x, i) => {
        const saved = writeCompressedSupImage(x, this.imgDir, `img-${Date.now()}-${i + 1}`);
        if (!saved) return;
        refs.push(`- ${saved}：${typeof x.label === 'string' && x.label ? x.label : `\`${x.path}\``}`);
      });
      const imgNote = refs.length ? `\n\n用户附了图片（按顺序，用 view_file 看）：\n${refs.join('\n')}` : '';
      const promptText = `${continued ? o.deltaPrompt! : o.fullPrompt}${imgNote}`;
      inputChars = promptText.length;

      o.end?.bindEnd(() => {
        if (cut || softInterrupted || this.dead) return;
        cut = true;
        if (o.keepAlive && submitted && this._sessionId) {
          sendCancel();
        } else {
          this.dispose();
        }
      });

      let acpToolCount = 0;
      const seenAcpTools = new Set<string>();
      const promptStartAt = Date.now();
      let firstTextAt = 0;

      this.onUpdate = (u) => {
        if (cut || softInterrupted) return;
        if (u.sessionUpdate === 'agent_message_chunk') {
          const chunk = typeof u.content?.text === 'string' ? u.content.text : '';
          if (!chunk) return;
          if (!firstTextAt) firstTextAt = Date.now();
          sawOutput = true;
          const msgId = String(u.messageId ?? 'default');
          if (curMsgId !== undefined && curMsgId !== msgId) {
            if (curText.trim()) lastText = curText.trim();
            curText = '';
            o.end?.newOutput();
          } else if (curMsgId === undefined) {
            o.end?.newOutput();
          }
          curMsgId = msgId;
          curText += chunk;
          o.onTextDelta?.(chunk);
        } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
          if (curText.trim()) {
            lastText = curText.trim();
            curText = '';
            curMsgId = undefined;
          }
          const callId = String(u.toolCallId ?? '');
          if (callId) {
            if (u.sessionUpdate === 'tool_call' && !seenAcpTools.has(callId)) {
              seenAcpTools.add(callId);
              acpToolCount++;
            }
            if (u.status === 'completed' || u.status === 'failed') o.end?.done(callId);
            else o.end?.started(callId);
          }
        }
      };

      submitted = true;
      const res = await this.req(
        'session/prompt',
        {
          sessionId: this._sessionId,
          prompt: [{ type: 'text', text: promptText }],
        },
        180_000,
      );
      if (firstTextAt && firstTextAt - promptStartAt > 5000) {
        console.log(
          `[agyacp-warm] 慢首字 ${firstTextAt - promptStartAt}ms (model=${this._actualModel}, acpTools=${acpToolCount}, continued=${continued}, chars=${inputChars})`,
        );
      }
      if (cancelTimer) {
        clearTimeout(cancelTimer);
        cancelTimer = undefined;
      }
      if (curText.trim()) lastText = curText.trim();
      if (res?.usage) {
        usage.input_tokens += Number(res.usage.inputTokens ?? res.usage.input_tokens ?? 0);
        usage.cached_input_tokens += Number(res.usage.cachedReadTokens ?? res.usage.cache_read_tokens ?? 0);
        // outputTokens 已经含 thoughtTokens，不再加
        usage.output_tokens += Number(res.usage.outputTokens ?? res.usage.output_tokens ?? 0);
      }
      const usedUsage = usage.input_tokens || usage.output_tokens ? tokenUsage(usage) : undefined;

      if (cut) {
        if (terminalMediaBudgetError(lastText)) {
        this.dispose();
        return {
          ok: false,
          warm: true,
          model: this._actualModel,
          error: lastText.slice(0, 4000),
          mediaBudgetExceeded: true,
          retryFallback: !o.signal.aborted,
          usage: usedUsage,
          inputChars,
        };
      }
      this._turns++;
        const kept = !!o.keepAlive && !this.dead;
        if (!kept) this.dispose();
        return {
          ok: true,
          warm: true,
          cut: true,
          kept,
          continued,
          session: this._sessionId,
          model: this._actualModel,
          text: '',
          usage: usedUsage,
          inputChars,
        };
      }
      if (softInterrupted || o.signal.aborted || res?.stopReason === 'cancelled') {
        if (terminalMediaBudgetError(lastText)) {
        this.dispose();
        return {
          ok: false,
          warm: true,
          model: this._actualModel,
          error: lastText.slice(0, 4000),
          mediaBudgetExceeded: true,
          retryFallback: !o.signal.aborted,
          usage: usedUsage,
          inputChars,
        };
      }
      this._turns++;
        const kept = !!o.keepAlive && !this.dead;
        if (!kept) this.dispose();
        return {
          ok: false,
          warm: true,
          canceled: true,
          kept,
          continued,
          session: this._sessionId,
          model: this._actualModel,
          error: '已停止',
          usage: usedUsage,
          inputChars,
        };
      }
      if (terminalMediaBudgetError(lastText)) {
        this.dispose();
        return {
          ok: false,
          warm: true,
          model: this._actualModel,
          error: lastText.slice(0, 4000),
          mediaBudgetExceeded: true,
          retryFallback: !o.signal.aborted,
          usage: usedUsage,
          inputChars,
        };
      }
      this._turns++;
      const kept = !!o.keepAlive && !this.dead;
      if (!kept) this.dispose();
      return {
        ok: true,
        warm: true,
        kept,
        continued,
        session: this._sessionId,
        model: this._actualModel,
        text: lastText.slice(0, 4000),
        usage: usedUsage,
        inputChars,
      };
    } catch (err) {
      if (cancelTimer) {
        clearTimeout(cancelTimer);
        cancelTimer = undefined;
      }
      if (cut) {
        return {
          ok: true,
          warm: true,
          cut: true,
          kept: false,
          session: this._sessionId || undefined,
          model: this._actualModel,
          text: '',
          inputChars,
        };
      }
      const why = (err as Error).message || String(err);
      const net = codexNetFail(why);
      const media = isMediaBudgetError(why);
      this.dispose();
      return {
        ok: false,
        warm: true,
        model: this._actualModel,
        error: o.signal.aborted ? '已停止' : why,
        ...(net ? { engineDown: 'google' } : {}),
        ...(media ? { mediaBudgetExceeded: true } : {}),
        canceled: softInterrupted || o.signal.aborted,
        retryFallback: (!submitted && !sawOutput && !this.needsLogin && !o.signal.aborted && !net) || (media && !o.signal.aborted),
        inputChars,
      };
    } finally {
      if (cancelTimer) clearTimeout(cancelTimer);
      o.signal.removeEventListener('abort', onAbort);
      o.end?.bindEnd(undefined);
      this.onUpdate = undefined;
      this.handler = undefined;
      this.busy = false;
      this.notifyIdle();
    }
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(new Error('Gemini ACP 热进程已关闭'));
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

/** Gemini 通话热备 / 保活池（基于 agy acp，最多保活 1 个热进程） */
export class AgyAcpWarmPool {
  private proc?: AgyAcpWarmProc;
  private ttlTimer?: NodeJS.Timeout;
  private maxAgeMs = 15 * 60_000;

  warm(spec: AgyAcpWarmSpec, ttlMs = 90_000): void {
    const key = agyAcpWarmKey(spec);
    if (this.proc?.isBusy || (this.proc?.key === key && this.proc.alive && Date.now() - this.proc.bornAt < this.maxAgeMs)) {
      this.armTtl(ttlMs);
      return;
    }
    this.drop();
    this.armTtl(ttlMs);
    try {
      const p = AgyAcpWarmProc.start(spec, key);
      this.proc = p;
      p.waitReady()
        .then(() => console.log(`[agyacp-warm] 已预热 Gemini ACP 通话进程（${spec.model}）`))
        .catch((err) => {
          console.warn(`[agyacp-warm] 预热失败：${(err as Error).message}`);
          if (this.proc === p) this.proc = undefined;
        });
    } catch (err) {
      console.warn(`[agyacp-warm] 预热异常：${(err as Error).message}`);
    }
  }

  acquire(spec: AgyAcpWarmSpec, wantConv?: string): AgyAcpWarmProc | undefined {
    const key = agyAcpWarmKey(spec);
    const p = this.proc;
    if (!p || p.key !== key || !p.alive || Date.now() - p.bornAt >= this.maxAgeMs) return undefined;
    if (p.turns > 0 && wantConv && p.sessionId !== wantConv) return undefined;
    if (p.turns > 0 && !wantConv) return undefined;
    return p;
  }

  async acquireWait(spec: AgyAcpWarmSpec, wantConv?: string, waitMs = 3500): Promise<AgyAcpWarmProc | undefined> {
    const key = agyAcpWarmKey(spec);
    const p = this.proc;
    if (p && p.key === key && p.isBusy && Date.now() - p.bornAt < this.maxAgeMs) {
      await p.waitIdle(waitMs);
    }
    return this.acquire(spec, wantConv);
  }

  replenish(spec: AgyAcpWarmSpec, ttlMs = 90_000): void {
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
