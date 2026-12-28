// Awen（聊天、后台判断、整理记忆）选了 Gemini 型号时：用这台电脑的 Antigravity CLI（agy）跑一轮（relay 选了 gemini-…、这台电脑报了 secretary_gemini 才会发过来）。
// 和 Codex 那条路（leadcodex.ts）一样：每一轮都是新会话，relay 拼好的输入原样交给它；工具走本地工具桥（startBridge + LEAD_MCP_SRC），
// agy 把它当一个 stdio MCP 服务器 errand 连上，调用再走 supervisor 的 sup_call 交给 relay 执行。
// 提速（2026-12-20）：
// - 进程提前起好（agywarm.ts）：agy 起进程要 16～20 秒，有 pool 时拿备用进程用，没有才现起。每个进程只跑一轮、一个新会话。
// - 话说完就收工（roundend.ts）：relay 在 post_message 的结果里说 end，这一批调用跑完就结束进程，不再等它多调一次模型写收尾。
// 隔离（不改你自己的 agy 设置）：
// - 工作目录是进程自己的临时目录，errand 服务器写在它的 .agents/mcp_config.json（agy 的工作区 MCP 配置），用完连目录一起删掉。
// - 权限只放行 errand 的工具和读本进程的图片目录（--settings 的 permissions.allow）；不加 --dangerously-skip-permissions，
//   所以 agy 自带的跑命令、写文件等工具在无头模式下要确认就直接拒掉。
// - agy 没有换系统提示的开关：身份、谁说了算写在这一轮输入的最前面。
import fs from 'node:fs';
import path from 'node:path';
import type { SupImage } from '../../shared/protocol';
import type { EffortLevel } from '../../shared/effort';
import type { AgentConfig } from './config';
import { findGemini, geminiAccount, geminiEnv, type GeminiCmd } from './gemini';
import { geminiError, mapGeminiEvent, newGeminiState } from './geminirun';
import { mediaBudgetError, writeCompressedSupImage } from './geminimedia';
import { codexNetFail, type BridgeTool, type LeadCodexResult, type ToolResult } from './leadcodex';
import { AgyPool, AgyProc, agyArgs, agyKey, agyMcpConfig, agySettings, type AgySpec } from './agywarm';
import { nativeSearch } from './awenhands';
import { BatchEnd } from './roundend';
import { tokenUsage } from './workguard';

export const geminiToolsNote = (tools: readonly { name: string }[]) => `\n\n## 在 Antigravity CLI 里跑\n你现在由 Antigravity CLI 跑：能用的是 errand 这个 MCP 服务器的工具（按本轮提供的工具和上面的规则操作）${nativeSearch(tools) ? '和自带的联网搜索 search_web' : ''}。`;

/** 本轮工作区的 MCP 配置（.agents/mcp_config.json） */
export const leadGeminiMcp = agyMcpConfig;
/** 本轮的 --settings：只放行 errand 的工具（和读图片目录） */
export const leadGeminiSettings = agySettings;
/** agy 的参数（消息从 stdin 交） */
export const leadGeminiArgs = agyArgs;

export interface LeadGeminiRun {
  cfg: AgentConfig;
  model: string;
  /** 思考强度：agy 的型号 ID 自带强度（…-high / -low），这里不另外传 */
  effort?: EffortLevel;
  system: string;
  prompt: string;
  images?: SupImage[];
  tools: BridgeTool[];
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  signal: AbortSignal;
  /** 用了自带的联网搜索 */
  onSearch?: (query: string) => void;
  /** 续聊：接着这个 agy 会话（prompt 是增量输入，系统提示前几轮已经给过，不再带） */
  resume?: string;
  /** 热备池（supervisor 持有）；不给就现起 */
  pool?: AgyPool;
  /** 话说完就收工：invoke 收到 relay 的 end 时调 end.request()（supervisor 建好传进来） */
  end?: BatchEnd;
  /** 测试用 */
  cmd?: GeminiCmd;
  /** 测试用：额外的环境变量 */
  env?: Record<string, string>;
  /** 不从电脑端的环境继承，只用这一份（协作用，见 peer-gemini.ts）；env 照样叠在上面 */
  baseEnv?: NodeJS.ProcessEnv;
  /** 换掉默认的 --settings（见 AgySpec.settings） */
  settings?: unknown;
  /** 用自定义 agent 跑（见 AgySpec.agent）：系统提示在 agent 文件里，输入里不再带 system */
  agent?: { name: string; md: string };
  /** 进程用自己的空 HOME，只链接这些登录文件（见 AgySpec.homeFiles） */
  homeFiles?: string[];
  /** 语音通话流式文本增量回调 */
  onTextDelta?: (delta: string) => void;
  /** 复用一个活着的同会话 agy 进程（通话多轮保活，0ms 启动） */
  liveProc?: AgyProc;
  /** 本轮结束后是否保持 agy 进程存活供下一句通话复用 */
  keepAlive?: boolean;
  /** end 触发后优雅等待 agy 落盘退出的超时（默认 8000ms） */
  graceMs?: number;
}

