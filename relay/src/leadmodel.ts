// 事项执行会话的默认模型（设置里的 models.lead / leadEffort，沿用“负责 AI”时期的字段名）和型号编号的小工具（纯逻辑，server.ts 接线）：
// - Claude 型号用 Claude Code 跑；OpenAI 型号用 Codex 跑。
// - 秘书 create_task 的 model 参数怎么换成原始型号编号（resolveLeadModel）；别名换成最新的原始编号（rawModelId）。
import type { EffortLevel } from '../../shared/effort';
import { providerOf } from '../../shared/routing';

/** Codex 报了网络错 / 额度不足（ECONNRESET 之类）：这台电脑多久内不再用 Codex */
export const CODEX_HOLD_MS = 10 * 60_000;

export interface LeadModelSettings {
  models?: { lead?: string };
  leadEffort?: EffortLevel;
}

export const isCodex = (model: string | undefined) => !!model && providerOf(model) === 'openai';
/** Gemini 型号：用电脑上的 Antigravity CLI 跑（agent/src/geminirun.ts） */
export const isGemini = (model: string | undefined) => !!model && providerOf(model) === 'google';
/** 不是 Claude 跑的（Codex / Gemini）：Claude 账号、额度那一套都不适用 */
export const otherEngine = (model: string | undefined) => isCodex(model) || isGemini(model);

/** 事项执行会话想用的模型 / 思考强度：事项自己选的 → 设置里的默认 → def */
export function leadWant(task: { leadModel?: string; leadEffort?: EffortLevel } | undefined, s: LeadModelSettings | undefined, def: string): { model: string; effort?: EffortLevel } {
  const model = task?.leadModel || s?.models?.lead || def;
  const effort = task?.leadModel ? task.leadEffort : (task?.leadEffort ?? s?.leadEffort);
  return { model, ...(effort ? { effort } : {}) };
}

/** Codex 不通时顶上的 Claude 型号：设置里的默认是 Claude 就用它，否则用 def */
export function claudeFallback(s: LeadModelSettings | undefined, def: string): string {
  const m = s?.models?.lead;
  return m && !isCodex(m) && !isGemini(m) ? m : def;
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
