// 事项负责 AI 用哪个模型、在哪台电脑跑（纯逻辑，server.ts 接线）：
// - 每个事项可以单独选模型（TaskInfo.leadModel，原始型号编号），不选跟设置里的“负责 AI 默认模型”；随时能换，下一轮生效。
//   负责 AI 每一轮都是新会话、上下文由 relay 现拼（事项聊天、现状、工作笔记、项目规则），所以换模型 / 换引擎后记录照常延续。
// - Claude 型号照旧用 Claude Code 跑；OpenAI 型号用 Codex 跑（电脑端要有 lead_codex 功能、接入了 ChatGPT / OpenAI、网络能连上 OpenAI）。
// - 选了 Codex 但没有能连上的电脑：按设置 leadFallback——claude（默认）这一轮自动用 Claude 顶上、连上后换回；ask 停下来问你。
import type { EffortLevel } from '../../shared/effort';
import { providerOf } from '../../shared/routing';

/** 电脑端能用 Codex 跑负责 AI（agent/src/leadcodex.ts） */
export const LEAD_CODEX_FEATURE = 'lead_codex';
/** Codex 跑负责 AI 时报了网络错（ECONNRESET 之类）：这台电脑多久内不再用 Codex 跑负责 AI */
export const CODEX_HOLD_MS = 10 * 60_000;

export type LeadFallback = 'claude' | 'ask';

export interface LeadModelSettings {
  models?: { lead?: string };
  leadEffort?: EffortLevel;
  leadFallback?: LeadFallback;
}

export const isCodex = (model: string | undefined) => !!model && providerOf(model) === 'openai';

/** 这个事项的负责 AI 想用的模型 / 思考强度：事项自己选的 → 设置里的默认 → def */
export function leadWant(task: { leadModel?: string; leadEffort?: EffortLevel } | undefined, s: LeadModelSettings | undefined, def: string): { model: string; effort?: EffortLevel } {
  const model = task?.leadModel || s?.models?.lead || def;
  const effort = task?.leadModel ? task.leadEffort : (task?.leadEffort ?? s?.leadEffort);
  return { model, ...(effort ? { effort } : {}) };
}

/** Codex 不通时顶上的 Claude 型号：设置里的默认是 Claude 就用它，否则用 def */
export function claudeFallback(s: LeadModelSettings | undefined, def: string): string {
  const m = s?.models?.lead;
  return m && !isCodex(m) ? m : def;
}

/** 一台候选电脑：why 有值 = 这台不能用 Codex 跑负责 AI 的原因 */
export interface CodexCand {
  key: string;
  name: string;
  why?: string;
}

export type LeadPick =
  | { kind: 'run'; model: string; codex: boolean; machineKey?: string; fallback?: { want: string; reason: string } }
  | { kind: 'ask'; want: string; fallback: string; reason: string }
  | { kind: 'wait'; want: string; reason: string };

/** “MacBook Pro：连不上 OpenAI（ECONNRESET）；台式机：离线” */
export function codexWhy(cands: CodexCand[]): string {
  const bad = cands.filter((c) => c.why);
  return bad.length ? bad.map((c) => `${c.name}：${c.why}`).join('；') : '没有在线的电脑';
}

/**
 * 这一轮怎么跑。cands：账号下能跑负责 AI 的电脑（按优先顺序，why 为空的能用 Codex）。
 * once：你点了“这一轮先用 Claude”；waiting：你点了“等连上”（ask 模式下不再重复问，只等）。
 */
export function pickLead(o: { want: string; fallback: string; mode?: LeadFallback; once?: boolean; waiting?: boolean; cands: CodexCand[] }): LeadPick {
  if (!isCodex(o.want)) return { kind: 'run', model: o.want, codex: false };
  if (o.once) return { kind: 'run', model: o.fallback, codex: false, fallback: { want: o.want, reason: '你选了这一轮先用 Claude' } };
  const ok = o.cands.find((c) => !c.why);
  if (ok) return { kind: 'run', model: o.want, codex: true, machineKey: ok.key };
  const reason = codexWhy(o.cands);
  if ((o.mode ?? 'claude') === 'claude') return { kind: 'run', model: o.fallback, codex: false, fallback: { want: o.want, reason } };
  if (o.waiting) return { kind: 'wait', want: o.want, reason };
  return { kind: 'ask', want: o.want, fallback: o.fallback, reason };
}

