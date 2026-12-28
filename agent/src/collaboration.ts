import { randomUUID } from 'node:crypto';
import { PEER_CALL_MAX_S, PEER_CUT, PEER_HOLD, PeerReplies, PEER_IMAGE_MAX, PEER_REVIEW_LATE, PEER_WAIT_S, peerNeedsReview, type PeerAgentMessage, type PeerAwenRun, type PeerCommand, type PeerHeld, type PeerRef, type PeerScope } from '../../shared/collaboration';
import type { SessionEventBody, SessionState } from '../../shared/protocol';
import type { ToolResult } from './leadcodex';
import type { PeerCall } from './peer-model';
import type { Runner } from './runner';
import type { AgentConfig, ProjectConfig } from './config';
import { ITEM_TOOLS, PeerExec, describeHost, isExecTool } from './peer-exec';
import { ProjectTools } from './peer-tools';
import { peerSources } from './peer-refs';
import { PeerFail } from './peer-gemini';

type Host = { awen: boolean; /** 发出去还没等到结果的，断线后重发 */ sent: Map<string, PeerAgentMessage>; abort: AbortController; pending: Map<string, (result: ToolResult) => void>; /** 不用确认的调用各自的超时计时 */ timers: Set<NodeJS.Timeout> };
type Guest = { session: string; /** 发过的准备好了，断线后重发 */ ready?: PeerAgentMessage; disconnectReason?: string; /** 已经收到结果，正在收尾 */ ended?: boolean; signal?: AbortSignal; call?: (msg: Extract<PeerCommand, { t: 'peer_call' }>) => void; finish?: (r: Extract<PeerCommand, { t: 'peer_end' }>) => void };
type RunModel = (model: string, prompt: string, abort: AbortController, call: PeerCall, scope?: PeerScope) => Promise<string>;
/** 别人的 Awen 借这台电脑跑一轮（peer-awen.ts + peer-model.ts） */
type RunAwen = (msg: PeerAwenRun, abort: AbortController, call: PeerCall) => Promise<string>;
type Job = (abort: AbortController, call: PeerCall) => Promise<string>;

/** 单次工具调用多久没回算超时：执行（对方电脑上最多 60 秒）留 115 秒；要人确认的留 10 分钟。
 *  full：给了全部工具的，命令一次最多等 9 分钟就先返回；真没回来只退回这一次的错误，不停整轮（比 Codex、Gemini 自己的 660 秒短） */
export const PEER_CALL_WAIT = { run: 115000, review: 10 * 60000, full: PEER_CALL_MAX_S * 1000 };
/** 一轮最多多久：只防失控，正常由 relay 先收（relay/src/collaboration.ts PEER_TURN） */
const TURN_MS = 12.5 * 3600_000;
export const PEER_STOP_TEXT = {
  review: PEER_REVIEW_LATE,
  call: '对方电脑执行工具超时，这一轮停了',
  turn: '这一轮跑得太久，到了时间上限，停了',
  stopped: '模型端已停止',
  disconnected: PEER_CUT.server,
};

/** 时间线上按发起人自己的型号那样显示（网页 app.js 认 Bash、WebFetch 和 mcp__errand__…） */
function toolEvent(name: string, args: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  return { name: name === 'run_command' ? 'Bash' : name === 'open_page' ? 'WebFetch' : ITEM_NAMES.has(name) ? 'mcp__errand__' + name : name, input: args };
}
const ITEM_NAMES = new Set(ITEM_TOOLS.map(t => t.name));

export class PeerAgent {
  private hosts = new Map<string, Host>();
  private guests = new Map<string, Guest>();
  /** 刚跑完的：结果可能丢在断线里，连回来再报一遍 */
  private ended = new Map<string, { msg: PeerAgentMessage; at: number }>();
  /** 断线时在跑的，等服务器说还算不算数 */
  private waiting = new Set<string>();
  private hold?: NodeJS.Timeout;
  constructor(private runner: Pick<Runner,'enqueue'|'stop'>, private send: (m: PeerAgentMessage) => void, private model: RunModel, private awen?: RunAwen, private cfg?: AgentConfig) {}
  get busy() { return this.hosts.size > 0; }

