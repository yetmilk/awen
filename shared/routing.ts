// 模型提供方和“按能力分工”（设置 → 按能力分工、设置 → 模型账号）。relay、agent 都用，网页拿 relay 算好的结果。
// - 提供方（provider）：Claude 是默认的一家，OpenAI（ChatGPT 订阅 / Codex、API Key）是第二家；每台电脑上报自己连了哪几家（ProviderInfo），
//   以及从各家接口实际拿到的型号列表（ModelList，原始型号 ID，不加工成“旗舰”之类的名字）。
// - 分工表（RoutingTable）：什么活（RoutingRole）交给哪个型号（原始 ID；空串 = 跟随出厂推荐，按当时拿到的列表现算），每行记来源：出厂 / AI 推荐 / 你改的。
// - 选的型号这台电脑拿不到：自动退回到能用的（resolveModel），并说明原来是哪个。
// - “让 AI 重新调研并推荐”：用用户自己连上的每家模型各调研一遍（ResearchOutput），relay 合并（mergeResearch），两家意见不同的单独标出来。
// - 派活：负责 AI 开工人时带上活的种类（role），relay 按这台电脑能用的型号 resolveModel，型号属于 OpenAI 的交给 Codex 工人。

import { cleanEffort, type EffortLevel } from './effort';
import type { GeminiQuota } from './gemini';

export type ProviderId = 'claude' | 'openai' | 'google';

/** 型号的用途：text 能当工人 / 聊天；image 只能画图；other 嵌入、语音、审核等（列出来但选不了） */
export type ModelKind = 'text' | 'image' | 'other';

export interface ModelEntry {
  /** 提供方接口给的原始型号 ID */
  id: string;
  kind: ModelKind;
  /** 提供方标成不在列表里显示的（Codex 的 visibility: hide 之类），照样能选 */
  hidden?: boolean;
  /** 发布日期（接口给了才有，YYYY-MM-DD） */
  created?: string;
  /** 接口给的显示名（Anthropic 的 display_name、Codex 的 display_name）；选模型时显示友好名用，没有就按 ID 起 */
  name?: string;
  /** 能调的思考强度档位（shared/effort.ts）；空 / 没有 = 不能调（老电脑端不上报，也当不能调） */
  efforts?: EffortLevel[];
}

/** 型号列表从哪来的 */
export type ModelSource = 'anthropic_api' | 'anthropic_oauth' | 'openai_api' | 'codex_cache' | 'gemini_cli';

export const MODEL_SOURCE_LABEL: Record<ModelSource, string> = {
  anthropic_api: 'Anthropic API Key：GET /v1/models',
  anthropic_oauth: 'Claude 账号登录：GET /v1/models',
  openai_api: 'OpenAI API Key：GET /v1/models',
  codex_cache: 'Codex（ChatGPT 订阅）：~/.codex/models_cache.json',
  gemini_cli: 'Antigravity CLI（Google 账号登录）：agy models',
};

export interface ModelList {
  provider: ProviderId;
  source: ModelSource;
  /** 拿到的时间 */
  at: number;
  /** 按提供方的顺序（新的 / 推荐的在前） */
  models: ModelEntry[];
  /** 没拿到的原因（拿到了就没有） */
  error?: string;
}

/** 一台电脑上一家模型的状态（agent 上报，见 agent/src/providers.ts） */
export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** 这家能用（登录了 / 填了 Key） */
  ready: boolean;
  /** 怎么连的：订阅账号登录 / API Key */
  auth?: 'subscription' | 'api_key';
  /** 这台电脑能用这家联网调研（OpenAI 要 API Key；只有 ChatGPT 账号登录的还不行） */
  canResearch?: boolean;
  /** 给人看的一句说明（账号名、怎么连上） */
  note?: string;
  /** 这家在这台电脑上能用的型号（每个来源一份） */
  models?: ModelList[];
  /** 能画图（OpenAI：ChatGPT 订阅登录用 Codex 自带的画图工具，或有 API Key） */
  canImage?: boolean;
  /** 按型号的额度（Gemini：每个型号剩多少、几点重置；见 agent/src/geminiquota.ts） */
  quota?: GeminiQuota;
  /** 订阅额度窗口（OpenAI：Codex 的 5 小时 / 每周窗口，已用 % 和重置时间；见 agent/src/codexquota.ts） */
  usage?: import('./protocol').PlanUsage;
  /** 电脑端发现登录凭据变了、而且现在是登录着的时间（外部重新登录 / 换号）：relay 据此解除之前的暂停使用 */
  loginAt?: number;
}

