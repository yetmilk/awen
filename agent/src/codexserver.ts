// 每个工人每轮独享一个 stdio app-server。只有 turn/start 之前才允许退回 exec，避免重复执行。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { CodexCmd } from './codex';
import type { CodexTurn } from './codexrun';

export type Steer = (id: string, text: string) => void;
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
    const steer: Steer = (id, text) => {
      if (closed || !turnId) return ack(id, ended);
      const key = request('turn/steer', { threadId, expectedTurnId: turnId, input: input(text) });
      const timer = setTimeout(() => {
        if (pending.delete(key)) ack(id, 'Codex 未在规定时间内确认插话');
      }, 30_000);
      pending.set(key, { id, timer });
    };
    child.stderr.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-500); });
    child.once('error', e => finish(e.message));
    child.stdin.on('error', e => finish(e.message));
    child.once('close', () => finish(tail.trim() || 'Codex 在本轮结束前退出'));
    t.signal.addEventListener('abort', abort, { once: true });
    if (t.signal.aborted) return abort();
    const init = request('initialize', { clientInfo: { name: 'awen', title: 'Awen', version: '1.0.0' } });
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
          if (error?.code === -32601)
            return t.emit({ kind: 'inject', id: sent.id, ok: false, unsupported: true, reason: '此版本 Codex 不支持插话' });
          if (!error && result?.turnId === turnId) return ack(sent.id);
          return ack(sent.id, String(error?.message || ended));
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
        event({ type: method.replace('/', '.'), item: itemEvent(p.item) });
      } else if (method === 'thread/tokenUsage/updated') {
        // total 包含续聊之前的轮次。只累计本轮各次请求，跳过重复通知。
        const { total, last } = p.tokenUsage ?? {};
        if (!last || !total || total.totalTokens === previousTotal) return;
        previousTotal = total.totalTokens;
        usage.input_tokens += last.inputTokens;
        usage.cached_input_tokens += last.cachedInputTokens;
        usage.output_tokens += last.outputTokens;
        event({ type: 'usage', usage });
      } else if (method === 'turn/completed' && p.turn?.id === turnId) {
        finish(p.turn.status === 'completed' ? undefined : p.turn.error?.message || 'Codex 本轮未完成');
      }
    });
  });
}
