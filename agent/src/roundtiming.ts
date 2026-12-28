// Awen 一轮的分段计时（电脑端）：收到 sup_run → 等空位 → 调起 CLI → init（子进程 + 登录 + MCP 连接）→ 模型调用 / 工具调用 → 结束。
// 结束时 agent.log 写一行 [timing]，.local/timing/awen.jsonl 追加一行 JSON（超过 5MB 轮转一份 .1），timing 随 sup_done 交给 relay。
// 只记时间、次数、工具名、模型名，不记提示词、回复和工具参数。
import fs from 'node:fs';
import path from 'node:path';
import type { TokenUsage } from '../../shared/protocol';
import type { AwenAgentTiming, AwenToolStat } from '../../shared/awentiming';
import { fmtMs, fmtTools } from '../../shared/awentiming';
import { LOCAL_DIR } from './appdir';

export const TIMING_DIR = path.join(LOCAL_DIR, 'timing');
const TIMING_MAX = 5 * 1024 * 1024;

/** 追加一行 JSON；超过上限先把旧的挪成 .1（只留一份） */
export function appendTimingLine(rec: object, dir = TIMING_DIR, file = 'awen.jsonl', max = TIMING_MAX) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, file);
    try {
      if (fs.statSync(f).size > max) fs.renameSync(f, f + '.1');
    } catch {}
    fs.appendFileSync(f, JSON.stringify(rec) + '\n');
  } catch {}
}

type SdkMsg = { type: string; subtype?: string; parent_tool_use_id?: string | null; message?: unknown; mcp_servers?: { name: string; status: string }[]; duration_ms?: number; duration_api_ms?: number; num_turns?: number };

export class RoundTimer {
  readonly recvAt = Date.now();
  private t0 = performance.now();
  private slotWaitMs?: number;
  private attempts = 0;
  private spawnAt?: number;
  private initMs?: number;
  private mcp?: string;
  private firstOutMs?: number;
  private firstTextMs?: number;
  private lastTextAt?: number;
  private maxTextGapMs = 0;

  textDelta() {
    const now = this.now();
    this.firstTextMs ??= Math.round(now - this.t0);
    if (this.lastTextAt != null) this.maxTextGapMs = Math.max(this.maxTextGapMs, Math.round(now - this.lastTextAt));
    this.lastTextAt = now;
  }

  private initAt?: number;
  // 模型调用：从“轮到模型”（init / 工具结果回来）到这次调用最后一条 assistant 消息
  private waitingSince?: number;
  private curId?: string;
  private curStart = 0;
  private curEnd = 0;
  private modelCalls = 0;
  private modelMs = 0;
  private tools = new Map<string, AwenToolStat>();
  private sdk: { sdkMs?: number; apiMs?: number; turns?: number } = {};
  private ext: { warm?: boolean; cut?: boolean; modelCalls?: number; modelMs?: number; continued?: boolean; inputChars?: number; steps?: AwenAgentTiming['steps'] } = {};

  constructor(
    readonly roundId: string,
    readonly trigger: string,
    readonly model: string,
    readonly engine: AwenAgentTiming['engine'] = 'claude',
  ) {}

  private now() {
    return performance.now();
  }

  slotWaited() {
    this.slotWaitMs = Math.round(this.now() - this.t0);
  }

  /** 调起一次 CLI（重开也调） */
  spawned() {
    this.attempts++;
    this.spawnAt = this.now();
    this.initAt = undefined;
    this.firstOutMs = undefined;
    this.curId = undefined;
    this.waitingSince = undefined;
  }