export const PROVIDER_LABEL: Record<ProviderId, string> = { claude: 'Claude', openai: 'ChatGPT / OpenAI', google: 'Gemini（Google）' };

export type RoutingRole = 'code' | 'ui' | 'art' | 'vision' | 'lead' | 'secretary' | 'light';

export const ROUTING_ROLES: { id: RoutingRole; label: string; desc: string }[] = [
  { id: 'code', label: '写代码 / 修 bug', desc: '事项里最主要的活' },
  { id: 'ui', label: '前端界面', desc: '网页、App 界面' },
  { id: 'art', label: '美术 / 画图', desc: '角色、图标、插图' },
  { id: 'vision', label: '看截图检查', desc: '看图找问题' },
  { id: 'lead', label: '事项默认模型', desc: '办事项' },
  { id: 'secretary', label: 'Awen（和你聊天）', desc: '' },
  { id: 'light', label: '轻活（整理记忆、摘要）', desc: '' },
];

/** 工人能接的活（负责 AI 开工人时选；其余几行是负责 AI / 秘书自己用的） */
export const WORKER_ROLES: RoutingRole[] = ['code', 'ui', 'art', 'vision'];

/** 画图那一行不用模型时（SVG / 网页代替） */
export const NO_MODEL = 'svg';

/**
 * Codex 自带的画图工具（image_gen，ChatGPT 订阅登录就能用，不要 API Key；2026-12-12 在 codex-cli 0.167 上实测能出 PNG）。
 * 不是接口给的型号，是 agent 在 Codex 型号列表里补的一项（kind: image），画图那行选它 = 用订阅画。
 */
export const CODEX_IMAGE = 'codex-image-gen';

/** 型号属于哪家：按原始 ID 认（Anthropic 的都以 claude 开头；Claude Code 的别名 opus / sonnet / haiku 也算） */
export function providerOf(id: string): ProviderId | 'none' {
  if (!id || id === NO_MODEL) return 'none';
  if (/^(gemini|gemma)-/i.test(id)) return 'google';
  return /^(claude|opus|sonnet|haiku|default$)/i.test(id) ? 'claude' : 'openai';
}

/** Gemini 型号能跑的行：事项（Antigravity CLI，agent/src/geminirun.ts）和 Awen 聊天 / 轻活（agent/src/leadgemini.ts）；不出图 */
export const GEMINI_ROLES: RoutingRole[] = ['code', 'ui', 'vision', 'lead', 'secretary', 'light'];

/** OpenAI /v1/models 的型号按用途分（接口不给用途，只能按 ID 认） */
export function classifyOpenAi(id: string): ModelKind {
  if (/(^|[-_])image|dall-e/i.test(id)) return 'image';
  if (/embedding|whisper|tts|transcribe|moderation|realtime|audio|sora|search|davinci|babbage|computer-use|^ft:|codex-auto-review/i.test(id)) return 'other';
  return 'text';
}

/** 这一行能不能用这种型号：画图那行只要画图型号，其他行只要文字型号 */
export const kindFits = (role: RoutingRole, kind: ModelKind) => (role === 'art' ? kind === 'image' : kind === 'text');

export type RoutingOrigin = 'factory' | 'ai' | 'user';
export type Confidence = 'high' | 'mid' | 'low';
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: '高', mid: '中', low: '低' };

export interface RoutingSource {
  title: string;
  url?: string;
  date?: string;
}

