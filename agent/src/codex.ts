// OpenAI Codex 命令行（npm 包 @openai/codex）：找到它、安装它、设备码登录、查登录状态、退出登录。
// 找的顺序：config.json 的 openai.codexPath → 环境变量 CODEX_BIN（测试用）→ 否则在 npm 全局目录里的 @openai/codex/bin/codex.js（用本进程的 node 跑，
// Windows 上不用经过 codex.cmd）、PATH 上的 codex、Codex 桌面版自带的 codex.exe 里挑版本最新的。
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import { codexAppBins, pickNewestCodex } from './codexpick';
import { cliEnv, isProgram, nodeBin } from './nodeenv';

export interface CodexCmd {
  cmd: string;
  pre: string[];
}

let npmRoot: string | null | undefined;

export function globalNpmRoot(): string | null {
  if (npmRoot !== undefined) return npmRoot;
  try {
    const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], { encoding: 'utf8', timeout: 15_000, windowsHide: true, shell: process.platform === 'win32' });
    npmRoot = r.status === 0 ? r.stdout.trim() || null : null;
  } catch {
    npmRoot = null;
  }
  return npmRoot;
}

const asCmd = (p: string): CodexCmd => (/\.(c|m)?js$/i.test(p) ? { cmd: nodeBin(), pre: [p] } : { cmd: p, pre: [] });

export function onPath(name: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe'] : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const e of exts) {
      const f = path.join(dir, name + e);
      if (dir && isProgram(f)) return f;
    }
  }
}

/** 找 codex；没装返回 undefined */
export function findCodex(cfg: AgentConfig): CodexCmd | undefined {
  const conf = cfg.openai?.codexPath || process.env.CODEX_BIN;
  if (conf) return fs.existsSync(conf) ? asCmd(conf) : undefined;
  const root = globalNpmRoot();
  const js = root && path.join(root, '@openai', 'codex', 'bin', 'codex.js');
  // 几份都在时挑版本最新的（ChatGPT 按 codex 版本下发新型号，见 codexpick.ts）；版本一样按这个顺序
  const best = pickNewestCodex([js, onPath('codex'), ...codexAppBins()].filter((f): f is string => !!f));
  return best ? asCmd(best) : undefined;
}

/**
 * Windows 上装了 Codex 桌面版（Microsoft Store 的 OpenAI.Codex）时自带的命令行：
 * %LOCALAPPDATA%\OpenAI\Codex\bin\<版本哈希>\codex.exe（更新后哈希目录会变，取最新的那个）。
 */
export function codexAppBin(localAppData = process.env.LOCALAPPDATA, platform = process.platform): string | undefined {
  if (platform !== 'win32' || !localAppData) return undefined;
  const dir = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
  let best: { f: string; t: number } | undefined;
  try {
    for (const d of fs.readdirSync(dir)) {
      const f = path.join(dir, d, 'codex.exe');
      try {
        const t = fs.statSync(f).mtimeMs;
        if (!best || t > best.t) best = { f, t };
      } catch {
        /* 这个目录里没有 */
      }
    }
  } catch {
    return undefined;
  }
  return best?.f;
}

/** 重新找（装完之后） */
export function forgetNpmRoot() {
  npmRoot = undefined;
}

export function codexEnv(cfg: AgentConfig, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...cliEnv(), ...extra };
  if (cfg.openai?.codexHome) env.CODEX_HOME = cfg.openai.codexHome.replace(/^~(?=[/\\]|$)/, os.homedir());
  return env;
}

