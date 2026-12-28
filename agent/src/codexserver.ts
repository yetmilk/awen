// 每个工人每轮独享一个 stdio app-server。只有 turn/start 之前才允许退回 exec，避免重复执行。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { CodexCmd } from './codex';
import type { CodexTurn } from './codexrun';
import { CUT_GRACE_MS, CUT_RESULT, cutText, stepOf, type Step } from './cutin';

/** cut：用户 / Awen 点的「立即发送」，打断正在跑的命令（cutin.ts） */
export type Steer = (id: string, text: string, cut?: boolean) => void;
const input = (text: string) => [{ type: 'text', text }];
const ended = 'Codex 这一轮已结束，没能确认插话';

/** 将两种协议的工具和消息事件统一，复用时间线和结论解析。 */
function itemEvent(item: any) {
  const types: Record<string, string> = {
    agentMessage: 'agent_message', commandExecution: 'command_execution',
    fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search',
  };
  return {
    ...item, type: types[item.type], exit_code: item.exitCode, aggregated_output: item.aggregatedOutput,
    changes: item.changes?.map((c: any) => ({ path: c.path, kind: c.kind?.type ?? c.kind })),
  };
}

export function runServer(t: CodexTurn, cmd: CodexCmd, env: NodeJS.ProcessEnv, config: string[], prompt: string,
  outputSchema: object, apiKey: string | undefined, event: (ev: any) => void): Promise<'fallback' | 'completed' | 'failed'> {
  return new Promise(resolve => {
    // app-server 不读取 exec 专用的 CODEX_API_KEY。密钥只通过管道传入，不覆盖电脑上的登录。
    if (apiKey) config.push('-c', 'cli_auth_credentials_store="ephemeral"');
    const child = spawn(cmd.cmd, [...cmd.pre, 'app-server', ...config], { cwd: t.cwd, env, windowsHide: true });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let submitted = false, closed = false, threadId = '', turnId = '', tail = '';
    let seq = 0;
    let previousTotal = -1;
    const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    const pending = new Map<number, { id: string; timer: NodeJS.Timeout }>();
    /** 还没结束的工具：step 是第几次模型回复里开始 / 又去等的。最近那一步的才是“正在等的”，更早的是特意留在后台的 */
    const running = new Map<string, { step: number; processId?: string; what: Step }>();
    let step = 0, usageSeen = false;
    const touch = () => {
      if (usageSeen) step++;
      usageSeen = false;
      return step;
    };
    const front = () => [...running].filter(([, r]) => r.step === step);
    /** Codex 收下了、模型还没读到的插话（读到时会来一条 userMessage）。打断这一轮时 Codex 会丢掉它们，要并进新一轮；cut：点的是「立即发送」 */
    const unread = new Map<string, { text: string; cut: boolean }>();
    /** 正在打断：等这一轮停下、命令停掉，再带着这些消息在同一个 thread 开新一轮 */
    let cut: { items: { id: string; text: string }[]; steps: Step[]; kills: Set<number>; left: boolean; stopped: boolean; start?: number; late: { id: string; text: string }[]; timer: NodeJS.Timeout } | undefined;
    /** 等手上这一步自己做完的「立即发送」 */
    let grace: { items: { id: string; text: string }[]; timer: NodeJS.Timeout } | undefined;
    const ack = (id: string, reason?: string) => t.emit({ kind: 'inject', id, ok: !reason, ...(reason ? { reason } : {}) });
    const startup = setTimeout(() => finish('Codex 启动超时'), 45_000);
    const abort = () => finish('已停止');
    function finish(error?: string) {
      if (closed) return;
      closed = true;
      clearTimeout(startup);
      t.signal.removeEventListener('abort', abort);
      t.onSteer?.(undefined);
      for (const { id, timer } of pending.values()) {
        clearTimeout(timer);
        ack(id, ended);
      }
      pending.clear();
      clearTimeout(grace?.timer);
      clearTimeout(cut?.timer);
      for (const { id } of [...(grace?.items ?? []), ...(cut?.items ?? []), ...(cut?.late ?? [])]) ack(id, ended);
      grace = cut = undefined;
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      if (!submitted) return resolve('fallback');
      if (error) event({ type: 'turn.failed', error: { message: error } });
      resolve(error ? 'failed' : 'completed');
    }
    function write(msg: object) {
      if (!closed) child.stdin.write(JSON.stringify(msg) + '\n');
    }
    function request(method: string, params: object) {
      write({ id: ++seq, method, params });
      return seq;
    }
    /** 手上这一步过了一会儿还没做完：停掉这一轮和它正在等的命令 */
    const cutNow = () => {
      const items = grace?.items ?? [];
      clearTimeout(grace?.timer);
      grace = undefined;
      if (closed || cut || (!items.length && ![...unread.values()].some((x) => x.cut))) return;
      const now = front();
      if (!now.length) {
        for (const x of items) steer(x.id, x.text, true);
        return;
      }
      const steps = now.map(([, r]) => r.what);
      const what = steps.some((s) => s.command) ? 'command' as const : 'step' as const;
      for (const x of items) t.emit({ kind: 'inject_cutting', id: x.id, what });
      request('turn/interrupt', { threadId, turnId });
      const kills = new Set(now.flatMap(([, r]) => (r.processId ? [request('thread/backgroundTerminals/terminate', { threadId, processId: r.processId })] : [])));
      cut = { items, steps, kills, left: false, stopped: false, late: [], timer: setTimeout(() => finish('Codex 没能打断当前这一步'), 20_000) };
    };
    /** 停干净了：同一个 thread 开新一轮 */
    const restart = () => {
      if (!cut?.stopped || cut.kills.size || cut.start) return;
      // Codex 不一定给被停的工具补结果：补上，时间线不留着“还在跑”
      for (const [id] of front()) {
        running.delete(id);
        event({ type: 'item.completed', item: { id, type: 'command_execution', exit_code: 1, status: 'failed', aggregated_output: CUT_RESULT } });
      }
      const text = [...unread.values(), ...cut.items].map((x) => x.text).join('\n\n');
      unread.clear();
      cut.start = request('turn/start', { threadId, input: input(cutText(text, cut.steps, cut.left ? '这个版本的 Codex 停不掉那条命令，它可能还在后台跑，不需要就先停掉。' : '')), outputSchema });
    };
    const steer: Steer = (id, text, now) => {
      if (closed || !turnId) return ack(id, ended);
      if (cut) return void (cut.start ? cut.late : cut.items).push({ id, text }); // 新一轮还没开起来：开起来再送
      if (now && front().length) {
        grace ??= { items: [], timer: setTimeout(cutNow, CUT_GRACE_MS) };
        return void grace.items.push({ id, text });
      }
      unread.set(id, { text, cut: !!now });
      const key = request('turn/steer', { threadId, expectedTurnId: turnId, input: input(text) });
      const timer = setTimeout(() => {
        if (pending.delete(key)) unread.delete(id), ack(id, 'Codex 未在规定时间内确认插话');
      }, 30_000);
      pending.set(key, { id, timer });
    };
    child.stderr.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-500); });
    child.once('error', e => finish(e.message));
    child.stdin.on('error', e => finish(e.message));
    child.once('close', () => finish(tail.trim() || 'Codex 在本轮结束前退出'));
    t.signal.addEventListener('abort', abort, { once: true });
    if (t.signal.aborted) return abort();
    const init = request('initialize', { clientInfo: { name: 'awen', title: 'Awen', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    let login: number | undefined, threadRequest: number | undefined, turnRequest: number | undefined;
    lines.on('line', line => {
      if (closed) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const { id, method, params: p, result, error } = msg;
      if (id != null && method) {
        // 不替用户响应交互或授权请求，也不能让服务端无限等待。
        write({ id, error: { code: -32601, message: 'Unsupported client request' } });
        return;
      }
      if (id != null) {
        const sent = pending.get(id);
        if (sent) {
          clearTimeout(sent.timer);
          pending.delete(id);
          if (error || result?.turnId !== turnId) unread.delete(sent.id);
          if (error?.code === -32601)
            return t.emit({ kind: 'inject', id: sent.id, ok: false, unsupported: true, reason: '此版本 Codex 不支持插话' });
          if (!error && result?.turnId === turnId) return ack(sent.id);
          return ack(sent.id, String(error?.message || ended));
        }
        if (cut?.kills.delete(id)) {
          if (error) cut.left = true;
          return restart();
        }
        if (cut && id === cut.start) {
          const next = result?.turn?.id;
          if (!next) return finish(error?.message || 'Codex 没有返回轮次');
          turnId = next;
          clearTimeout(cut.timer);
          const { items, late } = cut;
          cut = undefined;
          for (const x of items) ack(x.id);
          for (const x of late) steer(x.id, x.text);
          return;
        }
        if (id !== init && id !== login && id !== threadRequest && id !== turnRequest) return;
        if (error) return finish(error.message || 'Codex 请求失败');
        if (id === init) {
          write({ method: 'initialized' });
          if (apiKey) {
            login = request('account/login/start', { type: 'apiKey', apiKey });
            return;
          }
        }
        if (id === init || id === login) {
          threadRequest = request(t.resume ? 'thread/resume' : 'thread/start', {
            ...(t.resume ? { threadId: t.resume } : {}), cwd: t.cwd, model: t.model,
            approvalPolicy: 'never', sandbox: 'danger-full-access',
          });
        } else if (id === threadRequest) {
          threadId = result?.thread?.id;
          if (!threadId || (t.resume && threadId !== t.resume)) return finish('Codex 会话不匹配');
          submitted = true;
          turnRequest = request('turn/start', { threadId, input: input(prompt), outputSchema });
        } else if (id === turnRequest) {
          turnId = result?.turn?.id;
          if (!turnId) return finish('Codex 没有返回轮次');
          clearTimeout(startup);
          t.onSteer?.(steer, turnId);
          event({ type: 'thread.started', thread_id: threadId, steerTurnId: turnId });
        }
        return;
      }
      if (!turnId || p?.threadId !== threadId || (p.turnId && p.turnId !== turnId)) return;
      // 这一轮的任何通知（输出增量、思考进度……）都算工人还在动，哪怕不进时间线（activity.ts）
      t.onActivity?.();
      if ((method === 'item/started' || method === 'item/completed') && p.item) {
        const item = itemEvent(p.item);
        if (method === 'item/completed') {
          if (cut && running.has(p.item.id)) item.aggregated_output = CUT_RESULT;
          running.delete(p.item.id);
        } else if (item.type === 'command_execution' || item.type === 'mcp_tool_call') {
          running.set(p.item.id, { step: touch(), processId: p.item.processId ?? undefined,
            what: stepOf(item.type === 'mcp_tool_call' ? String(p.item.tool ?? '') : 'Bash', p.item) });
          // 在想的时候点的「立即发送」还没读到就又跑起命令：照样打断
          if (!cut && [...unread.values()].some((x) => x.cut)) grace ??= { items: [], timer: setTimeout(cutNow, CUT_GRACE_MS) };
        } else if (p.item.type === 'userMessage') {
          const said = JSON.stringify(p.item.content ?? '');
          for (const [id, x] of unread) if (said.includes(JSON.stringify(x.text).slice(1, -1))) unread.delete(id);
        }
        event({ type: method.replace('/', '.'), item });
        if (grace && !front().length) cutNow();
      } else if (method === 'item/commandExecution/terminalInteraction') {
        // 又去等之前开的那条命令
        const r = running.get(p.itemId);
        if (r) r.step = touch();
      } else if (method === 'thread/compacted') {
        t.emit({ kind: 'compression' });
      } else if (method === 'thread/tokenUsage/updated') {
        // total 包含续聊之前的轮次。只累计本轮各次请求，跳过重复通知。
        usageSeen = true;
        const { total, last } = p.tokenUsage ?? {};
        if (!last || !total || total.totalTokens === previousTotal) return;
        previousTotal = total.totalTokens;
        t.onUsage?.(String(total.totalTokens), { input_tokens: last.inputTokens, cached_input_tokens: last.cachedInputTokens, output_tokens: last.outputTokens });
        const max = p.tokenUsage.modelContextWindow;
        if (max > 0 && Number.isFinite(last.totalTokens))
          t.emit({ kind: 'context', tokens: last.totalTokens, max, percent: Math.round(100 * last.totalTokens / max) });
        usage.input_tokens += last.inputTokens;
        usage.cached_input_tokens += last.cachedInputTokens;
        usage.output_tokens += last.outputTokens;
        event({ type: 'usage', usage });
      } else if (method === 'turn/completed' && p.turn?.id === turnId) {
        if (cut && !cut.start) {
          cut.stopped = true;
          return restart();
        }
        finish(p.turn.status === 'completed' ? undefined : p.turn.error?.message || 'Codex 本轮未完成');
      }
    });
  });
}
