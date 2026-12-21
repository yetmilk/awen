import { randomUUID } from 'node:crypto';
import type { PeerAgentMessage, PeerAwenRun, PeerCommand } from '../../shared/collaboration';
import type { SessionEventBody, SessionState } from '../../shared/protocol';
import type { ToolResult } from './leadcodex';
import type { PeerCall } from './peer-model';
import type { Runner } from './runner';
import { ProjectTools } from './peer-tools';
import { PeerFail } from './peer-gemini';

type Host = { abort: AbortController; pending: Map<string, (result: ToolResult) => void> };
type Guest = { session: string; call?: (msg: Extract<PeerCommand, { t: 'peer_call' }>) => void; finish?: (r: Extract<PeerCommand, { t: 'peer_end' }>) => void };
type RunModel = (model: string, prompt: string, abort: AbortController, call: PeerCall) => Promise<string>;
/** 别人的 Awen 借这台电脑跑一轮（peer-awen.ts + peer-model.ts） */
type RunAwen = (msg: PeerAwenRun, abort: AbortController, call: PeerCall) => Promise<string>;
type Job = (abort: AbortController, call: PeerCall) => Promise<string>;

/** 要项目主人逐次确认的工具（和 relay/src/collaboration.ts 的 REVIEW 一致）：等人点确认不按执行超时算 */
const REVIEW_TOOLS = new Set(['apply_patch', 'run_test']);
/** 单次工具调用多久没回算超时：执行（对方电脑上最多 60 秒）留 115 秒；要人确认的留 10 分钟 */
export const PEER_CALL_WAIT = { run: 115000, review: 10 * 60000 };
export const PEER_STOP_TEXT = {
  review: '等你确认超时：改文件、跑测试要你在事项里点确认，10 分钟没确认，这一轮停了。发一句“继续”可以接着做；不想每次确认，可以在共享授权里选总是允许',
  call: '对方电脑执行工具超时，这一轮停了',
  turn: '这一轮跑得太久，到了时间上限，停了',
  stopped: '模型端已停止',
};

export class PeerAgent {
  private hosts = new Map<string, Host>();
  private guests = new Map<string, Guest>();
  constructor(private runner: Pick<Runner,'enqueue'|'stop'>, private send: (m: PeerAgentMessage) => void, private model: RunModel, private awen?: RunAwen) {}
  get busy() { return this.hosts.size > 0; }