/** 跑一个 codex 子命令，收集输出 */
export function runCodex(c: CodexCmd, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 30_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    execFile(c.cmd, [...c.pre, ...args], { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException & { code?: unknown }).code === 'ENOENT' ? -1 : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout ?? ''}\n${stderr ?? ''}` });
    });
  });
}

export async function codexVersion(c: CodexCmd, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const r = await runCodex(c, ['--version'], env, 15_000);
  return r.code === 0 ? r.out.match(/\d+\.\d+\.\d+[\w.\-]*/)?.[0] : undefined;
}

/** 在这台电脑上装 Codex（npm install -g @openai/codex） */
export function installCodex(timeoutMs = 10 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const child = spawn(win ? 'npm.cmd' : 'npm', ['install', '-g', '@openai/codex@latest', '--no-audit', '--no-fund'], { windowsHide: true, shell: win, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr?.on('data', (d) => (err = (err + d).slice(-2000)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once('error', (e) => (clearTimeout(timer), reject(new Error(`装不了：${e.message}`))));
    child.once('close', (code) => {
      clearTimeout(timer);
      forgetNpmRoot();
      if (code === 0) resolve();
      else reject(new Error(`npm install 失败（${code}）：${err.trim().split('\n').slice(-3).join(' ').slice(0, 300) || '没有输出'}`));
    });
  });
}

/** 设备码登录输出里的登录地址和验证码 */
export function parseDeviceAuth(text: string): { url?: string; code?: string; minutes?: number } {
  const plain = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const url = plain.match(/https:\/\/[^\s"'<>]+/g)?.find((u) => /device|activate|codex|auth/i.test(u));
  const code = plain.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,6}\b/)?.[0];
  const minutes = Number(plain.match(/(\d+)\s*min/i)?.[1]) || undefined;
  return { ...(url ? { url } : {}), ...(code ? { code } : {}), ...(minutes ? { minutes } : {}) };
}

export interface DeviceLoginHandle {
  child: ChildProcess;
  cancel(): void;
}

/**
 * codex login --device-auth：读到地址和验证码就 onCode；进程正常退出 onDone(null)，失败 onDone(原因)。
 * 15 分钟没完成就结束（验证码大约也是这么久过期）。
 */
export function startDeviceLogin(c: CodexCmd, env: NodeJS.ProcessEnv, onCode: (x: { url: string; code: string; minutes?: number }) => void, onDone: (err: string | null) => void, timeoutMs = 15 * 60_000): DeviceLoginHandle {
  const child = spawn(c.cmd, [...c.pre, 'login', '--device-auth'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  let told = false;
  let finished = false;
  const done = (err: string | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    onDone(err);
  };
  const take = (d: Buffer) => {
    buf = (buf + d.toString('utf8')).slice(-8000);
    if (told) return;
    const p = parseDeviceAuth(buf);
    if (p.url && p.code) {
      told = true;
      onCode({ url: p.url, code: p.code, ...(p.minutes ? { minutes: p.minutes } : {}) });
    }
  };
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  const timer = setTimeout(() => {
    child.kill();
    done('超过 15 分钟没有完成授权，验证码已过期');
  }, timeoutMs);
  child.once('error', (e) => done(`启动 codex 失败：${e.message}`));
  child.once('close', (code) => {
    if (code === 0) return done(null);
    const last = buf.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300);
    done(/device.*(not enabled|disabled)|enable device/i.test(buf) ? '这个 ChatGPT 账号没开“设备码登录”：到 ChatGPT → 设置 → 安全 里打开（团队 / 企业账号要管理员开）' : `登录没有完成${last ? `：${last}` : ''}`);
  });
  return {
    child,
    cancel: () => {
      child.kill();
      done('已取消');
    },
  };
}

/** Codex 有没有用 ChatGPT 账号登录（看 auth.json 里有没有令牌，不读出令牌） */
export function chatgptLoggedIn(codexHome: string, subscriptionOnly = false): boolean {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8'));
    if (subscriptionOnly && (auth?.OPENAI_API_KEY || (auth?.auth_mode && auth.auth_mode !== 'chatgpt'))) return false;
    return !!(auth?.tokens?.access_token || auth?.tokens?.refresh_token);
  } catch {
    return false;
  }
}
