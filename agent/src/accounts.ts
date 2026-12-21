import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeAccountAction, ClaudeAccountsInfo } from '../../shared/protocol';
import { ClaudeAuth } from './claude-auth';
import { saveClaudeSelection, saveClaudeAccounts, type AgentConfig, type ClaudeProfileConfig } from './config';

export interface ClaudeAccount {
  id: string;
  label: string;
  env?: NodeJS.ProcessEnv;
  auth?: ClaudeAccountsInfo['profiles'][number]['auth'];
  identity?: string;
  /** API Key 账号：不用登录，也不查登录状态 */
  apiKey?: boolean;
}

const DEFAULT_COOLDOWN_MS = 60_000;
const AUTH_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_PROFILE', 'ANTHROPIC_CONFIG_DIR',
];

const QUOTA_ERROR = /^(?:API Error:\s*)?(?:429\b|rate limit(?:ed| exceeded)\b|you(?:'ve| have) (?:hit|reached) your (?:[\w -]+ )?limit\b|usage limit (?:reached|exceeded)\b|credit balance is too low\b)/i;
const AUTH_ERROR = /^(?:API Error:\s*)?(?:401\b|(?:Claude Code is )?not logged in\b|please run \/login\b|invalid api key\b)/i;

/** 被打断的原因（随错误一起抛出，runner 记成 interrupt 事件，relay 据此决定要不要自动继续） */
export interface InterruptInfo {
  reason: 'quota' | 'api' | 'network' | 'auth';
  until?: number;
  failover?: boolean;
  modelOnly?: boolean;
  status?: number;
}

/** 额度恢复时间：SDK 给的是秒，统一成毫秒 */
const toMs = (u?: number) => (u && u < 1e12 ? u * 1000 : u);

class AccountUnavailable extends Error {
  constructor(readonly reason: 'quota' | 'login', readonly until?: number, readonly modelOnly = false) {
    super(reason === 'quota' ? '额度或请求频率已达上限' : '登录已失效或无法使用');
  }
}

function accountError(error: unknown): AccountUnavailable | undefined {
  if (error instanceof AccountUnavailable) return error;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (QUOTA_ERROR.test(message.trim())) return new AccountUnavailable('quota');
  if (AUTH_ERROR.test(message.trim())) return new AccountUnavailable('login');
}

export class AccountAttempt {
  didWork = false;
  private rejection?: AccountUnavailable;
  private failure?: AccountUnavailable;

  /** 返回 false 时，SDK 的账号错误由切换逻辑统一处理。 */
  observe(msg: SDKMessage): boolean {
    if (msg.type === 'rate_limit_event') {
      const info = msg.rate_limit_info;
      const rejected = info.status === 'rejected' && !info.isUsingOverage && !info.overageInUse &&
        info.overageStatus !== 'allowed' && info.overageStatus !== 'allowed_warning';
      this.rejection = rejected
        ? new AccountUnavailable('quota', info.resetsAt, /_(?:opus|sonnet)$/.test(info.rateLimitType ?? ''))
        : undefined;
    } else if (msg.type === 'assistant' && !msg.parent_tool_use_id && msg.error) {
      if (msg.error === 'rate_limit' || msg.error === 'billing_error') this.failure = this.rejection ?? new AccountUnavailable('quota');
      else if (msg.error === 'authentication_failed' || msg.error === 'oauth_org_not_allowed' || msg.error === 'account_on_hold' || msg.error === 'verification_required')
        this.failure = new AccountUnavailable('login');
      return !this.failure;
    } else if (msg.type === 'result' && (msg.is_error || msg.subtype !== 'success')) {
      const error = this.terminalError(msg.subtype === 'success' ? msg.result : msg.errors.join('\n'));
      if (error) throw error;
    }
    return true;
  }

  terminalError(error: unknown) {
    return this.failure ?? this.rejection ?? accountError(error);
  }
}

function configDirKey(dir: string) {
  const resolved = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function backupAccount(entry: ClaudeProfileConfig, dir: string): ClaudeAccount {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir } as NodeJS.ProcessEnv;
  for (const key of AUTH_ENV) delete env[key];
  const label = (typeof entry.label === 'string' && entry.label.trim().slice(0, 40)) || entry.id;
  if (typeof entry.apiKey === 'string' && entry.apiKey) {
    env.ANTHROPIC_API_KEY = entry.apiKey;
    return { id: entry.id, label, env, auth: 'signed_in', identity: `API Key …${entry.apiKey.slice(-4)}`, apiKey: true };
  }
  return { id: entry.id, label, env };
}

function usable(account: ClaudeAccount) {
  return !account.auth || account.auth === 'signed_in';
}

export class ClaudeAccounts {
  private accounts: ClaudeAccount[] = [{ id: 'default', label: '默认账号' }];
  private activeId = 'default';
  private rotation: string[];
  private blocks = new Map<string, Map<string, number>>();
  private auth: ClaudeAuth;
  private profiles: ClaudeProfileConfig[];
  private loginProcesses = new Map<string, AbortController>();
  private refreshing = false;

  constructor(private cfg: AgentConfig, private onChange: () => void = () => {}) {
    this.auth = new ClaudeAuth(cfg.claudePath);
    const ids = new Set(['default']);
    const dirs = new Set([configDirKey(path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')))]);
    if (cfg.claudeAccounts !== undefined && !Array.isArray(cfg.claudeAccounts)) throw new Error('claudeAccounts 必须是数组');
    this.profiles = cfg.claudeAccounts ?? [];
    for (const entry of this.profiles) {
      const id = entry?.id;
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || ids.has(id))
        throw new Error('Claude 账号 ID 必须唯一，使用 1–32 位小写字母、数字或横线（default 已保留）');
      if (typeof entry.configDir !== 'string' || !entry.configDir.trim()) throw new Error(`Claude 账号 ${id} 缺少 configDir`);
      const dir = path.resolve(entry.configDir.trim().replace(/^~(?=[/\\])/, os.homedir()));
      const dirKey = configDirKey(dir);
      if (dirs.has(dirKey)) throw new Error(`Claude 账号 ${id} 与其他账号使用了同一个 configDir`);
      ids.add(id);
      dirs.add(dirKey);
      this.accounts.push(backupAccount(entry, dir));
    }
    const saved = cfg.claudeSelection;
    if (saved && ids.has(saved.active)) this.activeId = saved.active;
    this.rotation = (saved?.rotation ?? [...ids]).filter(id => ids.has(id));
  }

  get active(): ClaudeAccount {
    return this.accounts.find((account) => account.id === this.activeId)!;
  }

  get canFailover() {
    return this.accounts.length > 1;
  }

  info(): ClaudeAccountsInfo {
    const now = Date.now();
    return {
      active: this.activeId,
      rotation: [...this.rotation],
      profiles: this.accounts.map(({ id, label, auth, identity }) => {
        const until = this.blocks.get(id)?.get('');
        const limits = [...(this.blocks.get(id) ?? [])].filter(([key, at]) => key && at > now);
        return { id, label, auth, identity, limitedModels: limits.length ? Object.fromEntries(limits) : undefined, limitedUntil: until && until > now ? until : undefined };
      }),
    };
  }

  select(id: string) {
    if (!usable(this.find(id))) throw new Error('请先完成该 Claude 账号的登录');
    this.blocks.delete(id); // 手动选择也能立即重试刚恢复登录或额度的账号
    this.activate(id);
  }

  manage(cmd: ClaudeAccountAction) {
    switch (cmd.action) {
      case 'rotation': {
        if (!Array.isArray(cmd.ids) || new Set(cmd.ids).size !== cmd.ids.length) throw new Error('账号顺序无效');
        const rotation = cmd.ids.map(id => this.find(id).id);
        saveClaudeSelection({ active: this.activeId, rotation });
        this.rotation = rotation;
        this.onChange();
        return;
      }
      case 'add': {
        const label = this.label(cmd.label);
        const id = `profile-${randomBytes(8).toString('hex')}`;
        const configDir = path.join(os.homedir(), '.claude-errand', id);
        const profile = { id, label, configDir };
        this.save([...this.profiles, profile]);
        const account = backupAccount(profile, configDir);
        this.accounts.push(account);
        this.startLogin(account);
        return;
      }
      case 'add_api_key': {
        const label = this.label(cmd.label);
        const apiKey = typeof cmd.apiKey === 'string' ? cmd.apiKey.trim() : '';
        if (!/^sk-ant-[\w-]{20,300}$/.test(apiKey)) throw new Error('API Key 格式不对（应以 sk-ant- 开头）');
        const id = `profile-${randomBytes(8).toString('hex')}`;
        const configDir = path.join(os.homedir(), '.claude-errand', id);
        fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
        const profile = { id, label, configDir, apiKey };
        this.save([...this.profiles, profile]);
        this.accounts.push(backupAccount(profile, configDir));
        this.onChange();
        return;
      }
      case 'login':
        if (this.find(cmd.accountId).apiKey) throw new Error('API Key 账号不用登录');
        return this.startLogin(this.find(cmd.accountId));
      case 'cancel_login': {
        const account = this.find(cmd.accountId);
        const pending = this.loginProcesses.get(account.id);
        if (pending) pending.abort();
        return;
      }
      case 'rename': {
        const account = this.find(cmd.accountId);
        if (account.id === 'default') throw new Error('默认账号使用固定名称');
        const label = this.label(cmd.label);
        this.save(this.profiles.map((p) => p.id === account.id ? { ...p, label } : p));
        account.label = label;
        this.onChange();
        return;
      }
      case 'remove': {
        const account = this.find(cmd.accountId);
        if (account.id === 'default') throw new Error('默认 Claude 登录不能从 Awen 移除');
        this.save(this.profiles.filter((p) => p.id !== account.id));
        this.accounts.splice(this.accounts.indexOf(account), 1);
        this.rotation = this.rotation.filter(id => id !== account.id);
        this.loginProcesses.get(account.id)?.abort();
        this.loginProcesses.delete(account.id);
        this.blocks.delete(account.id);
        if (this.activeId === account.id) this.activate('default');
        else this.onChange();
        return;
      }
      case 'refresh':
        return void this.refreshStatus();
      default:
        throw new Error('未知的 Claude 账号操作');
    }
  }

  async refreshStatus() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      await Promise.all(this.accounts.map(async (account) => {
        if (this.loginProcesses.has(account.id) || account.apiKey) return;
        const previous = account.auth;
        const status = await this.auth.status(account);
        if (!status || !this.accounts.includes(account) || this.loginProcesses.has(account.id) || account.auth !== previous) return;
        Object.assign(account, status);
      }));
    } finally {
      this.refreshing = false;
      this.onChange();
    }
  }

  private find(id: string) {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) throw new Error('找不到这个 Claude 账号');
    return account;
  }

  private label(value: unknown) {
    const label = typeof value === 'string' ? value.trim() : '';
    if (!label || label.length > 40) throw new Error('账号名称需要 1–40 个字符');
    return label;
  }

  private save(profiles: ClaudeProfileConfig[]) {
    // 新加的登录默认只供手选。保留旧配置原有的候选范围。
    if (!this.cfg.claudeSelection) {
      const selection = { active: this.activeId, rotation: [...this.rotation] };
      saveClaudeSelection(selection);
      this.cfg.claudeSelection = selection;
    }
    saveClaudeAccounts(profiles);
    this.profiles = profiles;
  }

  private startLogin(account: ClaudeAccount) {
    if (this.loginProcesses.has(account.id)) throw new Error('该账号的登录正在进行，请在电脑浏览器里完成');
    const abort = new AbortController();
    this.loginProcesses.set(account.id, abort);
    account.auth = 'signing_in';
    this.onChange();
    void this.finishLogin(account, abort);
  }

  private async finishLogin(account: ClaudeAccount, abort: AbortController) {
    let completed = false;
    try {
      await this.auth.login(account, abort.signal);
      completed = true;
    } catch {}
    if (this.loginProcesses.get(account.id) !== abort) return;
    const status = await this.auth.status(account);
    if (this.loginProcesses.get(account.id) !== abort) return;
    this.loginProcesses.delete(account.id);
    account.auth = status?.auth === 'signed_in' || (completed && !status) ? 'signed_in'
      : abort.signal.aborted ? (status?.auth ?? 'signed_out') : 'login_failed';
    account.identity = status?.identity;
    if (account.auth === 'signed_in') this.blocks.delete(account.id);
    this.onChange();
  }

  private activate(id: string) {
    saveClaudeSelection({ active: id, rotation: this.rotation });
    this.activeId = id;
    this.onChange();
  }

  private next(model: string, tried: Set<string>, fixed?: string, previous?: string) {
    const now = Date.now();
    const first = previous && this.rotation.includes(previous) ? previous : this.activeId;
    const order = fixed ? [fixed] : [...new Set([first, this.activeId, ...this.rotation])];
    for (const id of order) {
      const account = this.accounts.find(a => a.id === id);
      if (!account) continue;
      const block = this.blocks.get(account.id);
      if (usable(account) && !tried.has(account.id) && Math.max(block?.get('') ?? 0, block?.get(model) ?? 0) <= now) return account;
    }
  }

  async run<T>(
    model: string | undefined,
    signal: AbortSignal,
    execute: (account: ClaudeAccount, attempt: AccountAttempt) => Promise<T>,
    onSwitch?: (from: ClaudeAccount, to: ClaudeAccount, reason: string) => void,
    fixed?: string, previous?: string,
  ): Promise<T> {
    if (this.cfg.claude === false) throw new Error('这台电脑没有启用 Claude，请选择 Codex 型号');
    const tried = new Set<string>();
    const modelKey = model ?? 'default';
    if (fixed) this.find(fixed);
    let account = this.next(modelKey, tried, fixed, previous);
    while (account) {
      signal.throwIfAborted();
      tried.add(account.id);
      const attempt = new AccountAttempt();
      try {
        return await execute(account, attempt);
      } catch (err) {
        if (signal.aborted) throw err;
        const failure = attempt.terminalError(err);
        if (!failure) {
          throw err;
        }
        const now = Date.now();
        const reset = failure.until && failure.until < 1e12 ? failure.until * 1000 : failure.until;
        const until = reset && Number.isFinite(reset) && reset > now ? reset : now + DEFAULT_COOLDOWN_MS;
        const block = this.blocks.get(account.id) ?? new Map<string, number>();
        block.set(failure.modelOnly ? modelKey : '', until);
        this.blocks.set(account.id, block);
        const next = this.next(modelKey, tried, fixed);
        this.onChange();
        if (!next && (fixed || failure.reason !== 'quota')) {
          throw Object.assign(failure, { interrupt: { reason: failure.reason === 'quota' ? 'quota' : 'auth', until, modelOnly: failure.modelOnly } satisfies InterruptInfo });
        }
        if (attempt.didWork) {
          const followUp = next ? `后续消息可用「${next.label}」接着处理。` : '有可用账号后可发消息接着处理。';
          throw Object.assign(new Error(`「${account.label}」${failure.message}。本轮已调用工具，进度已保留。${followUp}`), {
            interrupt: { reason: failure.reason === 'quota' ? 'quota' : 'auth', until, failover: !!next, modelOnly: failure.modelOnly } satisfies InterruptInfo,
          });
        }
        if (next) onSwitch?.(account, next, failure.message);
        account = next;
      }
    }
    // 都被限住了：最早恢复的那个时间
    const now = Date.now();
    const untils = this.accounts.filter(a => usable(a) && (fixed ? a.id === fixed : a.id === this.activeId || this.rotation.includes(a.id))).map((a) => Math.max(this.blocks.get(a.id)?.get('') ?? 0, this.blocks.get(a.id)?.get(modelKey) ?? 0)).filter((u) => u > now);
    throw Object.assign(new Error('当前没有可用的 Claude 账号。请在用量面板查看账号状态，待额度恢复或重新登录后再试。'), {
      interrupt: { reason: 'quota', ...(untils.length ? { until: Math.min(...untils) } : {}), modelOnly: this.accounts.some(a => usable(a) && (this.blocks.get(a.id)?.get('') ?? 0) <= now) } satisfies InterruptInfo,
    });
  }
}