  /** 看一条 SDK 消息（只看类型和 id，不看内容） */
  observe(m: SdkMsg) {
    const now = this.now();
    if (m.type === 'system' && m.subtype === 'init') {
      this.initAt = now;
      if (this.spawnAt != null) this.initMs = Math.round(now - this.spawnAt);
      if (Array.isArray(m.mcp_servers)) this.mcp = m.mcp_servers.map((s) => `${s.name}:${s.status}`).join(',').slice(0, 80);
      this.waitingSince = now;
      return;
    }
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      if (this.firstOutMs == null && this.initAt != null) this.firstOutMs = Math.round(now - this.initAt);
      const id = (m.message as { id?: string } | undefined)?.id ?? `n${this.modelCalls}`;
      if (id !== this.curId) {
        this.closeCall();
        this.curId = id;
        this.curStart = this.waitingSince ?? now;
      }
      this.curEnd = now;
      return;
    }
    if (m.type === 'user' && !m.parent_tool_use_id) {
      // 工具结果回来了：上一次模型调用结束，下一次从这里算起
      this.closeCall();
      this.waitingSince = now;
      return;
    }
    if (m.type === 'result') {
      this.closeCall();
      this.sdk = { sdkMs: m.duration_ms, apiMs: m.duration_api_ms, turns: m.num_turns };
    }
  }

  private closeCall() {
    if (this.curId == null) return;
    this.modelCalls++;
    this.modelMs += Math.max(0, this.curEnd - this.curStart);
    this.curId = undefined;
  }

  /** 引擎自己报的（agy：用没用热备进程、模型调用次数）；提前收工 */
  external(e: { warm?: boolean; cut?: boolean; modelCalls?: number; modelMs?: number; continued?: boolean; inputChars?: number; steps?: AwenAgentTiming['steps'] }) {
    for (const [k, v] of Object.entries(e)) if (v !== undefined) (this.ext as Record<string, unknown>)[k] = v;
  }

  /** 一次工具调用（发给 relay 到收到回复） */
  tool(name: string, ms: number, failed: boolean) {
    const t = this.tools.get(name) ?? { name, n: 0, ms: 0 };
    t.n++;
    t.ms += Math.round(ms);
    if (failed) t.fail = (t.fail ?? 0) + 1;
    this.tools.set(name, t);
  }

  /** 结束：算好、写日志，返回随 sup_done 发的 timing */
  finish(r: { ok: boolean; error?: string; model?: string; usage?: TokenUsage }): AwenAgentTiming {
    this.closeCall();
    const tools = [...this.tools.values()];
    const toolMs = tools.reduce((s, t) => s + t.ms, 0);
    const toolCalls = tools.reduce((s, t) => s + t.n, 0);
    const timing: AwenAgentTiming = {
      engine: this.engine,
      recvAt: this.recvAt,
      totalMs: Math.round(this.now() - this.t0),
      ...(this.slotWaitMs ? { slotWaitMs: this.slotWaitMs } : {}),
      ...(this.attempts ? { attempts: this.attempts } : {}),
      ...(this.initMs != null ? { initMs: this.initMs } : {}),
      ...(this.mcp ? { mcp: this.mcp } : {}),
      ...(this.firstTextMs != null ? { firstTextMs: this.firstTextMs, maxTextGapMs: this.maxTextGapMs } : {}),
      ...(this.firstOutMs != null ? { firstOutMs: this.firstOutMs } : {}),
      ...(this.modelCalls ? { modelCalls: this.modelCalls, modelMs: Math.round(this.modelMs) } : this.ext.modelCalls ? { modelCalls: this.ext.modelCalls, modelMs: Math.round(this.ext.modelMs ?? 0) } : {}),
      ...(this.ext.warm !== undefined ? { warm: this.ext.warm } : {}),
      ...(this.ext.cut ? { cut: true } : {}),
      ...(this.ext.continued !== undefined ? { continued: this.ext.continued } : {}),
      ...(this.ext.steps?.length ? { steps: this.ext.steps.slice(0, 100) } : {}),
      ...(this.ext.inputChars != null ? { inputChars: this.ext.inputChars } : {}),
      ...(toolCalls ? { toolCalls, toolMs, tools } : {}),
      ...(this.sdk.sdkMs != null ? { sdkMs: Math.round(this.sdk.sdkMs) } : {}),
      ...(this.sdk.apiMs != null ? { apiMs: Math.round(this.sdk.apiMs) } : {}),
      ...(this.sdk.turns != null ? { turns: this.sdk.turns } : {}),
    };
    const model = r.model || this.model;
    console.log(timingLine(this.roundId, this.trigger, model, timing, r));
    appendTimingLine({ at: new Date().toISOString(), roundId: this.roundId, trigger: this.trigger, model, ok: r.ok, ...(r.ok ? {} : { error: String(r.error ?? '').slice(0, 120) }), ...(r.usage ? { usage: r.usage } : {}), ...timing });
    return timing;
  }
}

/** agent.log 里的一行：[timing] awen r=1a2b3c4d user model=opus 总 12.3s｜等空位 - 起 CLI→init 1.8s 首条输出 3.2s｜模型 4 次 8.1s｜工具 3 次 2.0s（…）｜api 7.9s 轮数 4｜成功 */
export function timingLine(roundId: string, trigger: string, model: string, t: AwenAgentTiming, r: { ok: boolean; error?: string }): string {
  const parts = [
    `[timing] awen r=${roundId.slice(0, 8)} ${trigger} ${t.engine}/${model} 总 ${fmtMs(t.totalMs)}`,
    [t.continued ? '续聊' : '', t.inputChars != null ? `输入 ${t.inputChars} 字` : '', t.warm !== undefined ? (t.warm ? '热备进程' : '现起进程') : '', t.slotWaitMs ? `等空位 ${fmtMs(t.slotWaitMs)}` : '', t.attempts && t.attempts > 1 ? `起了 ${t.attempts} 次` : '', t.initMs != null ? `起 CLI→init ${fmtMs(t.initMs)}` : '', t.mcp ? `mcp ${t.mcp}` : '', t.firstOutMs != null ? `首条输出 ${fmtMs(t.firstOutMs)}` : ''].filter(Boolean).join(' '),
    t.modelCalls ? `模型 ${t.modelCalls} 次 ${fmtMs(t.modelMs)}` : '',
    t.toolCalls ? `工具 ${t.toolCalls} 次 ${fmtMs(t.toolMs)}（${fmtTools(t.tools)}）` : '工具 0 次',
    t.apiMs != null || t.turns != null ? `api ${fmtMs(t.apiMs)} 轮数 ${t.turns ?? '-'}` : '',
    t.cut ? '话说完收工' : '',
    r.ok ? '成功' : `失败：${String(r.error ?? '').slice(0, 80)}`,
  ];
  return parts.filter(Boolean).join('｜');
}
