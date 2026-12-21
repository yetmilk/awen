// Gemini（Google 账号登录的 Antigravity CLI，命令 agy；2026-12-19 起不再用 Gemini CLI，见 agent/src/gemini.ts）：设置 → 模型账号和额度 里的接入状态、额度，和电脑端、relay、网页共用的小东西。
// - 登录：电脑上在伪终端里跑 `agy login --no-browser`，把 Google 登录网址报给手机；用户登录后把页面给的授权码贴回来，电脑写进终端。
//   凭据由 agy 自己存在那台电脑的系统钥匙串里，Awen 不上报。
// - 额度：电脑端跑 `agy usage --json`（每个型号组、每种限额剩多少、几点重置），随 providers 上报（ProviderInfo.quota）。
// agent：agent/src/gemini.ts、geminiquota.ts、geminirun.ts；relay：relay/src/connect.ts；网页：relay/public/gemini.js。

/** 登录进度 */
export interface GeminiLogin {
  /** starting 起进程；url 等你登录、贴授权码；checking 授权码交给电脑了；done / failed */
  phase: 'starting' | 'url' | 'checking' | 'done' | 'failed';
  url?: string;
  expiresAt?: number;
  error?: string;
}

/** 一台电脑上的 Gemini 接入状态（ConnectState.gemini） */
export interface GeminiConnectState {
  installed: boolean;
  version?: string;
  installing?: boolean;
  error?: string;
  /** 用 Google 账号登录过（有 oauth_creds.json） */
  loggedIn: boolean;
  /** 当前登录的 Google 账号（google_accounts.json 的 active） */
  account?: string;
  login?: GeminiLogin;
  busy?: string;
}

/** 一个型号的额度 */
export interface GeminiBucket {
  model: string;
  /** 剩余比例 0–1 */
  remaining: number;
  resetsAt?: number;
}

/** Gemini 额度（ProviderInfo.quota） */
export interface GeminiQuota {
  at: number;
  /** 账号档位名（接口给的原样） */
  tier?: string;
  buckets: GeminiBucket[];
  error?: string;
}

/** 授权码的样子（Google 的一般是 4/0A… 这种） */
export const GEMINI_CODE_RE = /^(?:[\w\-/.~]{10,300}|https:\/\/antigravity\.google\/oauth-callback\?\S{10,2000})$/;

/** Gemini 这一轮不能插话：排到下一轮 */
export const GEMINI_QUEUE_ONLY = 'Gemini 不支持中途插话，这条排到这一轮做完后发';

/** 型号交给 Antigravity CLI 跑（gemini-4-carbon-high、gemini-4-neon-xhigh 这些也是 gemini- 开头） */
export const isGeminiId = (id: string | undefined) => !!id && /^(gemini|gemma)-/i.test(id);

export function cleanGeminiQuota(x: unknown): GeminiQuota | undefined {
  if (!x || typeof x !== 'object') return;
  const o = x as Record<string, any>;
  const buckets: GeminiBucket[] = [];
  for (const b of Array.isArray(o.buckets) ? o.buckets : []) {
    const model = typeof b?.model === 'string' ? b.model.slice(0, 80) : '';
    const remaining = Number(b?.remaining);
    if (!model || !Number.isFinite(remaining)) continue;
    buckets.push({ model, remaining: Math.max(0, Math.min(1, remaining)), ...(typeof b.resetsAt === 'number' ? { resetsAt: b.resetsAt } : {}) });
    if (buckets.length >= 40) break;
  }
  return {
    at: Number(o.at) || 0,
    ...(typeof o.tier === 'string' && o.tier ? { tier: o.tier.slice(0, 60) } : {}),
    buckets,
    ...(typeof o.error === 'string' && o.error ? { error: o.error.slice(0, 200) } : {}),
  };
}

export function cleanGeminiState(x: unknown): GeminiConnectState | undefined {
  if (!x || typeof x !== 'object') return;
  const o = x as Record<string, any>;
  const s = (v: unknown, n: number) => (typeof v === 'string' && v ? v.slice(0, n) : undefined);
  const l = o.login && typeof o.login === 'object' && ['starting', 'url', 'checking', 'done', 'failed'].includes(o.login.phase) ? o.login : undefined;
  const url = s(l?.url, 2000);
  return {
    installed: !!o.installed,
    ...(s(o.version, 40) ? { version: s(o.version, 40) } : {}),
    ...(o.installing ? { installing: true } : {}),
    ...(s(o.error, 300) ? { error: s(o.error, 300) } : {}),
    loggedIn: !!o.loggedIn,
    ...(s(o.account, 120) ? { account: s(o.account, 120) } : {}),
    ...(l ? { login: { phase: l.phase, ...(url && /^https:\/\/accounts\.google\.com\//.test(url) ? { url } : {}), ...(typeof l.expiresAt === 'number' ? { expiresAt: l.expiresAt } : {}), ...(s(l.error, 300) ? { error: s(l.error, 300) } : {}) } } : {}),
    ...(s(o.busy, 60) ? { busy: s(o.busy, 60) } : {}),
  };
}
