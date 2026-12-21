import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeAccountsInfo } from '../../shared/protocol';
import type { ClaudeAccount } from './accounts';

type AuthStatus = Pick<ClaudeAccountsInfo['profiles'][number], 'auth' | 'identity'>;
const require = createRequire(import.meta.url);

function executable(configured?: string): string {
  if (configured && !(process.platform === 'win32' && /\.(cmd|bat)$/i.test(configured))) return configured;
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  for (const candidate of process.platform === 'linux' ? [pkg, `${pkg}-musl`] : [pkg]) {
    try { return path.join(path.dirname(require.resolve(`${candidate}/package.json`)), name); } catch {}
  }
  return name;
}

function maskedEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const email = value.trim().match(/^([^@\s]+)@([^@\s]+)$/);
  if (email) return `${email[1].slice(0, 2)}…@${email[2].slice(0, 100)}`;
}

export class ClaudeAuth {
  private cli: string;

  constructor(configured?: string) {
    this.cli = executable(configured);
  }

  status(account: ClaudeAccount, subscriptionOnly = false): Promise<AuthStatus | undefined> {
    return new Promise((resolve) => {
      execFile(this.cli, ['auth', 'status', '--json'], {
        cwd: os.homedir(), env: account.env, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024,
      }, (_err, stdout) => {
        try {
          const status = JSON.parse(stdout);
          if (subscriptionOnly && (status?.authMethod !== 'claude.ai' || status?.apiProvider !== 'firstParty')) return resolve(undefined);
          if (typeof status?.loggedIn === 'boolean') {
            return resolve({ auth: status.loggedIn ? 'signed_in' : 'signed_out', identity: status.loggedIn ? maskedEmail(status.email) : undefined });
          }
        } catch {}
        resolve(undefined);
      });
    });
  }

  /** 由本机 Claude Code 打开授权浏览器。Awen 不接收授权 URL、验证码或令牌。 */
  login(account: ClaudeAccount, signal: AbortSignal): Promise<void> {
    if (account.env?.CLAUDE_CONFIG_DIR) fs.mkdirSync(account.env.CLAUDE_CONFIG_DIR, { recursive: true, mode: 0o700 });
    return new Promise((resolve, reject) => {
      const child = spawn(this.cli, ['auth', 'login', '--claudeai'], {
        cwd: os.homedir(), env: account.env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], signal,
      });
      const deadline = setTimeout(() => child.kill(), 8 * 60_000);
      deadline.unref();
      child.once('error', () => {
        clearTimeout(deadline);
        reject(new Error('无法启动 Claude Code 登录'));
      });
      child.once('close', (code) => {
        clearTimeout(deadline);
        if (code === 0) resolve();
        else reject(new Error('Claude 登录未完成'));
      });
    });
  }
}
