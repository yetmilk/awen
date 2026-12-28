// Claude / Codex（OpenAI） / Gemini（Google）三家平权选型与失效兜底（纯逻辑，server.ts 接线）：
// - 缺省备用顺序覆盖其余两家，不再漏掉 Gemini 或只做 Claude↔Codex 单向切换；
// - 本机某家失效（未登录 / 登录过期 / 额度用完 / 网络不通）时，按三家平权选出同机可用模型；
// - 本机三家均不可用时，生成明确可执行的切换引导（其他在线电脑、已授权的协作 peer 模型、或去设置登录）。
import type { ProviderId } from '../../shared/routing';

export const ALL_PROVIDERS: readonly ProviderId[] = ['claude', 'openai', 'google'];

export const PROVIDER_NAME: Record<ProviderId, string> = {
  claude: 'Claude',
  openai: 'Codex（OpenAI）',
  google: 'Gemini',
};

export interface LocalCandidates {
  claude?: string;
  openai?: string;
  google?: string;
}

/** 某家不可用时的备用顺序：尊重用户显式配置的 order，未配置时按三家平权包含其余两家 */
export function defaultBackupOrder(primary: ProviderId, configured?: readonly ProviderId[]): ProviderId[] {
  const base: readonly ProviderId[] = configured?.length
    ? configured
    : primary === 'claude'
      ? ['openai', 'google']
      : primary === 'openai'
        ? ['claude', 'google']
        : ['claude', 'openai'];
  const out: ProviderId[] = [];
  for (const p of base) {
    if (p !== primary && (ALL_PROVIDERS as readonly string[]).includes(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

/** 从同机可用候选里挑出第一家可用的备用模型（按三家平权顺序） */
export function pickLocalFallback(
  primary: ProviderId,
  candidates: LocalCandidates,
  configured?: readonly ProviderId[],
): { provider: ProviderId; model: string } | undefined {
  for (const p of defaultBackupOrder(primary, configured)) {
    const model = candidates[p];
    if (model) return { provider: p, model };
  }
  return undefined;
}

/** 按首选提供方挑一个同机可用的模型：首选可用则用首选，否则三家平权回退到同机其他可用提供方 */
export function pickLocalHealthy(
  primary: ProviderId,
  candidates: LocalCandidates,
  configured?: readonly ProviderId[],
): { provider: ProviderId; model: string; fallback: boolean } | undefined {
  const own = candidates[primary];
  if (own) return { provider: primary, model: own, fallback: false };
  const alt = pickLocalFallback(primary, candidates, configured);
  return alt ? { ...alt, fallback: true } : undefined;
}

export interface PeerHint {
  owner: string;
  model: string;
  machine?: string;
}

export interface NoLocalGuideInput {
  machineName: string;
  action: 'create_task' | 'quick_query';
  reasons: Partial<Record<ProviderId, string>>;
  peers?: PeerHint[];
  otherMachines?: { name: string; providers: ProviderId[] }[];
}

/** 本机三家模型都暂不可用时，给出清晰可执行的切换引导，而不是死磕已知失效账号 */
export function noLocalModelGuide(input: NoLocalGuideInput): string {
  const why = ALL_PROVIDERS
    .map((p) => (input.reasons[p] ? `${PROVIDER_NAME[p]}：${input.reasons[p]}` : ''))
    .filter(Boolean)
    .join('；');
  const what = input.action === 'quick_query' ? '快速查询' : '开事项';
  const parts = [`当前电脑「${input.machineName}」上暂无可用的本机模型，未${what}${why ? `（${why}）` : ''}。`];
  const hints: string[] = [];
  if (input.otherMachines?.length) {
    const ms = input.otherMachines
      .slice(0, 3)
      .map((m) => `「${m.name}」（${m.providers.map((p) => PROVIDER_NAME[p]).join('/') }）`)
      .join('、');
    hints.push(`切到其他可用电脑（带 machine 参数）：${ms}`);
  }
  if (input.peers?.length) {
    const ps = input.peers
      .slice(0, 3)
      .map((p) => `${p.owner} 的 ${p.model}`)
      .join('、');
    hints.push(
      input.action === 'quick_query'
        ? `改用已授权的协作模型开事项查询（create_task 带 project 与 peer）：${ps}`
        : `用已授权的协作模型开事项（create_task 带 peer 和 project）：${ps}`,
    );
  }
  hints.push('到「设置 → AI 模型 → 模型账号和额度」登录或切换 Claude / Codex / Gemini 任一家账号');
  parts.push('可行做法：' + hints.join('；') + '。');
  return parts.join('');
}

export interface ProviderSummaryItem {
  id: ProviderId;
  ready: boolean;
  issue?: string;
}

/** 给 Awen 看的一台在线电脑三家模型可用性简述（三家平权） */
export function machineProviderSummary(items: readonly ProviderSummaryItem[]): string | undefined {
  if (!items.length) return undefined;
  return items
    .map((x) => `${PROVIDER_NAME[x.id]}（${x.ready && !x.issue ? '可用' : x.issue || '未登录/未就绪'}）`)
    .join(' / ');
}