  receive(msg: PeerCommand) {
    const id = msg.turn;
    switch (msg.t) {
      case 'peer_prepare': {
        if (this.guests.has(id)) return;
        const g: Guest = { session: msg.sessionId };
        this.guests.set(id, g);
        this.runner.enqueue({ sessionId: msg.sessionId, projectId: msg.projectId, workspace: msg.workspace, text: '',
          peerRun: (cwd, signal, emit) => this.tools(id, g, cwd, signal, emit),
          peerCleanup: () => this.guests.delete(id) });
        break;
      }
      case 'peer_call': return this.guests.get(id)?.call?.(msg);
      case 'peer_end': return this.guests.get(id)?.finish?.(msg);
      case 'peer_model':
        if (!this.hosts.has(id)) void this.run(id, (abort, call) => this.model(msg.model, msg.prompt, abort, call));
        break;
      case 'peer_awen': {
        if (this.hosts.has(id)) return;
        const awen = this.awen;
        if (!awen) return this.send({ t: 'peer_end', turn: id, error: true, text: '对方电脑端版本太旧，不支持借给 Awen' });
        void this.run(id, (abort, call) => awen(msg, abort, call), true);
        break;
      }
      case 'peer_reply': this.hosts.get(id)?.pending.get(msg.call)?.({ text: msg.text, isError: msg.error }); break;
      case 'peer_cancel': this.hosts.get(id)?.abort.abort(); break;
    }
  }
  disconnected() {
    for (const h of this.hosts.values()) h.abort.abort();
    for (const g of this.guests.values()) this.runner.stop(g.session);
    this.guests.clear();
  }
  private async run(turn: string, job: Job, awen = false) {
    const h: Host = { abort: new AbortController(), pending: new Map() };
    this.hosts.set(turn, h);
    const signal = h.abort.signal;
    // Awen 借来的一轮 relay 那边 6 分钟算超时
    let why = '';
    const stop = (reason: string) => { why ||= reason; h.abort.abort(); };
    const timeout = setTimeout(() => stop(PEER_STOP_TEXT.turn), (awen ? 7 : 31) * 60000);
    signal.addEventListener('abort', () => {
      for (const finish of h.pending.values()) finish({ text: '协作已结束', isError: true });
    }, { once: true });
    try {
      const text = await job(h.abort, (tool, args) => new Promise(resolve => {
        if (signal.aborted) return resolve({ text: '已停止', isError: true });
        const call = randomUUID();
        const review = !awen && REVIEW_TOOLS.has(tool);
        const timer = setTimeout(() => stop(review ? PEER_STOP_TEXT.review : PEER_STOP_TEXT.call), review ? PEER_CALL_WAIT.review : PEER_CALL_WAIT.run);
        h.pending.set(call, result => { clearTimeout(timer); h.pending.delete(call); resolve(result); });
        this.send({ t: 'peer_call', turn, call, tool, args });
      }));
      if (!signal.aborted) this.send({ t: 'peer_end', turn, text: text.slice(0, 32000) });
    } catch (err) {
      // 原始错误可能包含本机路径、命令行或账号信息：只有 PeerFail（固定说法）原样交回
      if (!signal.aborted) this.send({ t: 'peer_end', turn, error: true, text: err instanceof PeerFail ? err.message + '。没有改用 API Key。'
        : awen ? '借来的模型没跑成，请对方检查订阅登录、型号和额度。没有改用 API Key。' : '协作模型运行失败，请对方检查订阅登录、模型和额度。没有改用 API Key。' });
    } finally {
      clearTimeout(timeout);
      if (signal.aborted) this.send({ t: 'peer_end', turn, error: true, text: why || PEER_STOP_TEXT.stopped });
      h.abort.abort();
      this.hosts.delete(turn);
    }
  }

  private async tools(turn: string, guest: Guest, cwd: string, signal: AbortSignal, emit: (e: SessionEventBody) => void): Promise<SessionState> {
    if (signal.aborted || this.guests.get(turn) !== guest) return 'stopped';
    const project = new ProjectTools(cwd);
    const stop = new AbortController();
    const live = AbortSignal.any([signal, stop.signal]);
    const seen = new Set<string>();
    let queue = Promise.resolve();
    const end = await new Promise<Extract<PeerCommand, { t: 'peer_end' }> | undefined>(resolve => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
      guest.finish = resolve;
      guest.call = m => {
        if (seen.has(m.call)) return;
        seen.add(m.call);
        queue = queue.then(async () => {
          if (live.aborted) return;
          emit({ kind: 'tool', id: m.call, name: m.tool, input: m.args });
          let text: string, error = false;
          try { text = (await project.call(m.tool, m.args, live)).slice(0, 32000); }
          catch (err) {
            const e = err as NodeJS.ErrnoException;
            error = true;
            text = e.code || e.name === 'ZodError' ? '参数无效或项目文件不可访问' : e.message.slice(0, 300);
          }
          if (live.aborted) return;
          emit({ kind: 'tool_result', id: m.call, output: text, ok: !error });
          this.send({ t: 'peer_reply', turn, call: m.call, text, error });
        });
      };
      this.send({ t: 'peer_ready', turn });
    });
    stop.abort();
    await queue;
    if (signal.aborted || !end) return 'stopped';
    if (end.error) { emit({ kind: 'error', message: end.text }); return 'error'; }
    emit({ kind: 'text', text: end.text });
    const status = /^需要确认[：:]/.test(end.text) ? 'needs_decision' : /^受阻[：:]/.test(end.text) ? 'blocked' : 'done';
    emit({ kind: 'report', status, text: end.text.slice(0, 300) });
    return 'idle';
  }
}