  receive(msg: PeerCommand) {
    if (msg.t === 'peer_held') return this.held(msg);
    const id = msg.turn;
    switch (msg.t) {
      case 'peer_prepare': {
        if (this.guests.has(id)) return;
        for (const [old, x] of this.guests) if (x.session === msg.sessionId) this.cut(old); // 同一个会话又来新的一轮：断线时留着的旧一轮不算数了
        const g: Guest = { session: msg.sessionId };
        this.guests.set(id, g);
        this.runner.enqueue({ sessionId: msg.sessionId, projectId: msg.projectId, workspace: msg.workspace, text: '',
          peerRun: (cwd, signal, emit, project, branch) => this.tools(id, g, cwd, signal, emit, project, msg.refs, branch),
          peerCut: () => g.disconnectReason,
          peerCleanup: () => this.guests.delete(id) });
        break;
      }
      case 'peer_call': return this.guests.get(id)?.call?.(msg);
      case 'peer_end': {
        const g = this.guests.get(id);
        if (g?.finish) { g.ended = true; g.finish(msg); }
        return;
      }
      case 'peer_model':
        if (!this.hosts.has(id)) void this.run(id, (abort, call) => this.model(msg.model, msg.prompt, abort, call, msg.scope), false, msg.scope);
        break;
      case 'peer_awen': {
        if (this.hosts.has(id)) return;
        const awen = this.awen;
        if (!awen) return this.send({ t: 'peer_end', turn: id, error: true, text: '对方电脑端版本太旧，不支持借给 Awen' });
        void this.run(id, (abort, call) => awen(msg, abort, call), true);
        break;
      }
      case 'peer_reply': {
        const h = this.hosts.get(id);
        h?.pending.get(msg.call)?.({ text: msg.text, isError: msg.error, ...(msg.image ? { image: msg.image } : {}) });
        // 项目电脑逐个执行：一次发出去很多个时，前面的有结果就说明还在干活，后面排队的重新计时
        for (const timer of h?.timers ?? []) timer.refresh();
        break;
      }
      case 'peer_cancel': this.hosts.get(id)?.abort.abort(); break;
    }
  }
  /** 断线：这几轮先留着（模型接着想、命令接着跑），连回来由服务器定还算不算数；等太久就照断线停掉。Awen 借的一轮很短，直接停 */
  disconnected() {
    for (const h of this.hosts.values()) if (h.awen) h.abort.abort();
    for (const id of this.live()) this.waiting.add(id);
    if (this.waiting.size) this.hold ??= setTimeout(() => this.settle(new Set()), PEER_HOLD.agent).unref();
  }
  /** 连上、报过 hello 了：等服务器回 peer_held；老服务器不会回，等一下就照断线停掉 */
  connected() {
    if (!this.waiting.size) return;
    clearTimeout(this.hold);
    this.hold = setTimeout(() => this.settle(new Set()), PEER_HOLD.reply).unref();
  }
  /** hello 里报的：还在跑的，和刚跑完、结果可能没送到的 */
  live(): string[] {
    this.prune();
    return [...[...this.hosts].filter(([, h]) => !h.awen && !h.abort.signal.aborted).map(([id]) => id),
      ...[...this.guests].filter(([, g]) => !g.ended && !g.signal?.aborted).map(([id]) => id), ...this.ended.keys()];
  }
  private prune() {
    for (const [id, e] of this.ended) if (Date.now() - e.at > 3 * 60000) this.ended.delete(id);
  }
  private held(msg: PeerHeld) {
    const keep = new Set(msg.turns);
    this.settle(keep);
    for (const id of keep) {
      for (const m of this.hosts.get(id)?.sent.values() ?? []) this.send(m);
      const ready = this.guests.get(id)?.ready, end = this.ended.get(id);
      if (ready) this.send(ready);
      if (end) this.send(end.msg);
    }
  }
  /** 等的那几轮有结论了：不在 keep 里的停掉 */
  private settle(keep: Set<string>) {
    clearTimeout(this.hold);
    this.hold = undefined;
    for (const id of this.waiting) if (!keep.has(id)) this.cut(id);
    this.waiting.clear();
  }
  private cut(id: string) {
    this.hosts.get(id)?.abort.abort();
    const g = this.guests.get(id);
    if (!g || g.ended || g.signal?.aborted) return; // 结果已经到了就照常交上去；用户点过停止的还是停止，不算断线
    g.disconnectReason = PEER_STOP_TEXT.disconnected;
    this.guests.delete(id);
    this.runner.stop(g.session);
  }
  private async run(turn: string, job: Job, awen = false, scope?: PeerScope) {
    const h: Host = { awen, sent: new Map(), abort: new AbortController(), pending: new Map(), timers: new Set() };
    const finish = (msg: PeerAgentMessage) => { this.prune(); if (!awen) this.ended.set(turn, { msg, at: Date.now() }); this.send(msg); };
    this.hosts.set(turn, h);
    const signal = h.abort.signal;
    // Awen 借来的一轮 relay 那边 6 分钟算超时
    let why = '';
    const stop = (reason: string) => { why ||= reason; h.abort.abort(); };
    const timeout = setTimeout(() => stop(PEER_STOP_TEXT.turn), awen ? 7 * 60000 : TURN_MS);
    signal.addEventListener('abort', () => {
      for (const finish of h.pending.values()) finish({ text: '协作已结束', isError: true });
    }, { once: true });
    try {
      const text = await job(h.abort, (tool, args) => new Promise(resolve => {
        if (signal.aborted) return resolve({ text: '已停止', isError: true });
        const call = randomUUID();
        const review = !awen && scope !== 'full' && peerNeedsReview(tool, args);
        // 每次问我的：等确认照旧 10 分钟，多留的是允许以后跑命令的时间
        const timer = setTimeout(() => (scope && !review ? h.pending.get(call)?.({ text: '这次没等到结果，可能还在对方电脑上执行。先核对现在的样子，再决定要不要重做', isError: true })
          : stop(review ? PEER_STOP_TEXT.review : PEER_STOP_TEXT.call)), review ? PEER_CALL_WAIT.review + (scope ? 40000 : 0) : scope ? PEER_CALL_WAIT.full : PEER_CALL_WAIT.run);
        if (!awen && !review) h.timers.add(timer);
        h.pending.set(call, result => { clearTimeout(timer); h.timers.delete(timer); h.pending.delete(call); h.sent.delete(call); resolve(result); });
        const msg: PeerAgentMessage = { t: 'peer_call', turn, call, tool, args };
        if (!awen) h.sent.set(call, msg);
        this.send(msg);
      }));
      if (!signal.aborted) finish({ t: 'peer_end', turn, text: text.slice(0, 32000) });
    } catch (err) {
      // 真实原因只留在出借方这台电脑的日志里，不然出了事查不到
      if (!signal.aborted) console.warn(`[peer] 借出去的一轮没跑成 turn=${turn}：${String((err as Error)?.message ?? err).slice(0, 500)}`);
      // 原始错误可能包含本机路径、命令行或账号信息：只有 PeerFail（固定说法）原样交回
      if (!signal.aborted) finish({ t: 'peer_end', turn, error: true, text: err instanceof PeerFail ? err.message + '。没有改用 API Key。'
        : awen ? '借来的模型没跑成，请对方检查订阅登录、型号和额度。没有改用 API Key。' : '协作模型运行失败，请对方检查订阅登录、模型和额度。没有改用 API Key。' });
    } finally {
      clearTimeout(timeout);
      if (signal.aborted) (why ? finish : this.send)({ t: 'peer_end', turn, error: true, text: why || PEER_STOP_TEXT.stopped }); // 被掐掉的不算跑完：不留着补报
      h.abort.abort();
      this.hosts.delete(turn);
    }
  }

