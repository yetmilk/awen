// Awen 一轮的全链路分段耗时（relay 这边）：消息到达 → 排队（等上一轮 / 等电脑 / 等判断轮空位）→ 拼输入 → 取附件 → 发给电脑端
// → 电脑端（它自己量的分段随 sup_done 带回来，见 shared/awentiming.ts、agent/src/roundtiming.ts）→ 回到 relay。
// 每轮结束写一行 [timing] 日志（journald），DATA_DIR/timing/awen.jsonl 追加一行 JSON（超过 10MB 轮转一份 .1），按 roundId 和电脑端 agent.log 对得上。
// 只记时间、次数、类型、模型名，不记消息内容。
import fs from 'node:fs';
import path from 'node:path';
import { config } from './env';
import { cleanAgentTiming, fmtMs, fmtTools, type AwenAgentTiming } from '../../shared/awentiming';

const MAX = 10 * 1024 * 1024;
/** 结束不了的（电脑端没回、relay 侧丢了）最多留多久 */
const STALE_MS = 2 * 3600_000;

export interface TimingBegin {
  acc: string;
  /** 这一轮是哪种活：user / consolidate / extract / manager / accept / voice / habits … */
  kind: string;
  model?: string;
  machine?: string;
  /** 触发这一轮的事最早是什么时候到的（你的消息、叫醒的时间）；不写就是 begin 的时间 */
  arriveAt?: number;
  /** 哪个事项（判断轮） */
  taskId?: string;
}

interface ContextSize {
  mode: 'chat' | 'background' | 'call';
  sources: string[];
  parts: Record<string, number>;
  deltaChars?: number;
  priorRounds: number;
}

interface Rec extends TimingBegin {
  context?: ContextSize;
  id: string;
  beginAt: number;
  /** 开始排队（判断轮：managerAsk 被调用时）；不写同 beginAt */
  queuedAt?: number;
  buildMs?: number;
  promptChars?: number;
  msgs?: number;
  sentAt?: number;
  attachMs?: number;
}

export interface TimingEnd {
  usage?: { cacheWrite?: number; input: number; cached: number; output: number };
  ok: boolean;
  error?: string;
  model?: string;
  timing?: unknown;
}

export interface TimingRecord {
  context?: ContextSize;
  usage?: TimingEnd['usage'];
  at: string;
  roundId: string;
  acc: string;
  kind: string;
  model?: string;
  machine?: string;
  taskId?: string;
  ok: boolean;
  error?: string;
  /** 消息到达 → 这一轮结束 */
  e2eMs: number;
  /** 消息到达 → relay 开始这一轮（等上一轮、等电脑、等判断轮空位） */
  queueMs: number;
  buildMs?: number;
  promptChars?: number;
  msgs?: number;
  /** 开始 → 真发出去（取附件 / 等附件转完） */
  attachMs?: number;
  /** 发出去 → 电脑端收到（两台机器的钟可能差一点，仅供参考） */
  dispatchMs?: number;
  /** 发出去到收回结果、减掉电脑端自己的耗时：网络来回 + 排在电脑端的队列（不受时钟差影响） */
  netMs?: number;
  agent?: AwenAgentTiming;
}

export class AwenTimings {
  private live = new Map<string, Rec>();
  constructor(
    private dir = path.join(config.dataDir, 'timing'),
    private now: () => number = Date.now,
    private log: (line: string) => void = (l) => console.log(l),
  ) {}

  begin(id: string, b: TimingBegin, queuedAt?: number) {
    this.gc();
    this.live.set(id, { ...b, id, beginAt: this.now(), ...(queuedAt ? { queuedAt } : {}) });
  }

