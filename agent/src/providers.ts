// 模型提供方（基础层）：这台电脑连了哪几家、各自怎么连的、能用哪些型号，上报给 relay（providers 消息）。
// - Claude：默认的一家（现在所有工人 / 负责 AI / 秘书都跑在它上面）；config.json 写 "claude": false 可以关掉。
// - OpenAI：API Key（设置 → 模型账号 里填的，存在 ~/.errand/secrets/openai.json；也认 config.json 的 openai.apiKey、环境变量 OPENAI_API_KEY）；
//   没有 Key 但 Codex 用 ChatGPT 账号登录过（CODEX_HOME/auth.json）→ 订阅账号（Codex 工人能用，画图用 Codex 自带的 image_gen；联网调研要 API Key）。
// - 型号列表（models.ts 拿的，原始 ID）随 providers 一起上报。
import os from 'node:os';
import path from 'node:path';
import type { ModelList, ProviderId, ProviderInfo } from '../../shared/routing';
import { PROVIDER_LABEL } from '../../shared/routing';
import type { AgentConfig } from './config';
import type { ClaudeAccountsInfo, PlanUsage } from '../../shared/protocol';
import { chatgptLoggedIn, codexEnv } from './codex';
import { readOpenAiKey } from './secrets';
import type { GeminiQuota } from '../../shared/gemini';
import { findGemini, geminiAccount, geminiLoggedIn } from './gemini';

export interface OpenAiAuth {
  apiKey?: string;
  /** Key 是从哪来的 */
  keyFrom?: 'secrets' | 'config' | 'env';
  /** Codex 用 ChatGPT 账号登录过 */
  chatgpt: boolean;
}

export function codexHome(cfg: AgentConfig, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve((cfg.openai?.codexHome || env.CODEX_HOME || path.join(os.homedir(), '.codex')).replace(/^~(?=[/\\]|$)/, os.homedir()));
}

/** OpenAI 怎么连的（读 Codex 的 auth.json 只看有没有登录，不读出凭据） */
export function openAiAuth(cfg: AgentConfig, env: NodeJS.ProcessEnv = process.env, saved: string | undefined = readOpenAiKey()): OpenAiAuth {
  if (cfg.openai?.disabled) return { chatgpt: false };
  const conf = (cfg.openai?.apiKey || '').trim();
  const fromEnv = (env.OPENAI_API_KEY || '').trim();
  const [apiKey, keyFrom] = saved ? [saved, 'secrets' as const] : conf ? [conf, 'config' as const] : fromEnv ? [fromEnv, 'env' as const] : [undefined, undefined];
  return { ...(apiKey ? { apiKey, keyFrom } : {}), chatgpt: chatgptLoggedIn(codexHome(cfg, env)) };
}

// 派活后到启动前可能刚好退出了 ChatGPT。只允许订阅时不能静默改用 Key。
export function codexRunEnv(cfg: AgentConfig, auth: OpenAiAuth, subscriptionOnly = false) {
  const env = codexEnv(cfg, !auth.chatgpt && auth.apiKey ? { CODEX_API_KEY: auth.apiKey } : {});
  if (subscriptionOnly) {
    if (!auth.chatgpt) throw new Error('Codex 没登录 ChatGPT，当前设置只允许用订阅自动接替 Claude');
    delete env.CODEX_API_KEY;
    delete env.OPENAI_API_KEY;
  }
  return env;
}

/** Claude 能不能用：至少一个账号不是“已退出 / 登录失败”（还没查过登录状态的当作能用，和现在一样） */
export function claudeReady(cfg: AgentConfig, info: ClaudeAccountsInfo | undefined): boolean {
  if (cfg.claude === false) return false;
  const ps = info?.profiles ?? [];
  return !ps.length || ps.some((p) => p.auth !== 'signed_out' && p.auth !== 'login_failed');
}

export function providerInfos(
  cfg: AgentConfig,
  claude: ClaudeAccountsInfo | undefined,
  env: NodeJS.ProcessEnv = process.env,
  models: Partial<Record<ProviderId, ModelList[]>> = {},
  saved: string | undefined = readOpenAiKey(),
  gemini: { quota?: GeminiQuota; loggedIn?: boolean } = {},
  openaiUsage?: PlanUsage,
  loginAt: Partial<Record<ProviderId, number>> = {},
): ProviderInfo[] {
  const out: ProviderInfo[] = [];
  if (cfg.claude !== false) {
    const ready = claudeReady(cfg, claude);
    const n = claude?.profiles.length ?? 1;
    out.push({
      id: 'claude',
      label: PROVIDER_LABEL.claude,
      ready,
      auth: 'subscription',
      canResearch: ready,
      note: ready ? (n > 1 ? `${n} 个账号` : '已登录') : '没有可用的登录',
      ...(models.claude?.length ? { models: models.claude } : {}),
    });
  }
  const o = openAiAuth(cfg, env, saved);
  if (o.apiKey || o.chatgpt)
    out.push({
      id: 'openai',
      label: PROVIDER_LABEL.openai,
      ready: true,
      auth: o.apiKey ? 'api_key' : 'subscription',
      canResearch: !!o.apiKey,
      canImage: !!o.apiKey || o.chatgpt,
      note: [o.chatgpt ? 'ChatGPT 账号已登录' : '', o.apiKey ? `API Key …${o.apiKey.slice(-4)}` : ''].filter(Boolean).join(' · ') + (o.apiKey ? '' : '（联网调研要 API Key）'),
      ...(models.openai?.length ? { models: models.openai } : {}),
      ...(o.chatgpt && openaiUsage ? { usage: openaiUsage } : {}),
      ...(loginAt.openai ? { loginAt: loginAt.openai } : {}),
    });
  // Gemini：装了 Antigravity CLI、用 Google 账号登录过（geminirun.ts 跑事项）
  const gLogged = gemini.loggedIn ?? (!cfg.gemini?.disabled && !!findGemini(cfg) && geminiLoggedIn());
  if (gLogged) {
    const acct = geminiAccount();
    out.push({
      id: 'google',
      label: PROVIDER_LABEL.google,
      ready: true,
      auth: 'subscription',
      note: [acct ? `${acct} 已登录` : 'Google 账号已登录', gemini.quota?.tier].filter(Boolean).join(' · '),
      ...(models.google?.length ? { models: models.google } : {}),
      ...(gemini.quota ? { quota: gemini.quota } : {}),
      ...(loginAt.google ? { loginAt: loginAt.google } : {}),
    });
  }
  return out;
}

export const providerReady = (infos: ProviderInfo[], id: ProviderId) => infos.some((p) => p.id === id && p.ready);