export interface RoutingTable {
  /** model：原始型号 ID；空串 = 跟随出厂推荐（按能用的列表现算） */
  rows: Record<RoutingRole, { model: string; origin: RoutingOrigin }>;
  /** 当前这张表来自哪：出厂 / 采纳过 AI 推荐（哪天、谁调研的、可信度是不是较低） */
  meta: { kind: 'factory' } | { kind: 'ai'; at: number; by: string[]; low: boolean };
  /** 多久提醒重新调研（天，0 不提醒） */
  remindDays: number;
}

/** 出厂推荐的挑法：按顺序在能用的列表里找第一个匹配的（列表按提供方的顺序，新的在前）；这家没拿到列表时用 fallback */
export interface FactoryPick {
  provider: ProviderId;
  match: string;
  fallback?: string;
}

/** 出厂参考：2026-12-12 手工联网调研的结论（只在还没让 AI 调研过时用）。不写死版本：按每家接口给的列表挑最新的同系列型号 */
export const FACTORY_DATE = '2026-12-12';
export const FACTORY: Record<RoutingRole, { picks: FactoryPick[]; reason: string; confidence: Confidence; sources: RoutingSource[] }> = {
  code: {
    picks: [{ provider: 'claude', match: 'opus', fallback: 'claude-opus-5-5' }, { provider: 'openai', match: '^gpt-' }, { provider: 'claude', match: 'sonnet' }],
    reason: 'SWE-bench Verified：Claude 97.0% vs GPT 96.2%，略领先但差距很小',
    confidence: 'mid',
    sources: [{ title: 'Vals.ai SWE-bench Verified', url: 'https://www.vals.ai/benchmarks/swebench-2025-09-29', date: '2026-09' }],
  },
  ui: {
    picks: [{ provider: 'claude', match: 'opus', fallback: 'claude-opus-5-5' }, { provider: 'openai', match: '^gpt-' }, { provider: 'claude', match: 'sonnet' }],
    reason: 'arena.ai WebDev 榜 Claude 并列第一（真人投票，比的是做出来的网页讨不讨喜）',
    confidence: 'mid',
    sources: [{ title: 'arena.ai WebDev 榜', url: 'https://arena.ai/leaderboard/code/webdev', date: '2026-12-06' }],
  },
  art: {
    picks: [{ provider: 'openai', match: 'image' }],
    reason: '文生图榜第一；Claude 官方说明自己不能生图',
    confidence: 'high',
    sources: [
      { title: 'arena.ai 文生图榜', url: 'https://arena.ai/leaderboard/text-to-image', date: '2026-12-08' },
      { title: 'Anthropic 帮助中心：Can Claude generate images?', url: 'https://support.claude.com/en/articles/9002504-can-claude-generate-images' },
    ],
  },
  vision: {
    picks: [{ provider: 'openai', match: '^gpt-' }, { provider: 'claude', match: 'sonnet', fallback: 'claude-sonnet-5-5' }, { provider: 'claude', match: 'opus' }],
    reason: '看图各家差不多（MMMU 各榜互相矛盾、已饱和）；按价格选便宜的',
    confidence: 'low',
    sources: [{ title: 'MMMU 各家汇总站', url: 'https://www.benchlm.ai/benchmarks/mmmu', date: '2026-12' }],
  },
  lead: { picks: [{ provider: 'claude', match: 'sonnet', fallback: 'claude-sonnet-5-5' }, { provider: 'claude', match: 'opus' }, { provider: 'openai', match: '^gpt-' }], reason: '没有直接的测试，沿用现在的设置', confidence: 'low', sources: [] },
  secretary: { picks: [{ provider: 'claude', match: 'opus', fallback: 'claude-opus-5-5' }, { provider: 'openai', match: '^gpt-' }, { provider: 'claude', match: 'sonnet' }], reason: '没有直接的测试，沿用现在的设置', confidence: 'low', sources: [] },
  light: {
    picks: [{ provider: 'claude', match: 'sonnet', fallback: 'claude-sonnet-5-5' }, { provider: 'openai', match: 'mini|nano|luna' }, { provider: 'openai', match: '^gpt-' }],
    reason: '轻活不需要最大的模型，省额度',
    confidence: 'mid',
    sources: [{ title: 'Anthropic / OpenAI 定价页', date: '2026-12' }],
  },
};

export const DEFAULT_REMIND_DAYS = 60;

