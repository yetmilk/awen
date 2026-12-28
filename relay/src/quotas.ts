// 各家额度汇到电脑信息里（MachineInfo.quotas），网页输入框的额度圆环、额度浮层用（relay/public/quota.js）。
// Claude 的额度本来就在 MachineInfo.usage（电脑单独上报 usage）；OpenAI（Codex 窗口）和 Gemini（按型号剩余）随 providers 上报。
import type { MachineInfo, PlanUsage } from '../../shared/protocol';
import type { ProviderInfo } from '../../shared/routing';

/** 电脑上报的额度窗口：只留认得的字段 */
export function cleanPlanUsage(x: unknown): PlanUsage | undefined {
  if (!x || typeof x !== 'object') return;
  const o = x as Record<string, any>;
  const windows: PlanUsage['windows'] = [];
  for (const w of Array.isArray(o.windows) ? o.windows.slice(0, 12) : []) {
    if (!w || typeof w.key !== 'string' || typeof w.percent !== 'number' || !Number.isFinite(w.percent)) continue;
    const c = w.credits;
    const balance = Number.isFinite(c?.balance) && c.balance >= 0 ? c.balance : undefined;
    const unlimited = c?.unlimited === true;
    const state = c?.state === 'blocked' || c?.state === 'empty' ? c.state
      : c?.state === 'available' && (unlimited || balance > 0) ? 'available' : 'unknown';
    windows.push({
      ...(c ? { credits: { state, ...(balance !== undefined ? { balance } : {}), ...(unlimited ? { unlimited: true as const } : {}) } } : {}),
      key: w.key.slice(0, 60),
      label: String(w.label ?? w.key).slice(0, 60),
      percent: Math.max(0, Math.min(100, Math.round(w.percent))),
      ...(typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) ? { resetsAt: w.resetsAt } : {}),
    });
  }
  if (!windows.length) return;
  return { at: Number.isFinite(o.at) ? o.at : 0, ...(typeof o.plan === 'string' ? { plan: o.plan.slice(0, 40) } : {}), windows };
}

/** providers → MachineInfo.quotas（都没有返回 undefined） */
export function machineQuotas(ps: ProviderInfo[] | undefined): MachineInfo['quotas'] {
  const openai = ps?.find((p) => p.id === 'openai')?.usage;
  const google = ps?.find((p) => p.id === 'google')?.quota;
  if (!openai && !google) return;
  return { ...(openai ? { openai } : {}), ...(google ? { google } : {}) };
}

export const CODEX_STALE_MS = 25 * 60_000;
export const freshCodex = (u: PlanUsage, now: number) => now - u.at <= CODEX_STALE_MS && u.at <= now + 60_000;

/** Codex：单独限额的型号（key 带型号名）只看自己那组，其余型号看通用那组 */
export function openaiWins(u: PlanUsage, model: string) {
  const dash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const id = dash(model);
  const own = (key: string) => /^(?:five_hour|seven_day|window|d\d+|h\d+)_(.+)$/.exec(key)?.[1];
  const mine = u.windows.filter((w) => own(w.key) && dash(own(w.key)!) === id);
  return mine.length ? mine : u.windows.filter((w) => !own(w.key));
}
