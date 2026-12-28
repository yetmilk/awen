// 只用电脑端的账号状态、运行错误和型号目录。按账号下的电脑隔离，不从聊天或模型回复推断额度。
import { freshCodex, openaiWins } from './quotas';
import type { ClaudeAccountsInfo, PlanUsage, SupervisorSettings } from '../../shared/protocol';
import { classifyOpenAi, providerOf, type ProviderInfo } from '../../shared/routing';

type Machine = { key: string; claudeAccounts?: ClaudeAccountsInfo; usage?: PlanUsage };
type Quota = { until?: number; failover?: boolean; modelOnly?: boolean };
const family = (model?: string) => model?.match(/opus|sonnet|haiku/i)?.[0].toLowerCase() ?? model ?? 'default';
const scope = (m: Machine, model?: string) => JSON.stringify([m.key, family(model)]);
const accounts = (m: Machine) => JSON.stringify([m.claudeAccounts?.active, m.claudeAccounts?.profiles.map(p => [p.id, p.auth, p.identity, p.switchedAt]), m.claudeAccounts?.rotation]);

/** 兼容还没上报 quota 的旧电脑端。 */
export function quotaError(error?: string): boolean {
  return !!error && /额度或请求频率已达上限|当前没有可用的 Claude 账号|额度用完|\b429\b|rate[_ ]?limit|usage limit|hit your (?:[\w -]+ )?limit|credit balance is too low|insufficient_quota|billing_error|RESOURCE_EXHAUSTED/i.test(error);
}

/** Codex 登录失效 / 未安装 / 认证失败 */
export function codexAuthError(error?: string): boolean {
  return !!error && /Codex 登录失效|没装 Codex|没登录 ChatGPT|not logged in|authentication_failed|unauthorized|\b401\b|invalid_api_key/i.test(error);
}

/** Gemini 登录失效 / 未安装 / 认证失败 */
export function geminiAuthError(error?: string): boolean {
  return !!error && /Gemini 登录失效|没装 Antigravity|Authentication required|not signed in|not authenticated|invalid_grant|UNAUTHENTICATED|\b401\b/i.test(error);
}

/** 这次上报和上次比，哪几家重新登录过（loginAt 变了）：之前因登录失效 / 额度用完的暂停不算数了 */
export function relogged(before: ProviderInfo[] | undefined, after: ProviderInfo[] | undefined): ProviderInfo['id'][] {
  if (!before) return [];
  return (after ?? []).filter(p => p.ready && p.loginAt && p.loginAt !== before.find(b => b.id === p.id)?.loginAt).map(p => p.id);
}

export class QuotaHolds {
  private holds = new Map<string, { until: number; accounts: string }>();

  note(m: Machine, model: string | undefined, quota: Quota, now = Date.now()) {
    if (quota.failover) return; // 电脑端已选好备用 Claude 账号
    const until = typeof quota.until === 'number' && quota.until > now ? quota.until : now + 10 * 60_000;
    this.holds.set(quota.modelOnly ? scope(m, model) : m.key, { until, accounts: accounts(m) });
  }

  clear(m: Machine, model?: string) {
    this.holds.delete(m.key);
    this.holds.delete(scope(m, model));
  }

  blocked(m: Machine, model?: string, now = Date.now(), fixed?: string): boolean {
    const ps = m.claudeAccounts?.profiles.filter(p => (!p.auth || p.auth === 'signed_in') && (fixed ? p.id === fixed : p.id === m.claudeAccounts?.active || !m.claudeAccounts?.rotation || m.claudeAccounts.rotation.includes(p.id))) ?? [];
    // 用量只属于当前账号，其他账号能用时仍交给电脑端自己切。过期窗口和其他型号不算。
    const full = m.usage?.windows?.some(w => w.percent >= 100 && (w.resetsAt ?? 0) > now &&
      (w.key === 'five_hour' || w.key === 'seven_day' || w.key === 'seven_day_' + family(model)));
    if (ps.length ? ps.every(p => (p.limitedUntil ?? 0) > now || (p.limitedModels?.[model ?? 'default'] ?? 0) > now || (full && p.id === m.claudeAccounts?.active)) : full) return true;
    // 轮换池的汇总错误不适用于池外明确指定的账号。
    if (fixed && fixed !== m.claudeAccounts?.active && !m.claudeAccounts?.rotation?.includes(fixed)) return false;
    for (const key of [m.key, scope(m, model)]) {
      const h = this.holds.get(key);
      if (!h) continue;
      if (h.until > now && h.accounts === accounts(m)) return true;
      this.holds.delete(key);
    }
    return false;
  }
}

/** 自动切换只选这台电脑能跑的文字型号。Codex 同时登录和填 Key 时实际走订阅，不能混用两份目录。 */
export function codexModel(infos: ProviderInfo[] | undefined, mode: SupervisorSettings['claudeFallback'], requested?: string): string | undefined {
  const p = infos?.find(p => p.id === 'openai' && p.ready);
  if (!p || (!requested && mode === 'off')) return;
  const lists = p.models?.filter(l => l.provider === 'openai') ?? [];
  const sub = lists.find(l => l.source === 'codex_cache');
  const list = sub ?? lists.find(l => l.source === 'openai_api');
  if (!requested && list?.source === 'openai_api' && mode !== 'openai') return;
  const valid = (id: string) => providerOf(id) === 'openai' && classifyOpenAi(id) === 'text';
  const models = list?.models.filter(x => x.kind === 'text' && valid(x.id)) ?? [];
  if (requested) return valid(requested) && (!list?.models.length || models.some(x => x.id === requested)) ? requested : undefined;
  // 自动兜底只排除已确认的限制。过期或旧电脑端没报积分时沿用原来的尝试和失败冷却。
  const now = Date.now();
  const usage = sub && p.usage;
  const visible = models.filter(x => !x.hidden && !(usage && freshCodex(usage, now) &&
    openaiWins(usage, x.id).some(w => w.credits?.state === 'blocked' ||
      (w.percent === 100 && w.credits?.state === 'empty' && (!w.resetsAt || w.resetsAt > now)))));
  return (visible.find(x => /^gpt-\d/i.test(x.id)) ?? visible[0])?.id;
}

const gemVer = (id: string) => Number(/^gemini-(\d+(?:\.\d+)?)/i.exec(id)?.[1] ?? 0);

/**
 * 这台电脑能跑的 Gemini 文字型号。requested：指定的型号（列表里有、或者还没拿到列表就信它）；
 * 不指定时挑额度没用完的、版本最新的 pro，没有 pro 就最新的。额度用完的型号（剩 0、还没到重置时间）不选。
 */
export function geminiModel(infos: ProviderInfo[] | undefined, requested?: string, now = Date.now()): string | undefined {
  const p = infos?.find(p => p.id === 'google' && p.ready);
  if (!p) return;
  const models = (p.models ?? []).filter(l => l.provider === 'google').flatMap(l => l.models).filter(x => x.kind === 'text' && providerOf(x.id) === 'google');
  const out = (id: string) => p.quota?.buckets.some(b => b.model === id && b.remaining <= 0 && (!b.resetsAt || b.resetsAt > now));
  if (requested) return providerOf(requested) === 'google' && (!models.length || models.some(x => x.id === requested)) && !out(requested) ? requested : undefined;
  const ok = models.filter(x => !x.hidden && !out(x.id)).sort((a, b) => gemVer(b.id) - gemVer(a.id));
  return (ok.find(x => /pro/i.test(x.id)) ?? ok[0])?.id;
}