  private async tools(turn: string, guest: Guest, cwd: string, signal: AbortSignal, emit: (e: SessionEventBody) => void,
      owner?: ProjectConfig, refs?: PeerRef[], branch?: string): Promise<SessionState> {
    if (signal.aborted || this.guests.get(turn) !== guest) return 'stopped';
    const exec = new PeerExec({ cwd, sessionId: guest.session, project: owner?.path, branch, cfg: this.cfg, emit: e => { if (!signal.aborted) emit(e); } });
    const project = new ProjectTools(cwd, {}, owner && refs ? await peerSources(owner, cwd, refs) : [], exec);
    if (signal.aborted || this.guests.get(turn) !== guest) return 'stopped';
    guest.signal = signal;
    const stop = new AbortController();
    const live = AbortSignal.any([signal, stop.signal]);
    const seen = new Set<string>();
    const replies = new PeerReplies();
    let queue: Promise<void> = Promise.resolve();
    const running = new Set<Promise<void>>();
    const end = await new Promise<Extract<PeerCommand, { t: 'peer_end' }> | undefined>(resolve => {
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
      guest.finish = resolve;
      guest.call = m => {
        if (seen.has(m.call)) { // 断线后重发的：做完了补发结果，在做的做完自然会发，不重新执行
          const again = replies.again(turn, m.call);
          return again && this.send(again);
        }
        seen.add(m.call);
        const work = async () => {
          if (live.aborted) return;
          emit({ kind: 'tool', id: m.call, ...toolEvent(m.tool, m.args) });
          let r: ToolResult;
          try {
            const limit = m.limit ?? PEER_CALL_MAX_S - 15;
            // 等确认用掉的时间已经扣了：命令少等一会儿先回编号，别的到点没做完也先回编号
            const args = m.scope && ['run_command', 'command_output'].includes(m.tool) ? { ...m.args, wait_sec: Math.min(typeof m.args.wait_sec === 'number' ? m.args.wait_sec : PEER_WAIT_S, Math.max(1, limit - 5)) } : m.args;
            r = await exec.within(project.use(m.tool, args, live, m.scope), limit * 1000);
          }
          catch (err) {
            const e = err as NodeJS.ErrnoException;
            r = { isError: true, text: e.name === 'ZodError' ? '参数不对：' + (JSON.parse(e.message) as { path: unknown[]; message: string }[]).map(x => `${x.path.join('.')} ${x.message}`).join('；').slice(0, 300)
              : e.code && !m.scope ? '参数无效或项目文件不可访问' : e.message.slice(0, 600) };
          }
          if (live.aborted) return;
          const text = r.text.slice(0, 32000);
          const image = r.image && r.image.data.length <= PEER_IMAGE_MAX ? r.image : undefined;
          emit({ kind: 'tool_result', id: m.call, output: text, ok: !r.isError });
          const reply = { t: 'peer_reply' as const, turn, call: m.call, text: r.image && !image ? text + '\n（图太大，没带上画面）' : text, error: !!r.isError, ...(image ? { image } : {}) };
          replies.add(reply);
          this.send(reply);
        };
        // 文件逐个来；命令、网页这些等前面的文件改完就开始，自己不占着队：长命令跑着时还能读文件、看输出、停命令
        if (isExecTool(m.tool)) { const p = queue.then(work); running.add(p); void p.finally(() => running.delete(p)); }
        else queue = queue.then(work);
      };
      this.send(guest.ready = { t: 'peer_ready', turn, env: describeHost(cwd) });
    });
    stop.abort();
    await exec.close();
    await queue;
    if (guest.disconnectReason) return 'error'; // 原因由 runner 在收尾时报（peerCut）：还在准备目录时断的也一样
    if (signal.aborted || !end) return 'stopped';
    if (end.error) { emit({ kind: 'error', message: end.text }); return 'error'; }
    emit({ kind: 'text', text: end.text });
    if (exec.reported) return 'idle';
    const status = /^需要确认[：:]/.test(end.text) ? 'needs_decision' : /^受阻[：:]/.test(end.text) ? 'blocked' : 'done';
    emit({ kind: 'report', status, text: end.text.slice(0, 4000) }); // 网页突出显示的是这条声明，别截成半句；4000 是 relay 的上限
    return 'idle';
  }
}
