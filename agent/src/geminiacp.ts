import { terminalQuota } from './terminalquota';
import { isMediaBudgetError, terminalMediaBudgetError } from '../../shared/gemini';
import { buildMediaHandoffPrompt, MEDIA_HANDOFF_NOTICE } from './geminimedia';
// Gemini 交互服务（agy acp，stdio JSON-RPC 2.0）：每轮独享一个进程，支持运行中立即插话（steer）与中途优雅打断（session/cancel）。
// 只有在发出第一条 session/prompt 之前（且非登录失效）才允许回退到 agy -p 兼容模式，避免重复执行。
// 实测协议（agy 1.5.31）：
// - initialize → session/resume（续聊）或 session/new（新会话，直接传 mcpServers）→ session/set_model → session/prompt。
// - 运行中插话：在已有 session/prompt 执行期间再发一条 session/prompt，agy acp 会立刻结算上一条 prompt（接力交棒）并由新 prompt 接管本轮；
//   因此旧 prompt 返回即为新插话送达确认，必须等到最后一个活跃 prompt 返回才算本轮结束。
// - 「立即发送」时命令在跑（cutin.ts）：并发 prompt 不会停命令，先 session/cancel（命令和它的子进程都停），这一条 prompt 返回后再在同一会话发新 prompt。
// - 中途打断：AbortSignal 触发时先发 session/cancel 通知，等 agy acp 返回 stopReason="cancelled" 落盘保存会话后再结束进程（兜底超时强杀），
//   下一轮即可用同一个 sessionId 通过 session/resume 无缝续聊。
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { HEARTBEAT_MAX_S } from './activity';
import { IdleWatch } from './idlewatch';
import type { AskMcp } from './askbridge';
import type { Steer } from './codexserver';
import { CUT_GRACE_MS, CUT_RESULT, cutText, stepOf, type Step } from './cutin';
import { parseFinal } from './codexrun';
import { geminiEnv, type GeminiCmd } from './gemini';
import {
  AGY_LOGIN_ERR,
  AGY_NEEDS_LOGIN,
  GEMINI_ACCOUNT,
  geminiTool,
  type GeminiState,
  type GeminiTurn,
} from './geminirun';

const ENDED = 'Gemini 这一轮已结束，没能确认插话';
const MAX_OUT = 4000;
const STARTUP_TIMEOUT_MS = 45_000;
const STEER_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
/** 一轮 session/prompt 跑起来后、无活跃工具且彻底无任何协议事件时的静默超时（与看板 idleMs 对齐） */
export const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;

const envMs = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
};