export function factoryTable(): RoutingTable {
  const rows = {} as RoutingTable['rows'];
  for (const r of ROUTING_ROLES) rows[r.id] = { model: '', origin: 'factory' };
  return { rows, meta: { kind: 'factory' }, remindDays: DEFAULT_REMIND_DAYS };
}

// ---------------- 能用的型号 ----------------

/** 能用的：连上的几家 + 各家拿到的型号列表（可以是一台电脑的，也可以是几台合起来的） */
export interface Avail {
  providers: ProviderId[];
  lists: ModelList[];
}

/** 连上的几家（去重）；一家都没报（老版电脑端）时当作只有 Claude——现在的行为 */
export function readyProviders(infos: ProviderInfo[] | undefined): ProviderId[] {
  const ids = [...new Set((infos ?? []).filter((p) => p.ready).map((p) => p.id))];
  return ids.length ? ids : ['claude'];
}

/** 由几台电脑上报的 ProviderInfo 算出能用的（列表按来源合并、去重） */
export function availFrom(infos: ProviderInfo[] | undefined): Avail {
  const ready = (infos ?? []).filter((p) => p.ready);
  return { providers: readyProviders(infos), lists: mergeLists(ready.flatMap((p) => p.models ?? [])) };
}

/** 同一来源的几份列表合成一份（顺序取先出现的） */
export function mergeLists(lists: ModelList[]): ModelList[] {
  const out: ModelList[] = [];
  for (const l of lists) {
    const cur = out.find((x) => x.provider === l.provider && x.source === l.source);
    if (!cur) {
      out.push({ ...l, models: [...l.models] });
      continue;
    }
    for (const m of l.models) if (!cur.models.some((x) => x.id === m.id)) cur.models.push(m);
    cur.at = Math.max(cur.at, l.at);
    if (!l.error) delete cur.error;
  }
  return out;
}

/** 这家拿到的全部型号；一份列表都没拿到（拿失败、老版电脑端）返回 undefined：不知道有哪些，就相信选的 */
function providerModels(av: Avail, p: ProviderId): ModelEntry[] | undefined {
  const ls = av.lists.filter((l) => l.provider === p && l.models.length);
  return ls.length ? ls.flatMap((l) => l.models) : undefined;
}

function kindOf(av: Avail, id: string): ModelKind {
  const p = providerOf(id);
  if (p === 'none') return 'image';
  const m = av.lists.flatMap((l) => l.models).find((x) => x.id === id);
  if (m) return m.kind;
  return p === 'openai' ? classifyOpenAi(id) : 'text';
}

/** 这一行能不能用这个型号 */
export function usable(av: Avail, role: RoutingRole, id: string): boolean {
  if (id === NO_MODEL) return role === 'art';
  const p = providerOf(id);
  if (p === 'none' || !av.providers.includes(p)) return false;
  if (p === 'google' && !GEMINI_ROLES.includes(role)) return false;
  if (!kindFits(role, kindOf(av, id))) return false;
  const ms = providerModels(av, p);
  return ms ? ms.some((m) => m.id === id) : true;
}

/** 这一行能选的全部型号（原始 ID，按家、按提供方的顺序） */
export function modelChoices(role: RoutingRole, av: Avail): string[] {
  const ids: string[] = [];
  for (const l of av.lists) if (av.providers.includes(l.provider) && (l.provider !== 'google' || GEMINI_ROLES.includes(role))) for (const m of l.models) if (kindFits(role, m.kind) && !ids.includes(m.id)) ids.push(m.id);
  if (role === 'art') ids.push(NO_MODEL);
  return ids;
}

/** 出厂推荐在这些型号里实际是哪个 */
export function factoryModel(role: RoutingRole, av: Avail): string {
  for (const pk of FACTORY[role].picks) {
    if (!av.providers.includes(pk.provider)) continue;
    const ms = providerModels(av, pk.provider);
    const re = new RegExp(pk.match, 'i');
    if (ms) {
      const hit = ms.find((m) => kindFits(role, m.kind) && re.test(m.id));
      if (hit) return hit.id;
    } else if (pk.fallback) return pk.fallback;
  }
  if (role === 'art') return NO_MODEL;
  // 出厂的都没有：随便一个能用的文字型号
  return modelChoices(role, av)[0] ?? (av.providers.includes('claude') ? 'claude-opus-5-5' : (FACTORY[role].picks.find((p) => p.fallback)?.fallback ?? 'claude-opus-5-5'));
}

