import { query } from '@anthropic-ai/claude-agent-sdk';
import type { PlanUsage } from '../../shared/protocol';
import type { AgentConfig } from './config';

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('超时')), ms))]);
}

const LABELS: Record<string, string> = {
  five_hour: '5 小时额度',
  seven_day: '本周额度',
  seven_day_opus: '本周 Opus 额度',
  seven_day_sonnet: '本周 Sonnet 额度',
};

/**
 * 查询这台电脑上 Claude 账号的额度（和 Claude Code 里 /usage 看到的一样）。
 * 启动一个不发任何消息的 Claude Code 进程，只问一下用量就关掉，不消耗额度。
 * 用的是 SDK 的实验接口，查不到时返回 null。
 */
export async function fetchPlanUsage(cfg: AgentConfig, env?: NodeJS.ProcessEnv): Promise<PlanUsage | null> {
  const abort = new AbortController();
  async function* idle(): AsyncGenerator<never> {
    await new Promise((r) => abort.signal.addEventListener('abort', r));
  }
  const q = query({
    prompt: idle(),
    options: { abortController: abort, pathToClaudeCodeExecutable: cfg.claudePath, persistSession: false, settingSources: [], env },
  });
  try {
    const u = await withTimeout(q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), 30_000);
    if (!u.rate_limits_available || !u.rate_limits) return null;
    const rl = u.rate_limits as Record<string, any>;
    const windows: PlanUsage['windows'] = [];
    const add = (key: string, label: string, w: any) => {
      if (!w || typeof w.utilization !== 'number') return;
      const resetsAt = w.resets_at ? Date.parse(w.resets_at) : NaN;
      windows.push({ key, label, percent: Math.round(w.utilization), resetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt });
    };
    for (const [key, label] of Object.entries(LABELS)) add(key, label, rl[key]);
    for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
      if (m?.display_name && !windows.some((w) => w.label.includes(m.display_name)))
        add(`model:${m.display_name}`, `本周 ${m.display_name} 额度`, m);
    }
    return { at: Date.now(), plan: u.subscription_type ?? undefined, windows };
  } finally {
    abort.abort();
    q.close();
  }
}