const clip = (s: unknown, n = MAX_OUT) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}\n…（共 ${t.length} 字）` : t;
};

export type GeminiAcpOutcome = 'fallback' | 'completed' | 'cancelled' | 'failed';

export interface GeminiAcpResult {
  outcome: GeminiAcpOutcome;
  needsLogin?: boolean;
}

export interface GeminiAcpOptions {
  turn: GeminiTurn;
  cmd: GeminiCmd;
  env?: NodeJS.ProcessEnv;
  /** 本轮首条提示（续聊时不含 intro） */
  prompt: string;
  /** 续聊会话找不到、需要重开新会话时用的完整提示（含 intro 和近期记录） */
  freshPrompt: string;
  /** 本轮工具桥（ask_awen / withdraw_ask） */
  ask?: Pick<AskMcp, 'command' | 'args' | 'env'>;
  /** 附加工作区目录（挂 .agents/hooks.json 媒体防超限钩子等） */
  addDir?: string;
  /** 与 runGeminiTurn 共享的本轮状态 */
  state: GeminiState;
  /** 通知外层活跃工具状态（供 30s 心跳使用） */
  onToolState?: (id: string, done: boolean) => void;
  /** 结论未按 JSON 格式交回时的同进程追问话术 */
  retryAsk?: string;
  /** 测试可覆盖超时 */
  timeouts?: { startupMs?: number; steerMs?: number; cancelMs?: number; graceMs?: number; idleMs?: number; idleCheckMs?: number; toolMaxMs?: number };
}

function isAuthError(err: { code?: number; message?: string } | undefined): boolean {
  if (!err) return false;
  return err.code === -32000 || AGY_NEEDS_LOGIN.test(String(err.message ?? ''));
}

function isMissingSessionError(msg: string): boolean {
  return /failed to read session|conversation|session|not found/i.test(msg);
}

/** 从 tool_call / tool_call_update 提取工具输出和成功标记 */
export function extractAcpToolResult(u: Record<string, any>): { ok: boolean; output: string } {
  const raw = u.rawOutput;
  let output = '';
  let hasErrObj = false;
  if (typeof raw === 'string') {
    output = raw;
  } else if (raw && typeof raw === 'object') {
    if (raw.error) {
      hasErrObj = true;
      output = typeof raw.error === 'string' ? raw.error : String(raw.error.message ?? raw.error.type ?? JSON.stringify(raw.error));
    } else if (typeof raw.output === 'string') {
      output = raw.output;
    } else {
      output = JSON.stringify(raw);
    }
  } else if (Array.isArray(u.content)) {
    output = u.content
      .map((c: any) => (typeof c?.content?.text === 'string' ? c.content.text : typeof c?.text === 'string' ? c.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  const exitCode = raw && typeof raw === 'object' && typeof raw.exit_code === 'number' ? raw.exit_code : undefined;
  const ok = u.status !== 'failed' && !hasErrObj && (exitCode === undefined || exitCode === 0);
  return { ok, output: clip(output) };
}

/** 累加 ACP 返回的 usage（单轮含多次插话交棒时合并成总消耗） */
function addUsage(st: GeminiState, raw: any, t: GeminiTurn, id: number) {
  if (!raw || typeof raw !== 'object') return;
  const inp = Number(raw.inputTokens ?? raw.input_tokens ?? 0);
  const cached = Number(raw.cachedReadTokens ?? raw.cache_read_tokens ?? 0);
  // outputTokens 已经含 thoughtTokens，不再加
  const out = Number(raw.outputTokens ?? raw.output_tokens ?? 0);
  if (!inp && !cached && !out) return;
  t.onUsage?.(String(id), { input_tokens: inp, cached_input_tokens: cached, output_tokens: out });
  const cur = st.usage ?? { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
  st.usage = {
    input_tokens: (cur.input_tokens ?? 0) + inp,
    cached_input_tokens: (cur.cached_input_tokens ?? 0) + cached,
    output_tokens: (cur.output_tokens ?? 0) + out,
  };
}

/** 构造 ACP session/new & session/resume 的 mcpServers 列表 */
function buildMcpServers(ask?: Pick<AskMcp, 'command' | 'args' | 'env'>) {
  if (!ask) return [];
  return [
    {
      name: 'errand',
      command: ask.command,
      args: ask.args,
      env: Object.entries(ask.env).map(([name, value]) => ({ name, value })),
    },
  ];
}

/** 为服务端可能发来的权限请求挑一个放行选项（兜底，正常 --dangerously-skip-permissions 已自动放行） */
function pickAllowOption(params: any): string | undefined {
  const opts = Array.isArray(params?.options) ? params.options : [];
  const hit =
    opts.find((o: any) => o?.kind === 'allow_always') ??
    opts.find((o: any) => o?.kind === 'allow_once') ??
    opts.find((o: any) => typeof o?.optionId === 'string' && /allow/i.test(o.optionId));
  return typeof hit?.optionId === 'string' ? hit.optionId : undefined;
}

/** 跑一轮 agy acp 交互服务 */
export function runGeminiAcp(opts: GeminiAcpOptions): Promise<GeminiAcpResult> {
  const { turn: t, cmd, ask, state: st } = opts;
  const startupMs = opts.timeouts?.startupMs ?? STARTUP_TIMEOUT_MS;
  const steerMs = opts.timeouts?.steerMs ?? STEER_TIMEOUT_MS;
  const cancelMs = opts.timeouts?.cancelMs ?? envMs('ERRAND_GEMINI_ACP_CANCEL_MS', CANCEL_TIMEOUT_MS);
  const idleMs = opts.timeouts?.idleMs ?? envMs('ERRAND_GEMINI_ACP_IDLE_MS', DEFAULT_IDLE_TIMEOUT_MS);
  const toolMaxMs = opts.timeouts?.toolMaxMs ?? envMs('ERRAND_GEMINI_ACP_TOOL_MAX_MS', HEARTBEAT_MAX_S * 1000);

  return new Promise((resolve) => {
    const acpArgs = [...cmd.pre, 'acp', '--dangerously-skip-permissions', ...(opts.addDir ? ['--add-dir', opts.addDir] : [])];
    const child = spawn(cmd.cmd, acpArgs, {
      cwd: t.cwd,
      env: opts.env ?? geminiEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

    let closed = false;
    let submitted = false;
    let cancelling = false;
    let timedOut = false;
    let timeoutErr = '';
    let retrying = false;
    let resetForMedia = false;
    let seq = 0;
    let acpSessionId = '';
    let actualModel = t.model;
    let effectivePrompt = opts.prompt;
    let tail = '';
    const turnTools: string[] = [];
    const steeredTexts: string[] = [];

    // 请求跟踪
    let initReq: number | undefined;
    let resumeReq: number | undefined;
    let newReq: number | undefined;
    let setModelReq: number | undefined;
    let activePromptId: number | undefined;
    let retryReqId: number | undefined;
    let beforeRetryLast: string | undefined;

    // 并发插话交棒跟踪：旧 promptId → 接替它的插话；新 promptId → 待确认回执
    const superseded = new Map<number, { steerId: string; newPromptId: number }>();
    const pendingSteers = new Map<number, { steerId: string; prevPromptId: number; timer: NodeJS.Timeout }>();

    /** 还没出结果的工具 */
    const running = new Map<string, Step>();
    /** 等手上这一步自己做完的「立即发送」 */
    let grace: { items: { id: string; text: string }[]; timer: NodeJS.Timeout } | undefined;
    /** 已经发了 session/cancel，等当前 prompt 返回后带着这些消息接着发 */
    let cut: { items: { id: string; text: string }[]; steps: Step[]; timer: NodeJS.Timeout } | undefined;
    /** 取消迟迟没生效、已退回交棒送出的消息：迟到的取消要是停掉了新 prompt，再发一次 */
    let lateCancel: string | undefined;
    /** 被打断的工具（结果换成说明） */
    const cutTools = new Set<string>();

    // 流式文本与工具去重
    let curMsgId: string | undefined;
    let curText = '';
    const seenTools = new Set<string>();
    const doneTools = new Set<string>();
    /** 正在运行中的工具（开始或最后一次进度更新时间戳）；用于防误杀长命令 / 长工具 */
    const activeTools = new Map<string, number>();
    let activePulse = 0;
    let idleWatch: IdleWatch | undefined;
    const hasActiveTool = () => {
      const now = Date.now();
      for (const at of activeTools.values()) if (now - at < toolMaxMs) return true;
      return false;
    };
    const bumpIdle = () => idleWatch?.bump();

    const ack = (id: string, reason?: string, unsupported?: boolean) =>
      t.emit({ kind: 'inject', id, ok: !reason, ...(unsupported ? { unsupported: true } : {}), ...(reason ? { reason } : {}) });

    const flushText = () => {
      const text = curText.trim();
      curMsgId = undefined;
      curText = '';
      if (!text) return;
      st.last = text;
      if (!parseFinal(text)) t.emit({ kind: 'text', text });
    };

    const toolDone = (callId: string, ok: boolean, output: string) => {
      running.delete(callId);
      activeTools.delete(callId);
      if (doneTools.has(callId)) return;
      doneTools.add(callId);
      opts.onToolState?.(callId, true);
      t.emit({ kind: 'tool_result', id: callId, ok, output: !ok && cutTools.has(callId) ? CUT_RESULT : output });
      if (grace && !running.size) cutNow();
    };

    const failPendingSteers = (reason = ENDED) => {
      for (const { steerId, timer } of pendingSteers.values()) {
        clearTimeout(timer);
        ack(steerId, reason);
      }
      pendingSteers.clear();
      superseded.clear();
      clearTimeout(grace?.timer);
      clearTimeout(cut?.timer);
      for (const x of [...(grace?.items ?? []), ...(cut?.items ?? [])]) ack(x.id, reason);
      grace = cut = undefined;
    };

    let cancelTimer: NodeJS.Timeout | undefined;
    const startupTimer = setTimeout(() => {
      finish('fallback', 'Gemini 交互服务启动超时');
    }, startupMs);

    function write(msg: object) {
      if (closed) return;
      try {
        child.stdin.write(JSON.stringify(msg) + '\n');
      } catch {}
    }

    function request(method: string, params: object): number {
      const id = ++seq;
      write({ jsonrpc: '2.0', id, method, params });
      return id;
    }

    function finish(outcome: GeminiAcpOutcome, error?: string, needsLogin?: boolean, forceKill = false) {
      if (closed) return;
      closed = true;
      clearTimeout(startupTimer);
      clearTimeout(cancelTimer);
      idleWatch?.stop();
      activeTools.clear();
      t.signal.removeEventListener('abort', onAbort);
      t.onSteer?.(undefined);
      failPendingSteers(ENDED);
      if (outcome !== 'fallback') flushText();
      if (outcome === 'failed' && error && !st.error) st.error = error;
      try {
        child.stdin.end();
      } catch {}
      if (child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {}
        if (forceKill) {
          const hard = setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill('SIGKILL');
              } catch {}
            }
          }, Math.min(500, Math.max(50, cancelMs)));
          hard.unref?.();
        }
      }
      resolve({ outcome, ...(needsLogin ? { needsLogin: true } : {}) });
    }

    const onIdleTimeout = () => {
      if (closed || cancelling || timedOut) return;
      timedOut = true;
      cancelling = true;
      idleWatch?.stop();
      t.onSteer?.(undefined);
      failPendingSteers(ENDED);
      const dur = idleMs >= 60_000 ? `${Math.round(idleMs / 60_000)} 分钟` : `${Math.max(1, Math.round(idleMs / 1000))} 秒`;
      timeoutErr = `Gemini 执行进程静默超过 ${dur} 无任何响应，已中止并回收`;
      if (!acpSessionId || !activePromptId) {
        return finish('failed', timeoutErr, false, true);
      }
      // 先优雅发 session/cancel 让 agy acp 中止并保存会话状态；超时不退再兜底强杀回收
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: acpSessionId } });
      cancelTimer = setTimeout(() => finish('failed', timeoutErr, false, true), cancelMs);
      cancelTimer.unref?.();
    };

    const onAbort = () => {
      if (closed) return;
      idleWatch?.stop();
      t.onSteer?.(undefined);
      failPendingSteers(ENDED);
      // 尚未发出 prompt 或没有会话：直接取消退出，不回退
      if (!submitted || !acpSessionId || !activePromptId) {
        return finish('cancelled');
      }
      if (timedOut) {
        timedOut = false;
        return finish('cancelled', undefined, false, true);
      }
      if (cancelling) return;
      cancelling = true;
      // 优雅取消当前轮次，让 agy acp 中止工具并完整落盘保存会话，便于下一轮 session/resume 续聊
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: acpSessionId } });
      cancelTimer = setTimeout(() => finish('cancelled', undefined, false, true), cancelMs);
      cancelTimer.unref?.();
    };

    /** 手上这一步过了一会儿还没做完：取消当前 prompt（agy 会停掉命令），返回后接着发 */
    const cutNow = () => {
      const items = grace?.items ?? [];
      clearTimeout(grace?.timer);
      grace = undefined;
      if (closed || !items.length) return;
      if (!running.size) {
        for (const x of items) steer(x.id, x.text);
        return;
      }
      const steps = [...running.values()];
      for (const id of running.keys()) cutTools.add(id);
      const what = steps.some((s) => s.command) ? 'command' as const : 'step' as const;
      for (const x of items) t.emit({ kind: 'inject_cutting', id: x.id, what });
      cut = { items, steps, timer: setTimeout(() => {
        // 没按时停下：退回交棒的做法，消息照样送进去
        const left = cut?.items ?? [];
        cut = undefined;
        lateCancel = left.map((x) => x.text).join('\n\n');
        for (const x of left) steer(x.id, x.text);
      }, cancelMs) };
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: acpSessionId } });
    };

    const steer: Steer = (steerId, text, now) => {
      if (closed || cancelling || retrying || !activePromptId || !acpSessionId) {
        return ack(steerId, ENDED);
      }
      bumpIdle();
      if (cut) return void cut.items.push({ id: steerId, text });
      if (now && running.size) {
        grace ??= { items: [], timer: setTimeout(cutNow, opts.timeouts?.graceMs ?? CUT_GRACE_MS) };
        return void grace.items.push({ id: steerId, text });
      }
      const prevPromptId = activePromptId;
      steeredTexts.push(text);
      const newPromptId = request('session/prompt', {
        sessionId: acpSessionId,
        prompt: [{ type: 'text', text }],
      });
      activePromptId = newPromptId;
      superseded.set(prevPromptId, { steerId, newPromptId });
      const timer = setTimeout(() => {
        const item = pendingSteers.get(newPromptId);
        if (!item) return;
        pendingSteers.delete(newPromptId);
        ack(item.steerId, 'Gemini 未在规定时间内确认插话');
      }, steerMs);
      pendingSteers.set(newPromptId, { steerId, prevPromptId, timer });
    };

    const startPrompt = () => {
      submitted = true;
      clearTimeout(startupTimer);
      st.session = acpSessionId;
      st.model = actualModel;
      const turnId = `acp-${randomUUID()}`;
      // 先注册 steer 回调，再发 init（带 steerTurnId），避免 relay 收到 init 后立即发 inject 时的竞态
      t.onSteer?.(steer, turnId);
      t.emit({
        kind: 'init',
        claudeSessionId: acpSessionId,
        claudeAccountId: GEMINI_ACCOUNT,
        model: actualModel,
        steerTurnId: turnId,
      });
      activePromptId = request('session/prompt', {
        sessionId: acpSessionId,
        prompt: [{ type: 'text', text: effectivePrompt }],
      });
      if (idleMs > 0) {
        const everyMs = opts.timeouts?.idleCheckMs ?? Math.min(30_000, Math.max(10, Math.floor(idleMs / 4)));
        idleWatch = new IdleWatch({
          idleMs,
          everyMs,
          probe: () => (hasActiveTool() ? ++activePulse : 0),
          onIdle: onIdleTimeout,
        });
      }
    };

    const tryMediaReset = (): boolean => {
      if (resetForMedia || cancelling || t.signal.aborted) return false;
      resetForMedia = true;
      retrying = false;
      retryReqId = undefined;
      beforeRetryLast = undefined;
      lateCancel = undefined;
      t.onSteer?.(undefined);
      failPendingSteers('会话图片超限正在切新线程，请稍候重发');
      idleWatch?.stop();
      idleWatch = undefined;
      activeTools.clear();
      running.clear();
      t.emit({ kind: 'notice', text: MEDIA_HANDOFF_NOTICE });
      st.error = undefined;
      st.last = undefined;
      st.resumed = false;
      curMsgId = undefined;
      curText = '';
      effectivePrompt = buildMediaHandoffPrompt({ freshPrompt: opts.freshPrompt, turnTools, steeredTexts });
      activePromptId = undefined;
      newReq = request('session/new', { cwd: t.cwd, mcpServers });
      return true;
    };

    const onSessionReady = (res: any) => {
      const sid = typeof res?.sessionId === 'string' ? res.sessionId : '';
      if (!sid) return finish(submitted ? 'failed' : 'fallback', 'Gemini ACP 未返回 sessionId');
      acpSessionId = sid;
      const curModel = typeof res?.models?.currentModelId === 'string' ? res.models.currentModelId : undefined;
      actualModel = curModel || t.model;
      if (t.model && curModel !== t.model) {
        setModelReq = request('session/set_model', { sessionId: acpSessionId, modelId: t.model });
      } else {
        startPrompt();
      }
    };

    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-2000);
      if (AGY_NEEDS_LOGIN.test(chunk)) {
        finish('failed', AGY_LOGIN_ERR, true);
      }
    });
    child.stdin.on('error', (e) => {
      if (!closed) finish(submitted ? 'failed' : 'fallback', e.message);
    });
    child.once('error', (e) => {
      if (!closed) finish(submitted ? 'failed' : 'fallback', `启动 Antigravity CLI 失败：${e.message}`);
    });
    child.once('close', (code) => {
      if (closed) return;
      if (t.signal.aborted) return finish('cancelled');
      if (timedOut) return finish('failed', timeoutErr);
      if (cancelling) return finish('cancelled');
      if (AGY_NEEDS_LOGIN.test(tail)) return finish('failed', AGY_LOGIN_ERR, true);
      if (!submitted) return finish('fallback', tail.trim() || `Gemini 交互服务退出（${code}）`);
      finish('failed', tail.trim() || `Gemini 在本轮结束前退出（${code}）`);
    });

    t.signal.addEventListener('abort', onAbort, { once: true });
    if (t.signal.aborted) return onAbort();

    const mcpServers = buildMcpServers(ask);
    initReq = request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'awen', version: '1.0.0' },
    });

    lines.on('line', (line) => {
      if (closed) return;
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) {
        if (AGY_NEEDS_LOGIN.test(trimmed)) finish('failed', AGY_LOGIN_ERR, true);
        return;
      }
      let msg: any;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      const { id, method, params: p, result, error } = msg;

      // 服务端反向请求
      if (id != null && method) {
        if (submitted) bumpIdle();
        if (method === 'session/request_permission') {
          const optionId = pickAllowOption(p);
          if (optionId) {
            write({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId } } });
            return;
          }
        }
        write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported client request' } });
        return;
      }

      // RPC 响应
      if (id != null) {
        if (submitted) bumpIdle();
        // 1. 握手初始化阶段
        if (id === initReq) {
          if (error) {
            if (isAuthError(error)) return finish('failed', AGY_LOGIN_ERR, true);
            return finish('fallback', String(error.message ?? 'initialize failed'));
          }
          if (t.resume) {
            resumeReq = request('session/resume', { sessionId: t.resume, cwd: t.cwd, mcpServers });
          } else {
            newReq = request('session/new', { cwd: t.cwd, mcpServers });
          }
          return;
        }

        if (id === resumeReq) {
          if (error) {
            if (isAuthError(error)) return finish('failed', AGY_LOGIN_ERR, true);
            const emsg = String(error.message ?? '');
            if (isMediaBudgetError(emsg) && tryMediaReset()) return;
            if (isMissingSessionError(emsg)) {
              t.emit({ kind: 'notice', text: 'Gemini 接不上上一轮的会话，带着近期记录重开一个' });
              effectivePrompt = opts.freshPrompt;
              newReq = request('session/new', { cwd: t.cwd, mcpServers });
              return;
            }
            return finish('fallback', emsg || 'session/resume failed');
          }
          return onSessionReady(result);
        }

        if (id === newReq) {
          if (error) {
            if (isAuthError(error)) return finish('failed', AGY_LOGIN_ERR, true);
            return finish(submitted ? 'failed' : 'fallback', String(error.message ?? 'session/new failed'));
          }
          return onSessionReady(result);
        }

        if (id === setModelReq) {
          if (error) {
            if (isAuthError(error)) return finish('failed', AGY_LOGIN_ERR, true);
            if (error.code === -32601) return finish('fallback', 'session/set_model unsupported');
            return finish('failed', String(error.message ?? `设置模型 ${t.model} 失败`));
          }
          actualModel = t.model;
          return startPrompt();
        }

        // 2. 插话 prompt 自身报错（例如 -32601 不支持并发插话）：必须先于 superseded 检查，避免把出错节点误当成交棒
        const pendingSelf = pendingSteers.get(id);
        if (pendingSelf && error) {
          clearTimeout(pendingSelf.timer);
          pendingSteers.delete(id);
          const prevId = pendingSelf.prevPromptId;
          const nextHandoff = superseded.get(id);
          if (error.code === -32601) {
            ack(pendingSelf.steerId, '此版本 Gemini 不支持插话', true);
          } else {
            ack(pendingSelf.steerId, String(error.message ?? ENDED));
          }
          if (nextHandoff) {
            // 链条中间节点失败：把 prev -> id -> next 缝合成 prev -> next，确保旧 prompt 结算时准确确认 next
            superseded.delete(id);
            if (superseded.has(prevId)) {
              superseded.set(prevId, nextHandoff);
              const nextPending = pendingSteers.get(nextHandoff.newPromptId);
              if (nextPending) nextPending.prevPromptId = prevId;
            }
            return;
          }
          const prevStillAlive = superseded.delete(prevId);
          if (activePromptId === id) {
            if (prevStillAlive) {
              activePromptId = prevId;
              return;
            }
            const emsg = String(error.message ?? 'Gemini 这一轮失败了');
            if (isMediaBudgetError(emsg) && tryMediaReset()) return;
            return finish('failed', emsg);
          }
          return;
        }

        // 3. 已被新插话接替的旧 prompt 返回（接力交棒）
        const handoff = superseded.get(id);
        if (handoff) {
          superseded.delete(id);
          if (result?.usage) addUsage(st, result.usage, t, id);
          const pending = pendingSteers.get(handoff.newPromptId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingSteers.delete(handoff.newPromptId);
            ack(pending.steerId);
          }
          return;
        }

        // 4. 当前活跃 prompt（或追问 JSON 的 retryReqId）结算
        if (id === activePromptId) {
          if (pendingSelf) {
            clearTimeout(pendingSelf.timer);
            pendingSteers.delete(id);
            ack(pendingSelf.steerId);
          }
          if (result?.usage) addUsage(st, result.usage, t, id);
          if (t.signal.aborted) {
            return finish('cancelled');
          }
          if (timedOut) {
            return finish('failed', timeoutErr);
          }
          if (!cancelling && !cut && lateCancel && result?.stopReason === 'cancelled') {
            const text = lateCancel;
            lateCancel = undefined;
            flushText();
            activePromptId = request('session/prompt', { sessionId: acpSessionId, prompt: [{ type: 'text', text }] });
            bumpIdle();
            return;
          }
          if (cancelling || (result?.stopReason === 'cancelled' && !cut)) {
            return finish('cancelled');
          }
          if (cut) {
            // 被「立即发送」打断的那一条返回了：同一会话接着发
            const { items, steps, timer } = cut;
            clearTimeout(timer);
            cut = undefined;
            flushText();
            for (const callId of cutTools) toolDone(callId, false, CUT_RESULT);
            for (const x of items) steeredTexts.push(x.text);
            activePromptId = request('session/prompt', {
              sessionId: acpSessionId,
              prompt: [{ type: 'text', text: cutText(items.map((x) => x.text).join('\n\n'), steps) }],
            });
            for (const x of items) ack(x.id);
            return;
          }
          if (error) {
            const emsg = String(error.message ?? 'Gemini 这一轮失败了');
            if (isMediaBudgetError(emsg) && tryMediaReset()) return;
            return finish('failed', emsg, isAuthError(error));
          }
          const candidateLast = curText.trim() || st.last || '';
          if (terminalMediaBudgetError(candidateLast)) {
            if (tryMediaReset()) return;
            flushText();
            return finish('failed', candidateLast, false);
          }
          flushText();

          // 如果是追问 JSON 的这一步结束了
          if (retrying && id === retryReqId) {
            // 如果追问没产出新有效 JSON，保持之前状态
            if (st.last === beforeRetryLast) {
              // no-op
            }
            return finish('completed');
          }

          // 结论没按约定 JSON 格式交回：同一进程直接追问一次
          const report = st.last ? parseFinal(st.last) : undefined;
          if (!report && !terminalQuota(st.last) && !t.readOnly && opts.retryAsk && !retrying) {
            retrying = true;
            t.onSteer?.(undefined);
            failPendingSteers(ENDED);
            beforeRetryLast = st.last;
            retryReqId = request('session/prompt', {
              sessionId: acpSessionId,
              prompt: [{ type: 'text', text: opts.retryAsk }],
            });
            activePromptId = retryReqId;
            bumpIdle();
            return;
          }

          return finish('completed');
        }
        return;
      }

      // 服务端流式通知（session/update）
      if (method !== 'session/update') return;
      if (!acpSessionId || (p?.sessionId && p.sessionId !== acpSessionId)) return;
      bumpIdle();
      t.onActivity?.();
      const u = p?.update;
      if (!u || typeof u !== 'object') return;

      switch (u.sessionUpdate) {
        case 'usage_update':
          if (Number.isSafeInteger(u.used) && u.used >= 0 && Number.isSafeInteger(u.size) && u.size > 0)
            t.emit({ kind: 'context', tokens: u.used, max: u.size, percent: Math.round(100 * u.used / u.size) });
          return;
        case 'agent_message_chunk': {
          const chunk = typeof u.content?.text === 'string' ? u.content.text : '';
          if (!chunk) return;
          const msgId = String(u.messageId ?? 'default');
          if (curMsgId !== undefined && curMsgId !== msgId) flushText();
          curMsgId = msgId;
          curText += chunk;
          return;
        }
        case 'agent_thought_chunk':
          // 思考中算在干活（上面已调 onActivity），不写进最终正文
          return;
        case 'tool_call': {
          flushText();
          const callId = String(u.toolCallId ?? `acp-tool-${seenTools.size + 1}`);
          const rawName = String(u.name ?? '');
          const rawArgs = (
            u.rawInput && typeof u.rawInput === 'object'
              ? u.rawInput
              : u.args && typeof u.args === 'object'
                ? u.args
                : {}
          ) as Record<string, unknown>;
          if (!seenTools.has(callId)) {
            seenTools.add(callId);
            activeTools.set(callId, Date.now());
            const mapped = geminiTool(rawName, rawArgs);
            if (turnTools.length < 20) turnTools.push(mapped.input.file_path ? `${mapped.name}(${mapped.input.file_path})` : mapped.name);
            t.emit({ kind: 'tool', id: callId, name: mapped.name, input: mapped.input });
            running.set(callId, stepOf(mapped.name, mapped.input as Record<string, unknown>));
            opts.onToolState?.(callId, false);
          }
          if (u.status === 'completed' || u.status === 'failed') {
            const r = extractAcpToolResult(u);
            toolDone(callId, r.ok, r.output);
          }
          return;
        }
        case 'tool_call_update': {
          const callId = String(u.toolCallId ?? '');
          if (!callId) return;
          if (!seenTools.has(callId)) {
            flushText();
            seenTools.add(callId);
            activeTools.set(callId, Date.now());
            const rawName = String(u.name ?? '');
            const rawArgs = (
              u.rawInput && typeof u.rawInput === 'object'
                ? u.rawInput
                : u.args && typeof u.args === 'object'
                  ? u.args
                  : {}
            ) as Record<string, unknown>;
            const mapped = geminiTool(rawName, rawArgs);
            if (turnTools.length < 20) turnTools.push(mapped.input.file_path ? `${mapped.name}(${mapped.input.file_path})` : mapped.name);
            t.emit({ kind: 'tool', id: callId, name: mapped.name, input: mapped.input });
            running.set(callId, stepOf(mapped.name, mapped.input as Record<string, unknown>));
            opts.onToolState?.(callId, false);
          } else if (u.status !== 'completed' && u.status !== 'failed' && activeTools.has(callId)) {
            activeTools.set(callId, Date.now());
          }
          if (u.status === 'completed' || u.status === 'failed') {
            const r = extractAcpToolResult(u);
            toolDone(callId, r.ok, r.output);
          }
          return;
        }
      }
    });
  });
}