export interface LeadGeminiResult extends LeadCodexResult {
  /** 用的是提前起好的进程 */
  warm?: boolean;
  /** 话说完就收工了（没等 CLI 自己结束） */
  cut?: boolean;
  /** 模型调用次数、合计耗时（agy 报的每段回复的 duration） */
  steps?: { index: number; input: number; cached: number; output: number; thinking: number }[];
  modelCalls?: number;
  modelMs?: number;
  /** agy 的会话 id（续聊用） */
  session?: string;
  /** 实际交给模型的输入字数 */
  inputChars?: number;
  /** 续聊接不上（会话找不到、一个字没出就失败了）：supervisor 改用全量输入开新会话 */
  resumeFailed?: boolean;
  /** 通话保活模式保留下来的活进程 */
  keptProc?: AgyProc;
  /** 被打断取消 */
  canceled?: boolean;
}

/** 这一轮要用的进程规格 */
export function leadGeminiSpec(o: Pick<LeadGeminiRun, 'model' | 'tools' | 'env' | 'resume' | 'baseEnv' | 'settings' | 'agent' | 'homeFiles'>, cmd: GeminiCmd): { spec: AgySpec; key: string } {
  const env = o.baseEnv ? { ...o.baseEnv, NO_BROWSER: 'true', ...o.env } : geminiEnv(o.env);
  const spec: AgySpec = { cmd, model: o.model, tools: o.tools, env, ...(o.resume ? { resume: o.resume } : {}), ...(o.settings ? { settings: o.settings } : {}), ...(o.agent ? { agent: o.agent } : {}), ...(o.homeFiles ? { homeFiles: o.homeFiles } : {}) };
  return { spec, key: agyKey(spec, geminiAccount() ?? '') };
}

/** 跑一轮 */
export async function runLeadGemini(o: LeadGeminiRun): Promise<LeadGeminiResult> {
  const cmd = o.cmd ?? findGemini(o.cfg);
  if (!cmd) return { ok: false, model: o.model, error: '这台电脑没装 Antigravity CLI（设置 → AI 模型 → 模型账号和额度 → Gemini → 在电脑上安装），这轮用不了 Gemini 型号' };
  const { spec, key } = leadGeminiSpec(o, cmd);
  const live = o.liveProc?.reusable ? o.liveProc : undefined;
  const spare = live ?? o.pool?.take(spec, key);
  const first = await once(o, spare ?? (await AgyProc.start(spec, key)), !!spare);
  // 续聊接不上：不再现起一个接着试，直接交回 supervisor 用全量输入开新会话（新会话有热备进程）
  if (o.resume && first.retryCold) {
    const { retryCold: _r, ...rest } = first;
    return { ...rest, resumeFailed: true };
  }
  // 热备进程一个字都没出就失败了（备着的时候登录过期、网络换了）：现起一个重跑一次
  if (first.retryCold && !o.signal.aborted) {
    console.warn(`[agywarm] 备用进程没跑起来（${first.error ?? '?'}），现起一个重跑`);
    return once(o, await AgyProc.start(spec, key), false);
  }
  return first;
}