/** 实际用的型号：选的那个能用就用它，否则按出厂推荐退回（fallback 为 true 时界面要说明“原来是 want，暂用 model”） */
export function resolveModel(table: RoutingTable, role: RoutingRole, av: Avail): { model: string; fallback: boolean; want?: string } {
  const want = table.rows[role]?.model ?? '';
  if (!want) return { model: factoryModel(role, av), fallback: false };
  if (usable(av, role, want)) return { model: want, fallback: false };
  return { model: factoryModel(role, av), fallback: true, want };
}

const ID_RE = /^[\w.\-\[\]]{1,80}$/;
export const cleanModelId = (v: unknown) => (typeof v === 'string' && ID_RE.test(v.trim()) ? v.trim() : '');

/** 存下来的表读回来时整理一遍（缺行补出厂、坏数据和老版本的 claude:opus 这类写法回到出厂） */
export function cleanTable(x: unknown): RoutingTable {
  const base = factoryTable();
  if (!x || typeof x !== 'object') return base;
  const t = x as Partial<RoutingTable>;
  for (const r of ROUTING_ROLES) {
    const row = t.rows?.[r.id];
    const model = cleanModelId(row?.model);
    if (row && model && ['ai', 'user'].includes(row.origin)) base.rows[r.id] = { model, origin: row.origin };
  }
  const m = t.meta as RoutingTable['meta'] | undefined;
  if (m?.kind === 'ai' && typeof m.at === 'number') base.meta = { kind: 'ai', at: m.at, by: Array.isArray(m.by) ? m.by.map(String).slice(0, 4) : [], low: !!m.low };
  if (typeof t.remindDays === 'number' && t.remindDays >= 0 && t.remindDays <= 365) base.remindDays = Math.round(t.remindDays);
  return base;
}

/** 型号的显示名、思考强度档位（新电脑端才上报） */
function cleanExtras(m: { name?: unknown; efforts?: unknown }): Pick<ModelEntry, 'name' | 'efforts'> {
  const name = typeof m.name === 'string' ? m.name.trim().slice(0, 60) : '';
  const efforts = Array.isArray(m.efforts) ? [...new Set(m.efforts.map(cleanEffort).filter((e): e is EffortLevel => !!e))] : undefined;
  return { ...(name ? { name } : {}), ...(efforts ? { efforts } : {}) };
}

/** 电脑上报的列表整理一遍（只留认识的来源、合法的 ID，最多 400 个） */
export function cleanModelLists(x: unknown): ModelList[] {
  const out: ModelList[] = [];
  for (const l of Array.isArray(x) ? x : []) {
    if (!l || !['claude', 'openai', 'google'].includes(l.provider) || !(l.source in MODEL_SOURCE_LABEL)) continue;
    const models: ModelEntry[] = [];
    for (const m of Array.isArray(l.models) ? l.models : []) {
      const id = cleanModelId(m?.id);
      if (!id || models.some((y) => y.id === id)) continue;
      const kind: ModelKind = ['text', 'image', 'other'].includes(m.kind) ? m.kind : 'text';
      models.push({ id, kind, ...(m.hidden ? { hidden: true } : {}), ...(typeof m.created === 'string' && /^\d{4}-\d{2}(-\d{2})?$/.test(m.created) ? { created: m.created } : {}), ...cleanExtras(m) });
      if (models.length >= 400) break;
    }
    out.push({ provider: l.provider, source: l.source, at: Number(l.at) || 0, models, ...(l.error ? { error: String(l.error).slice(0, 200) } : {}) });
  }
  return out.slice(0, 6);
}

// ---------------- 调研 ----------------

/** 一家模型交回的调研结果（agent 那边让模型按这个格式提交） */
export interface ResearchOutput {
  recs: { role: RoutingRole; model: string; reason: string; confidence: Confidence; sources: RoutingSource[] }[];
  /** 整体说明（可选） */
  summary?: string;
}

