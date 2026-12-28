// 事项执行会话的默认模型（设置里的 models.lead / leadEffort，沿用“负责 AI”时期的字段名）和型号编号的小工具（纯逻辑，server.ts 接线）：
// - Claude 型号用 Claude Code 跑；OpenAI 型号用 Codex 跑。
// - create_task 的 model / set_my_model 的事项默认怎么换成原始型号编号（resolveLeadModel，Claude / Codex / Gemini 三家一样核对）；别名换成最新的原始编号（rawModelId）。
import type { EffortLevel } from '../../shared/effort';
import { cleanModelId, providerOf, usable, type Avail, type ProviderId } from '../../shared/routing';

/** Codex 报了网络错 / 额度不足（ECONNRESET 之类）：这台电脑多久内不再用 Codex */
export const CODEX_HOLD_MS = 10 * 60_000;
/** 只是网络没连上：过一会儿就再试，不停 10 分钟（只接了一家的人会一直等不到 Awen 回话） */
export const CODEX_NET_HOLD_MS = 45_000;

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

/** Codex 出错后这台电脑停多久不用它 */
export const codexHoldMs = (error: unknown): number => (isNetFail(error) ? CODEX_NET_HOLD_MS : CODEX_HOLD_MS);

const ver = (id: string) => {
  const m = /^gpt-(\d+)(?:\.(\d+))?/i.exec(id);
  return m ? +m[1] * 1000 + +(m[2] ?? 0) : -1;
};

/** 一家在线能用的 text 型号（按提供方的顺序，新的 / 推荐的在前） */
function textIds(av: Avail, p: ProviderId): string[] {
  const out: string[] = [];
  for (const l of av.lists) if (l.provider === p) for (const m of l.models) if (m.kind === 'text' && !out.includes(m.id)) out.push(m.id);
  return out;
}

/** 能选的型号（报错时给 Awen 看），三家都列 */
export function leadChoices(av: Avail): string[] {
  return (['claude', 'openai', 'google'] as ProviderId[]).flatMap((p) => (av.providers.includes(p) ? textIds(av, p) : []));
}

const FAMILY_LABEL: Record<ProviderId, string> = { claude: 'Claude', openai: 'Codex（OpenAI）', google: 'Gemini' };

/**
 * 事项执行模型的参数（create_task 的 model、set_my_model 的事项默认）→ 原始型号编号，按 av（要开事项那台电脑 / 在线电脑能用的）核对：
 * - 具体编号：三家一视同仁，这台电脑上报了就原样；那家连着但列表里没有、或那家没连上 → 抛错（带能选的型号），不静默落回默认；
 *   那家连着但没拿到列表（老电脑端 / 拿列表失败）→ 照写的用（跑的时候由那家自己核对）。
 * - opus / sonnet / haiku：Claude Code 的别名，原样。
 * - 只说了哪一家：“claude”→ 默认是 Claude 就不指定（undefined），否则最新的 Opus；“codex / openai / gpt / chatgpt”→ 最新的 Codex 型号（没有带 codex 的就最新的 gpt）；
 *   “gemini / google / antigravity”→ Gemini 列表里排第一的。那家没连上抛错。
 * - 空 → undefined（按默认）。
 */
export function resolveLeadModel(arg: unknown, av: Avail, defaultLead?: string): string | undefined {
  const s = String(arg ?? '').trim();
  if (!s) return undefined;
  const lower = s.toLowerCase();
  const choices = () => {
    const ids = leadChoices(av);
    return ids.length ? `能选的：${ids.slice(0, 40).join('、')}` : '现在没有在线电脑上报型号';
  };
  const need = (p: ProviderId) => {
    if (!av.providers.includes(p)) throw new Error(`这台电脑没有连上 ${FAMILY_LABEL[p]}，没有开事项。${choices()}`);
  };
  if (/^(opus|sonnet|haiku)$/.test(lower)) return need('claude'), lower;
  if (/^(claude|anthropic)$/.test(lower)) {
    need('claude');
    if (defaultLead && providerOf(defaultLead) === 'claude') return undefined;
    return rawModelId('opus', textIds(av, 'claude'));
  }
  if (/^(codex|openai|gpt|chatgpt)$/.test(lower)) {
    need('openai');
    const text = textIds(av, 'openai').filter((id) => /^gpt-\d/i.test(id) && !/mini|nano|image|audio|realtime|search/i.test(id));
    const codex = text.filter((id) => /codex/i.test(id));
    const pick = (codex.length ? codex : text).slice().sort((a, b) => ver(b) - ver(a))[0];
    if (!pick) throw new Error(`在线电脑上没有可用的 Codex 型号。${choices()}`);
    return pick;
  }
  if (/^(gemini|google|antigravity|agy)$/.test(lower)) {
    need('google');
    const pick = textIds(av, 'google')[0];
    if (!pick) throw new Error(`在线电脑上没有可用的 Gemini 型号。${choices()}`);
    return pick;
  }
  if (cleanModelId(s) !== s) throw new Error(`型号编号无效：${s}`);
  const p = providerOf(s);
  if (p === 'none') throw new Error(`型号编号无效：${s}`);
  need(p);
  if (!usable(av, 'lead', s)) throw new Error(`${FAMILY_LABEL[p]} 里没有 ${s}（或它不能用来做事项）。${choices()}`);
  return s;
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