  /** 补充：拼输入花了多久、输入多大、带了几条消息、消息最早什么时候到的 */
  note(id: string, p: Partial<Pick<Rec, 'context' | 'buildMs' | 'promptChars' | 'msgs' | 'arriveAt'>>) {
    const r = this.live.get(id);
    if (r) Object.assign(r, Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)));
  }

  /** 真发给电脑端了（取完附件之后） */
  sent(id: string) {
    const r = this.live.get(id);
    if (!r || r.sentAt) return;
    r.sentAt = this.now();
    r.attachMs = r.sentAt - r.beginAt;
  }

  end(id: string, e: TimingEnd): TimingRecord | undefined {
    const r = this.live.get(id);
    if (!r) return;
    this.live.delete(id);
    const end = this.now();
    const arrive = Math.min(r.arriveAt ?? r.queuedAt ?? r.beginAt, r.queuedAt ?? r.beginAt, r.beginAt);
    const agent = cleanAgentTiming(e.timing);
    const rec: TimingRecord = {
      ...(r.context ? { context: r.context } : {}),
      ...(e.usage ? { usage: { ...(e.usage.cacheWrite != null ? { cacheWrite: Number(e.usage.cacheWrite) } : {}), input: Number(e.usage.input), cached: Number(e.usage.cached), output: Number(e.usage.output) } } : {}),
      at: new Date(end).toISOString(),
      roundId: id,
      acc: r.acc,
      kind: r.kind,
      ...(e.model || r.model ? { model: String(e.model || r.model).slice(0, 64) } : {}),
      ...(r.machine ? { machine: r.machine } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}),
      ok: e.ok,
      ...(e.ok ? {} : { error: String(e.error ?? '').slice(0, 120) }),
      e2eMs: end - arrive,
      queueMs: r.beginAt - arrive,
      ...(r.buildMs != null ? { buildMs: r.buildMs } : {}),
      ...(r.promptChars != null ? { promptChars: r.promptChars } : {}),
      ...(r.msgs != null ? { msgs: r.msgs } : {}),
      ...(r.attachMs != null ? { attachMs: r.attachMs } : {}),
      ...(r.sentAt && agent ? { dispatchMs: agent.recvAt - r.sentAt } : {}),
      ...(r.sentAt && agent ? { netMs: Math.max(0, end - r.sentAt - agent.totalMs) } : {}),
      ...(agent ? { agent } : {}),
    };
    this.log(timingLine(rec));
    this.write(rec);
    return rec;
  }

  /** 进行中的轮数（测试用） */
  get size() {
    return this.live.size;
  }

  private gc() {
    const cut = this.now() - STALE_MS;
    for (const [id, r] of this.live) if (r.beginAt < cut) this.live.delete(id);
  }

  private write(rec: TimingRecord) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const f = path.join(this.dir, 'awen.jsonl');
      try {
        if (fs.statSync(f).size > MAX) fs.renameSync(f, f + '.1');
      } catch {}
      fs.appendFileSync(f, JSON.stringify(rec) + '\n');
    } catch {}
  }
}

/** 日志一行：[timing] awen r=1a2b3c4d acc user claude-opus@MacBook 端到端 15.2s｜排队 1.3s｜拼输入 40ms 2.3万字 3 条｜附件 0ms｜到电脑端≈120ms｜电脑端 13.5s（…）｜网络 80ms｜成功 */
export function timingLine(r: TimingRecord): string {
  const a = r.agent;
  const chars = r.promptChars == null ? '' : r.promptChars >= 10_000 ? ` ${(r.promptChars / 10_000).toFixed(1)}万字` : ` ${r.promptChars}字`;
  const agentPart = a
    ? `电脑端 ${fmtMs(a.totalMs)}（${[
        a.continued ? '续聊' : '',
        a.warm !== undefined ? (a.warm ? '热备进程' : '现起进程') : '',
        a.inputChars != null ? `实发 ${a.inputChars >= 10_000 ? `${(a.inputChars / 10_000).toFixed(1)}万字` : `${a.inputChars}字`}` : '',
        a.slotWaitMs ? `等空位 ${fmtMs(a.slotWaitMs)}` : '',
        a.attempts && a.attempts > 1 ? `起了 ${a.attempts} 次` : '',
        a.initMs != null ? `init ${fmtMs(a.initMs)}` : '',
        a.firstOutMs != null ? `首条输出 ${fmtMs(a.firstOutMs)}` : '',
        a.modelCalls ? `模型 ${a.modelCalls} 次 ${fmtMs(a.modelMs)}` : '',
        a.toolCalls ? `工具 ${a.toolCalls} 次 ${fmtMs(a.toolMs)}：${fmtTools(a.tools)}` : '工具 0 次',
        a.apiMs != null ? `api ${fmtMs(a.apiMs)}` : '',
        a.cut ? '话说完收工' : '',
      ]
        .filter(Boolean)
        .join(' ')}）`
    : '电脑端没回分段';
  return [
    `[timing] awen r=${r.roundId.slice(0, 8)} ${r.acc} ${r.kind}${r.taskId ? `(${r.taskId.slice(0, 8)})` : ''} ${r.model ?? '-'}@${r.machine ?? '-'} 端到端 ${fmtMs(r.e2eMs)}`,
    `排队 ${fmtMs(r.queueMs)}`,
    r.buildMs != null ? `拼输入 ${fmtMs(r.buildMs)}${chars}${r.msgs ? ` ${r.msgs} 条消息` : ''}` : '',
    r.attachMs ? `附件 ${fmtMs(r.attachMs)}` : '',
    r.dispatchMs != null ? `到电脑端≈${fmtMs(r.dispatchMs)}` : '',
    agentPart,
    r.netMs != null ? `网络来回 ${fmtMs(r.netMs)}` : '',
    r.ok ? '成功' : `失败：${r.error ?? ''}`,
  ]
    .filter(Boolean)
    .join('｜');
}

export const awenTimings = new AwenTimings();