export interface ResearchRec {
  role: RoutingRole;
  /** 几家一致时的推荐 */
  model?: string;
  reason: string;
  confidence: Confidence;
  sources: RoutingSource[];
  /** 几家意见不同：每家各自的推荐，让用户选 */
  options?: { model: string; by: string; reason: string }[];
}

/** 合并后的调研结果（relay 存着，网页展示） */
export interface ResearchResult {
  at: number;
  /** 参与调研的模型（原始型号 ID） */
  by: string[];
  /** 只有一家自己查：可信度较低 */
  low: boolean;
  recs: ResearchRec[];
  summary?: string;
}

/** 调研的步骤（进行中页面按它画） */
export const RESEARCH_STEPS = [
  { id: 'search', label: '搜集公开榜单', desc: '编程、网页、画图、看图、长任务各类排行榜' },
  { id: 'official', label: '核对官方说明和价格', desc: '各家文档、定价页' },
  { id: 'cross', label: '几家交叉核对', desc: '每家各查一遍，比较结论' },
  { id: 'filter', label: '按你的账号筛选', desc: '只推荐你连上的型号' },
  { id: 'write', label: '生成分工推荐', desc: '每条带理由、来源、可信度' },
] as const;
export type ResearchStep = (typeof RESEARCH_STEPS)[number]['id'];

/** 给调研模型的说明：可选的型号（原始 ID）、每种活、输出要求 */
export function researchPrompt(av: Avail, today: string): string {
  const show = (role: RoutingRole) => {
    const ids = modelChoices(role, av);
    return ids.length > 30 ? `${ids.slice(0, 30).join(' / ')} …（共 ${ids.length} 个）` : ids.join(' / ');
  };
  const roles = ROUTING_ROLES.map((r) => `- ${r.id}：${r.label}${r.desc ? `（${r.desc}）` : ''}；可选 ${show(r.id) || '（没有）'}`).join('\n');
  return `今天是 ${today}。请联网调研各家 AI 模型当前真实的强项和弱项，给 Awen（让 AI 帮用户干活的工具）推荐“什么活交给哪个型号”。

要推荐的活和每种活能选的型号（都是各家接口给的原始型号 ID，只能从对应那一行里选，原样填 ID；${NO_MODEL} 表示画图不用模型、用 SVG / 网页代替）：
${roles}

要求：
1. 查最新的公开榜单、官方文档、定价页（SWE-bench、Terminal-Bench、arena.ai WebDev 和文生图榜、MMMU 等），注意日期，太旧的数据要说明。
2. 每条推荐写一句理由（中文，40 字以内），给 1–3 个来源（标题、网址、日期），没有可靠来源的可信度标 low。
3. 可信度：high 有官方或多方一致的依据；mid 有公开评测但差距小或来源单一；low 没有直接依据或各方矛盾。
4. 不要偏向你自己的公司；差不多时考虑价格。不能画图的型号不要推荐给 art。
5. 最后调用提交工具（或按要求的 JSON 格式输出）交结果，不要输出别的内容。`;
}

/** 提交格式（JSON Schema，OpenAI 的结构化输出和 Claude 的提交工具都按它）；型号是动态列表，交回后再按能用的检查 */
export const RESEARCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['recs', 'summary'],
  properties: {
    summary: { type: 'string' },
    recs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['role', 'model', 'reason', 'confidence', 'sources'],
        properties: {
          role: { type: 'string', enum: ROUTING_ROLES.map((r) => r.id) },
          model: { type: 'string' },
          reason: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'mid', 'low'] },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['title', 'url', 'date'],
              properties: { title: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' } },
            },
          },
        },
      },
    },
  },
} as const;

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : '');

