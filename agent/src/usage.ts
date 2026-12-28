import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeAccountsInfo, PlanUsage } from '../../shared/protocol';
import type { AgentConfig } from './config';

export const USAGE_POLL_MS = 10 * 60_000;
export const USAGE_COOLDOWN_MS = 2 * 60_000;
export const USAGE_BACKOFF_MS = [10 * 60_000, 30 * 60_000, 60 * 60_000] as const;

export interface UsageAccountState {
  id: string;
  auth?: ClaudeAccountsInfo['profiles'][number]['auth'];
  loginFailedAt?: number;
  apiKey?: boolean;
}

export function isBinaryMissingError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return true;
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /\bENOENT\b|native binary not found/i.test(msg);
}

export function usageBackoffMs(failures: number, steps: readonly number[] = USAGE_BACKOFF_MS): number {
  if (failures <= 0) return 0;
  return steps[Math.min(failures - 1, steps.length - 1)];
}

export function claudeUsageSkipReason(
  cfg: Pick<AgentConfig, 'claude' | 'claudePath'>,
  account: UsageAccountState | undefined,
  opts?: { binaryMissing?: boolean; pathExists?: (p: string) => boolean },
): string | undefined {
  if (cfg.claude === false) return 'disabled';
  if (opts?.binaryMissing) return 'binary_missing';
  if (cfg.claudePath && (/[/\\]/.test(cfg.claudePath) || path.isAbsolute(cfg.claudePath))) {
    const exists = opts?.pathExists ?? fs.existsSync;
    if (!exists(cfg.claudePath)) return 'binary_missing';
  }
  if (!account) return 'no_account';
  if (account.apiKey) return 'api_key';
  if (account.loginFailedAt) return 'login_failed';
  if (account.auth === 'signed_out' || account.auth === 'login_failed' || account.auth === 'signing_in') {
    return account.auth;
  }
  return undefined;
}

function formatDelay(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} 分钟` : `${Math.max(1, Math.round(ms / 1000))} 秒`;
}

export interface ClaudeUsageSchedulerOptions {
  cfg: Pick<AgentConfig, 'claude' | 'claudePath'>;
  getAccount: () => UsageAccountState | undefined;
  isConnected: () => boolean;
  run: () => Promise<void>;
  log?: (msg: string) => void;
  now?: () => number;
  pollMs?: number;
  cooldownMs?: number;
  backoffSteps?: readonly number[];
  pathExists?: (p: string) => boolean;
}

/**
 * Claude 额度查询调度器：
 * - 连续失败指数退避（默认 10 分钟 → 30 分钟 → 60 分钟封顶），退避期内拦截任务/判断轮结束触发的短延迟调度；
 * - 正常态节流（默认至少间隔 2 分钟），高峰期多次任务结束合并到下一次调度；
 * - Claude 禁用 / 账号未登录或失效 / 找不到 CLI 二进制时直接跳过，不拉起空子进程；
 * - 查询成功、主动切号或重新登录成功（force）时重置退避与冷却。
 */
export class ClaudeUsageScheduler {
  private timer: NodeJS.Timeout | undefined;
  private scheduledAt: number | undefined;
  private busy = false;
  private pendingForce = false;
  private epoch = 0;
  private failures = 0;
  private backoffUntil = 0;
  private lastAttemptAt = 0;
  private binaryMissing = false;

  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly cooldownMs: number;
  private readonly backoffSteps: readonly number[];
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: ClaudeUsageSchedulerOptions) {
    this.now = opts.now ?? Date.now;
    this.pollMs = opts.pollMs ?? USAGE_POLL_MS;
    this.cooldownMs = opts.cooldownMs ?? USAGE_COOLDOWN_MS;
    this.backoffSteps = opts.backoffSteps ?? USAGE_BACKOFF_MS;
    this.log = opts.log ?? ((msg) => console.warn(msg));
  }

  get state() {
    return {
      failures: this.failures,
      backoffUntil: this.backoffUntil,
      lastAttemptAt: this.lastAttemptAt,
      binaryMissing: this.binaryMissing,
      scheduledAt: this.scheduledAt,
      busy: this.busy,
    };
  }

  skipReason(): string | undefined {
    return claudeUsageSkipReason(this.opts.cfg, this.opts.getAccount(), {
      binaryMissing: this.binaryMissing,
      pathExists: this.opts.pathExists,
    });
  }

  reset() {
    this.epoch++;
    this.failures = 0;
    this.backoffUntil = 0;
    this.lastAttemptAt = 0;
    this.binaryMissing = false;
  }

  schedule(delayMs: number, opts?: { force?: boolean }) {
    const force = !!opts?.force;
    if (force) this.reset();
    if (this.skipReason()) {
      this.clearTimer();
      return;
    }
    if (this.busy) {
      if (force) this.pendingForce = true;
      return;
    }
    const now = this.now();
    const safeDelay = Math.max(0, delayMs);
    let targetAt = now + safeDelay;
    if (!force) {
      const minAt = Math.max(
        this.backoffUntil,
        this.lastAttemptAt > 0 ? this.lastAttemptAt + this.cooldownMs : 0,
      );
      if (targetAt < minAt) targetAt = minAt;
    }
    if (this.timer && this.scheduledAt !== undefined) {
      if (!force && this.scheduledAt <= targetAt) return;
      this.clearTimer();
    }
    this.scheduledAt = targetAt;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.scheduledAt = undefined;
      void this.tick();
    }, Math.max(0, targetAt - now));
  }

  dispose() {
    this.clearTimer();
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.scheduledAt = undefined;
  }

  private async tick() {
    if (this.skipReason()) {
      this.clearTimer();
      return;
    }
    if (!this.opts.isConnected() || this.busy) return;
    this.busy = true;
    const runEpoch = this.epoch;
    this.lastAttemptAt = this.now();
    let nextDelay: number | undefined;
    try {
      await this.opts.run();
      if (this.epoch === runEpoch) {
        this.failures = 0;
        this.backoffUntil = 0;
        this.binaryMissing = false;
        nextDelay = this.pollMs;
      }
    } catch (err) {
      if (this.epoch === runEpoch) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isBinaryMissingError(err)) {
          this.binaryMissing = true;
          this.log(`[agent] 未找到 Claude Code 可执行文件，已暂停自动查询额度：${msg}`);
        } else {
          this.failures++;
          const wait = usageBackoffMs(this.failures, this.backoffSteps);
          this.backoffUntil = this.now() + wait;
          this.log(`[agent] 查询 Claude 额度失败（连续第 ${this.failures} 次，${formatDelay(wait)}后再查）：${msg}`);
          nextDelay = 0;
        }
      }
    } finally {
      this.busy = false;
      if (this.pendingForce) {
        this.pendingForce = false;
        this.schedule(500, { force: true });
      } else if (nextDelay !== undefined) {
        this.schedule(nextDelay);
      }
    }
  }
}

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