export const fallbackNotice = (want: string, model: string, reason: string) =>
  `负责 AI 选的 ${want} 要用 OpenAI（Codex），现在没有能连上的电脑（${reason}）：先用 ${model} 顶上，连上后自动换回 ${want}`;
export const askNotice = (want: string, fallback: string, reason: string) =>
  `负责 AI 停下来了：选的 ${want} 要用 OpenAI（Codex），现在没有能连上的电脑（${reason}）。要改用 ${fallback}、这一轮先用它，还是等连上再跑？`;
export const backNotice = (want: string, machine: string) => `OpenAI 连上了：负责 AI 换回 ${want}（在 ${machine} 上跑）`;
export function switchNotice(from: string, to: string, effort?: string): string {
  const cross = isCodex(from) !== isCodex(to);
  const eng = cross ? `（换了引擎：${isCodex(from) ? 'Codex → Claude' : 'Claude → Codex'}）` : '';
  return `负责 AI 从 ${from} 换成 ${to}${effort ? `（思考强度：${effort}）` : ''}${eng}，下一轮生效。事项聊天、现状、工作笔记、项目规则照常带给它`;
}

/** Codex 报的错是不是网络连不上（不是额度、登录、型号不支持） */
export function isNetFail(error: unknown): boolean {
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|socket hang up|stream disconnected|error sending request|Could not resolve host|fetch failed|network error|connection (reset|refused|closed)|tls handshake|timed out/i.test(String(error ?? ''));
}

const ver = (id: string) => {
  const m = /^gpt-(\d+)(?:\.(\d+))?/i.exec(id);
  return m ? +m[1] * 1000 + +(m[2] ?? 0) : -1;
};

/**
 * 秘书 create_task 的 model 参数 → 原始型号编号：
 * 具体编号原样；“codex / openai / gpt / chatgpt”→ 在线电脑上版本最新的 Codex 型号（没有带 codex 的就最新的 gpt）；“claude”→ 不指定（用默认的 Claude）；
 * opus / sonnet / haiku 原样（Claude Code 的别名）。认不出 / 没有 OpenAI 型号返回 undefined（按默认）。
 */
export function resolveLeadModel(arg: unknown, openaiIds: string[]): string | undefined {
  const s = String(arg ?? '').trim();
  if (!s) return undefined;
  if (/^(opus|sonnet|haiku)$/i.test(s)) return s.toLowerCase();
  if (/^claude$/i.test(s)) return undefined;
  if (/^(codex|openai|gpt|chatgpt|codex 系列|openai 系列)$/i.test(s)) {
    const text = openaiIds.filter((id) => /^gpt-\d/i.test(id) && !/mini|nano|image|audio|realtime|search/i.test(id));
    const codex = text.filter((id) => /codex/i.test(id));
    const pool = codex.length ? codex : text;
    return pool.slice().sort((a, b) => ver(b) - ver(a))[0];
  }
  if (/^[\w.:-]{2,80}$/.test(s) && (/^claude-/i.test(s) || openaiIds.includes(s) || providerOf(s) === 'openai')) return s;
  return undefined;
}

/** Claude 型号编号 → 家族和版本（claude-sonnet-5-5、claude-sonnet-4-5-20250929、claude-3-5-sonnet-…） */
function claudeVer(id: string): { fam: string; v: number; dated: boolean } | null {
  const s = id.toLowerCase();
  const dated = /-\d{8}$/.test(s);
  const base = s.replace(/-\d{8}$/, '');
  let m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?$/.exec(base);
  if (m) return { fam: m[1], v: +m[2] * 100 + +(m[3] ?? 0), dated };
  m = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)$/.exec(base);
  if (m) return { fam: m[3], v: +m[1] * 100 + +(m[2] ?? 0), dated };
  return null;
}

/** 给你看的型号：opus / sonnet / haiku 这种别名换成在线电脑上报的最新原始编号（和网页上 mpResolve 一样）；列表里没有就原样 */
export function rawModelId(id: string, claudeIds: string[]): string {
  if (!/^(opus|sonnet|haiku)$/i.test(id)) return id;
  const fam = id.toLowerCase();
  let best: { id: string; v: number; dated: boolean } | null = null;
  for (const c of claudeIds) {
    const v = claudeVer(c);
    if (v?.fam === fam && (!best || v.v > best.v || (v.v === best.v && best.dated && !v.dated))) best = { id: c, ...v };
  }
  return best?.id ?? id;
}
