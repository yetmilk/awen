// 给 Awen 透传三家实时额度事实（复用服务端已有的 Machine.usage / Machine.quotas / claudeAccounts）。
// 只提供客观余量与绝对重置时间，不写死任何替 Awen 决定换模型的硬规则；
// 重置时间用绝对时刻（HH:MM 或 M/D HH:MM），避免每分钟变化的倒计时破坏续聊前缀缓存。
import type { GeminiQuota } from '../../shared/gemini';
import { freshCodex, openaiWins } from './quotas';
import type { CodexCredits, MachineInfo, PlanUsage } from '../../shared/protocol';

export interface QuotaMachineInput {
  id: string;
  name: string;
  online: boolean;
  usage?: PlanUsage;
  claudeAccounts?: MachineInfo['claudeAccounts'];
  quotas?: { openai?: PlanUsage; google?: GeminiQuota };
}

export interface QuotaWindowFact {
  label: string;
  remainingPercent: number;
  usedPercent: number;
  resetAt?: string;
}

export interface MachineQuotaFact {
  machine: string;
  claude?: { plan?: string; account?: string; windows: QuotaWindowFact[]; at?: string };
  openai?: { credits?: CodexCredits; plan?: string; windows: QuotaWindowFact[]; at?: string };
  google?: { tier?: string; buckets: QuotaWindowFact[]; at?: string; error?: string };
}

/** 格式化绝对重置时刻（不含秒，稳定可缓存） */
export function fmtResetClock(ts: number | undefined, tz: string, now: number): string | undefined {
  if (!ts || !Number.isFinite(ts)) return undefined;
  try {
    const sameDay =
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts)) ===
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
    if (sameDay) {
      return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
    }
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(11, 16);
  }
}

const shortWin = (label: string) =>
  String(label)
    .replace(/\s*额度$/, '')
    .replace(/^(\d+)\s*小时$/, '$1h')
    .replace(/^本周$/, '周')
    .replace(/^本周\s*/, '周 ');

const clampPct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

function planWindows(u: PlanUsage | undefined, tz: string, now: number): QuotaWindowFact[] {
  if (!u?.windows?.length) return [];
  return u.windows.map((w) => {
    const used = clampPct(w.percent);
    const resetAt = fmtResetClock(w.resetsAt, tz, now);
    return {
      label: shortWin(w.label || w.key),
      remainingPercent: 100 - used,
      usedPercent: used,
      ...(resetAt ? { resetAt } : {}),
    };
  });
}

function geminiBuckets(g: GeminiQuota | undefined, tz: string, now: number): QuotaWindowFact[] {
  if (!g?.buckets?.length) return [];
  return g.buckets.map((b) => {
    const rem = clampPct(b.remaining * 100);
    const resetAt = fmtResetClock(b.resetsAt, tz, now);
    return {
      label: b.model,
      remainingPercent: rem,
      usedPercent: 100 - rem,
      ...(resetAt ? { resetAt } : {}),
    };
  });
}

/** 单台在线电脑的结构化三家实时额度事实 */
export function machineQuotaFact(m: QuotaMachineInput, tz: string, now = Date.now()): MachineQuotaFact | undefined {
  if (!m.online) return undefined;
  const out: MachineQuotaFact = { machine: m.name };
  const cWin = planWindows(m.usage, tz, now);
  const activeAcct = m.claudeAccounts?.profiles.find((p) => p.id === m.claudeAccounts?.active)?.label;
  if (cWin.length) {
    out.claude = {
      ...(m.usage?.plan ? { plan: m.usage.plan } : {}),
      ...(activeAcct ? { account: activeAcct } : {}),
      windows: cWin,
      ...(m.usage?.at ? { at: fmtResetClock(m.usage.at, tz, now) } : {}),
    };
  }
  const u = m.quotas?.openai;
  const oWin = planWindows(u, tz, now);
  if (u && oWin.length) {
    const credits = freshCodex(u, now) ? openaiWins(u, '')[0]?.credits : undefined;
    out.openai = {
      credits: credits ?? { state: 'unknown' },
      ...(u.plan ? { plan: u.plan } : {}),
      windows: oWin,
      ...(u.at ? { at: fmtResetClock(u.at, tz, now) } : {}),
    };
  }
  const g = m.quotas?.google;
  const gBuckets = geminiBuckets(g, tz, now);
  if (g && (gBuckets.length || g.error)) {
    out.google = {
      ...(g.tier ? { tier: g.tier } : {}),
      buckets: gBuckets,
      ...(g.at ? { at: fmtResetClock(g.at, tz, now) } : {}),
      ...(!gBuckets.length && g.error ? { error: g.error } : {}),
    };
  }
  if (!out.claude && !out.openai && !out.google) return undefined;
  return out;
}

const fmtOne = (w: QuotaWindowFact) => `${w.label} 剩 ${w.remainingPercent}%${w.resetAt ? `（${w.resetAt} 重置）` : ''}`;

/** 单台在线电脑的三家实时额度单行摘要（拼进 Awen 输入的电脑列表里） */
export function machineQuotaSummary(m: QuotaMachineInput, tz: string, now = Date.now()): string | undefined {
  const f = machineQuotaFact(m, tz, now);
  if (!f) return undefined;
  const parts: string[] = [];
  if (f.claude?.windows.length) {
    parts.push(`Claude${f.claude.account ? `(${f.claude.account})` : ''} ${f.claude.windows.map(fmtOne).join('、')}`);
  }
  if (f.openai?.windows.length) {
    const c = f.openai.credits;
    const amount = c?.unlimited ? '积分不限量' : c?.balance != null ? `积分余额 ${c.balance}` : c?.state === 'empty' ? '无可用积分' : '积分未知';
    const status = c?.state === 'blocked' ? '使用受限' : c?.state === 'available' ? '积分可用' : c?.state === 'empty' ? '积分不可用' : '可用性未知';
    parts.push(`OpenAI 订阅 ${f.openai.windows.map(fmtOne).join('、')}，${amount}（${status}）`);
  }
  if (f.google?.buckets.length) {
    parts.push(`Gemini ${f.google.buckets.slice(0, 8).map(fmtOne).join('、')}`);
  }
  return parts.length ? parts.join('；') : undefined;
}

/** 汇总所有在线电脑的三家实时额度事实（供 set_my_model 查看模式返回） */
export function structuredMachineQuotas(machines: readonly QuotaMachineInput[], tz: string, now = Date.now()): MachineQuotaFact[] {
  return machines.map((m) => machineQuotaFact(m, tz, now)).filter((x): x is MachineQuotaFact => !!x);
}