/** 模型交回来的结果整理一遍：只留认识的活、能用的型号；来源网址只要 http(s) */
export function cleanResearchOutput(x: unknown, av: Avail): ResearchOutput {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const recs: ResearchOutput['recs'] = [];
  for (const r of Array.isArray(o.recs) ? o.recs : []) {
    const role = ROUTING_ROLES.find((x) => x.id === r?.role)?.id;
    if (!role || recs.some((x) => x.role === role)) continue;
    const model = String(r.model ?? '').trim();
    if (!usable(av, role, model)) continue;
    const confidence: Confidence = ['high', 'mid', 'low'].includes(r.confidence) ? r.confidence : 'low';
    const sources = (Array.isArray(r.sources) ? r.sources : [])
      .map((s: Record<string, unknown>) => {
        const url = str(s?.url, 400);
        return { title: str(s?.title, 120), ...(/^https?:\/\//i.test(url) ? { url } : {}), ...(str(s?.date, 20) ? { date: str(s?.date, 20) } : {}) };
      })
      .filter((s: RoutingSource) => s.title)
      .slice(0, 3);
    recs.push({ role, model, reason: str(r.reason, 120) || '（没写理由）', confidence: sources.length ? confidence : 'low', sources });
  }
  return { recs, ...(str(o.summary, 400) ? { summary: str(o.summary, 400) } : {}) };
}

const rank: Record<Confidence, number> = { low: 0, mid: 1, high: 2 };

/** 几家的结果合并：一致的直接推荐（只有一家时可信度最多 mid）；不一致的列出每家意见 */
export function mergeResearch(outs: { by: string; out: ResearchOutput }[], at: number): ResearchResult {
  const low = outs.length < 2;
  const recs: ResearchRec[] = [];
  for (const r of ROUTING_ROLES) {
    const each = outs.map((o) => ({ by: o.by, rec: o.out.recs.find((x) => x.role === r.id) })).filter((x) => x.rec) as { by: string; rec: ResearchOutput['recs'][number] }[];
    if (!each.length) continue;
    const models = [...new Set(each.map((e) => e.rec.model))];
    const sources = each.flatMap((e) => e.rec.sources).filter((s, i, a) => a.findIndex((y) => y.title === s.title && y.url === s.url) === i).slice(0, 4);
    if (models.length === 1) {
      let confidence = each.map((e) => e.rec.confidence).sort((a, b) => rank[b] - rank[a])[0];
      if (low && confidence === 'high') confidence = 'mid';
      recs.push({ role: r.id, model: models[0], reason: each[0].rec.reason, confidence, sources });
    } else {
      recs.push({ role: r.id, reason: '几家意见不同', confidence: 'low', sources, options: each.map((e) => ({ model: e.rec.model, by: e.by, reason: e.rec.reason })) });
    }
  }
  const summary = outs.map((o) => o.out.summary).filter(Boolean).join('\n').slice(0, 800);
  return { at, by: outs.map((o) => o.by), low, recs, ...(summary ? { summary } : {}) };
}

/**
 * 采纳：picks 里写了的行改成选的型号（'keep' 不改）；没写的行，推荐和现在实际用的一样的标成 AI 推荐。
 * all 为 true 时全部采纳（意见不同的取第一家的）。current：每行现在实际用的型号（出厂行是现算的）。
 */
export function adoptResearch(
  table: RoutingTable,
  res: ResearchResult,
  picks: Partial<Record<RoutingRole, string>>,
  all = false,
  current?: Partial<Record<RoutingRole, string>>,
): { table: RoutingTable; changed: number } {
  const next: RoutingTable = { ...table, rows: { ...table.rows } };
  let changed = 0;
  for (const rec of res.recs) {
    const cur = next.rows[rec.role];
    const now = current?.[rec.role] ?? cur.model;
    let want: string | undefined;
    if (all) want = rec.model ?? rec.options?.[0]?.model;
    else {
      const p = picks[rec.role];
      if (p && p !== 'keep' && (p === rec.model || rec.options?.some((o) => o.model === p))) want = p;
    }
    if (want) {
      if (now !== want) changed++;
      next.rows[rec.role] = { model: want, origin: 'ai' };
    } else if (rec.model && rec.model === now) next.rows[rec.role] = { model: rec.model, origin: 'ai' };
  }
  next.meta = { kind: 'ai', at: res.at, by: res.by, low: res.low };
  return { table: next, changed };
}