async function once(o: LeadGeminiRun, p: AgyProc, warm: boolean): Promise<LeadGeminiResult & { retryCold?: boolean }> {
  let kept = false;
  try {
    const refs: string[] = [];
    (o.images ?? []).forEach((x, i) => {
      const saved = writeCompressedSupImage(x, p.imgDir, `img-${i + 1}`);
      if (!saved) return;
      refs.push(`- ${saved}：${typeof x.label === 'string' && x.label ? x.label : `\`${x.path}\``}`);
    });
    const imgNote = refs.length ? `\n\n用户附了图片（按顺序，用 view_file 看）：\n${refs.join('\n')}` : '';
    // 续聊或同进程多轮保活：身份和规则在第一轮里给过了，这一轮只交增量输入
    const prompt = o.resume || o.agent || p.turns > 0 ? `${o.prompt}${imgNote}` : `${o.system}${geminiToolsNote(o.tools)}\n\n---\n\n${o.prompt}${imgNote}`;
    const st = { ...newGeminiState(), resumed: !!o.resume || p.turns > 0 };
    const completed = new Set<number>();
    const steps: NonNullable<LeadGeminiResult['steps']> = [];
    let calls = 0;
    let modelMs = 0;
    let lastResp = -1;
    const streamSeen = new Map<number, string>();
    // 通话保活模式不主动强杀进程，让它出 result 后保留给下一句零延迟复用
    const end = o.keepAlive ? undefined : o.end;
    let cut = false;
    // 话说完收工：先关 stdin 优雅等待 agy 落盘自然退出（超时才强杀），避免强杀打断会话落盘导致下轮续聊缓存归零
    let cutDone: (r: { code: number | null; errTail: string; needsLogin?: boolean; keptAlive?: boolean }) => void = () => {};
    const cutP = new Promise<{ code: number | null; errTail: string; needsLogin?: boolean; keptAlive?: boolean }>((r) => (cutDone = r));
    end?.bindEnd(() => {
      cut = true;
      void p.gracefulStop(o.graceMs ?? 8000).then((r) => cutDone(r));
    });
    const r = await Promise.race([cutP, p.run({
      prompt,
      call: o.call,
      signal: o.signal,
      keepAlive: o.keepAlive,
      onEvent: (ev) => {
        const u = ev?.event === 'step_update' ? ev.step_update : undefined;
        if (u?.step_type === 'tool') {
          const id = String(u.step_index);
          if (u.state === 'DONE') end?.done(id);
          else end?.started(id);
        } else if (u?.step_type === 'agent_response') {
          const i = Number(u.step_index);
          // 工具之后又开始了一段回复：是新的一次模型调用
          if (i !== lastResp) {
            lastResp = i;
            end?.newOutput();
          }
          if (o.onTextDelta && typeof u.text_delta === 'string' && u.text_delta) {
            const prev = streamSeen.get(i) ?? '';
            const cur = prev && u.text_delta.startsWith(prev) ? u.text_delta : prev + u.text_delta;
            const add = cur.slice(prev.length);
            streamSeen.set(i, cur);
            if (add) o.onTextDelta(add);
          }
          if (u.state === 'DONE' && (!Number.isInteger(i) || !completed.has(i))) {
            if (Number.isInteger(i)) completed.add(i);
            calls++;
            if (typeof u.duration_seconds === 'number') modelMs += u.duration_seconds * 1000;
            // 每段回复自带用量，整轮的数由 mapGeminiEvent 把它们加起来
            const g = u.usage;
            if (g) {
              steps.push({ index: Number.isInteger(i) ? i : calls, input: g.input_tokens ?? 0,
                cached: g.cache_read_tokens ?? 0, output: g.output_tokens ?? 0, thinking: g.thinking_tokens ?? 0 });
            }
          }
        }
        mapGeminiEvent(ev, o.model, (e) => { if (e.kind === 'tool' && e.name === 'WebSearch') o.onSearch?.(String((e.input as { query?: unknown })?.query ?? '')); }, st);
      },
    })]);
    const model = st.model || o.model;
    const usage = st.usage ? tokenUsage(st.usage) : undefined;
    const stats = { ...(steps.length ? { steps } : {}), warm, inputChars: prompt.length, ...(st.session ? { session: st.session } : {}), ...(calls ? { modelCalls: calls, modelMs: Math.round(modelMs) } : {}) };
    if (o.signal.aborted) return { ok: false, canceled: true, error: '已停止', model, usage, ...stats };
    // 话说完就收工：进程是这边结束的，这一轮的话已经由 post_message 发出去了
    if (cut) return { ok: true, usage, text: '', model, cut: true, ...stats };
    const mediaErr = mediaBudgetError({ error: st.error, last: st.last, errTail: r.code !== 0 ? r.errTail : undefined });
    if (mediaErr) st.error = mediaErr;
    if (r.code === 0 && !st.error) {
      if (o.keepAlive && r.keptAlive && p.reusable) kept = true;
      return { ok: true, usage, text: (st.last ?? '').slice(0, 4000), model, ...stats, ...(kept ? { keptProc: p } : {}) };
    }
    const why = st.error ?? (r.errTail.trim().split('\n').filter((l) => l.trim() && !/^\s+at /.test(l)).slice(-3).join(' ').slice(0, 300) || `Antigravity CLI 退出（${r.code}）`);
    const net = codexNetFail(why);
    // 模型一个字没出、一个工具没调（没有副作用）：可以放心换个进程 / 换全量重来
    const silent = !r.needsLogin && !calls && !st.tools.size && !st.last;
    const retryCold = warm && silent;
    const resumeFailed = !!o.resume && !net && (silent || !!mediaErr);
    return { ok: false, model, usage, error: net ? `连不上 Gemini：${why}` : geminiError(why), ...(net ? { engineDown: 'google' } : {}), ...stats, ...(retryCold ? { retryCold } : {}), ...(resumeFailed ? { resumeFailed } : {}) };
  } finally {
    o.end?.bindEnd(undefined);
    if (!kept) void p.dispose();
  }
}
