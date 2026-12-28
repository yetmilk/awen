// Gemini 的执行引擎：Google 的 Antigravity CLI（命令 agy）。找到它、安装它、用 Google 账号登录、查登录状态、退出登录、拿型号列表。
// 为什么不是 Gemini CLI（npm 包 @google/gemini-cli）：2026-12-19 实测，个人 Google 账号（免费 / AI Pro / Ultra）跑 Gemini CLI 一律报
//   “This client is no longer supported for Gemini Code Assist for individuals … migrate to the Antigravity suite”，它的型号表里也没有 Gemini 4（Carbon / Neon）。
// 找的顺序：config.json 的 gemini.path → 环境变量 AGY_BIN（测试用，GEMINI_BIN 也认）→ 官方安装脚本装的 ~/.local/bin/agy（Windows %LOCALAPPDATA%\agy\bin\agy.exe）
//   → PATH 上的 agy → macOS 上 Gemini.app 自带的 /Applications/Gemini.app/Contents/Helpers/agy。
// 登录：`agy login --no-browser` 打印 Google 登录网址并等“授权码”；用户在手机上登录后把页面上的授权码贴回 Awen，这里写进终端，进程退出码 0 就是登上了。
//   凭据由 agy 自己存在系统钥匙串里，Awen 不碰。登录状态用 `agy login --status`（0 已登录）查，结果缓存在这里给同步代码用。
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { ModelEntry, ModelList } from '../../shared/routing';
import { isGeminiId } from '../../shared/gemini';
import type { AgentConfig } from './config';
import { onPath, type CodexCmd } from './codex';
import { cliEnv, nodeBin } from './nodeenv';

export type GeminiCmd = CodexCmd;

const asCmd = (p: string): GeminiCmd => (/\.(c|m)?js$/i.test(p) ? { cmd: nodeBin(), pre: [p] } : { cmd: p, pre: [] });

/** agy 可能在的位置（不含 PATH） */
export function agyCandidates(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') return [path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')];
  const out = [path.join(home, '.local', 'bin', 'agy')];
  if (platform === 'darwin') out.push('/Applications/Gemini.app/Contents/Helpers/agy', path.join(home, 'Applications', 'Gemini.app', 'Contents', 'Helpers', 'agy'));
  return out;
}

/** 找 agy；没装返回 undefined */
export function findGemini(cfg: AgentConfig): GeminiCmd | undefined {
  if (cfg.gemini?.disabled) return undefined;
  const conf = cfg.gemini?.path || process.env.AGY_BIN || process.env.GEMINI_BIN;
  if (conf) return fs.existsSync(conf) ? asCmd(conf) : undefined;
  const [first, ...rest] = agyCandidates();
  const hit = [first, onPath('agy'), ...rest].find((f) => !!f && fs.existsSync(f));
  return hit ? asCmd(hit) : undefined;
}

export function geminiEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // 不让 agy 在 Awen 跑的进程里弹浏览器
  return { ...cliEnv(), NO_BROWSER: 'true', ...extra };
}

/** 跑一个 agy 子命令，收集输出 */
export function runGemini(c: GeminiCmd, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 60_000, cwd?: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(c.cmd, [...c.pre, ...args], { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...(cwd ? { cwd } : {}) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, out: String(stdout ?? ''), err: String(stderr ?? '') });
    });
  });
}

export async function geminiVersion(c: GeminiCmd, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const r = await runGemini(c, ['--version'], env, 30_000);
  return r.code === 0 ? r.out.match(/\d+\.\d+\.\d+[\w.\-]*/)?.[0] : undefined;
}

/** 在这台电脑上装 Antigravity CLI（官方安装脚本，装到 ~/.local/bin/agy 或 %LOCALAPPDATA%\agy\bin） */
export function installGemini(timeoutMs = 10 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const child = win
      ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      : spawn('bash', ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr?.on('data', (d) => (err = (err + d).slice(-2000)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once('error', (e) => (clearTimeout(timer), reject(new Error(`装不了：${e.message}`))));
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`安装 Antigravity CLI 失败（${code}）：${err.trim().split('\n').slice(-3).join(' ').slice(0, 300) || '没有输出'}`));
    });
  });
}

// ---------------- 登录状态（缓存给同步代码用） ----------------

let loginCache: { loggedIn: boolean; account?: string } = { loggedIn: false };

/** 用 Google 账号登录过（最近一次 checkGeminiLogin 的结果） */
export function geminiLoggedIn(): boolean {
  return loginCache.loggedIn;
}

/** 当前登录的 Google 账号（agy 报了才有） */
export function geminiAccount(): string | undefined {
  return loginCache.loggedIn ? loginCache.account : undefined;
}

/** 测试用 */
export function setGeminiLoginCache(v: { loggedIn: boolean; account?: string }) {
  loginCache = v;
}

/** 问 agy 登没登录（`agy login --status`，退出码 0 = 已登录），顺带记下账号 */
export async function checkGeminiLogin(c: GeminiCmd | undefined, env: NodeJS.ProcessEnv = geminiEnv()): Promise<boolean> {
  if (!c) return (loginCache = { loggedIn: false }).loggedIn;
  const r = await runGemini(c, ['login', '--status'], env, 30_000);
  const account = `${r.out}\n${r.err}`.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0];
  loginCache = { loggedIn: r.code === 0, ...(r.code === 0 && account ? { account } : {}) };
  return loginCache.loggedIn;
}

/** 退出登录（`agy logout` 清掉钥匙串里的凭据） */
export async function geminiLogout(c: GeminiCmd | undefined, env: NodeJS.ProcessEnv = geminiEnv()) {
  if (c) await runGemini(c, ['logout'], env, 30_000);
  loginCache = { loggedIn: false };
}

/**
 * `agy models` 的输出（一行一个：原始 ID、空格、显示名，例如 “gemini-4-neon-xhigh   Gemini Neon (XHigh)”）→ 型号列表。
 * 只留 gemini- / gemma- 开头的（agy 里也有 Claude 型号，Claude 的走 Claude Code，不从这里跑）。也认 JSON 数组（以后加了 --json 时）。
 */
export function parseGeminiModels(out: string): ModelEntry[] {
  const models: ModelEntry[] = [];
  const add = (id: string, name?: string) => {
    if (!isGeminiId(id) || models.some((x) => x.id === id)) return;
    const n = name && name !== id ? name : undefined;
    models.push({ id, kind: /image/i.test(id) ? 'image' : /embedding|tts|live|audio/i.test(id) ? 'other' : 'text', ...(n ? { name: n } : {}) });
  };
  const t = out.trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      const arr = Array.isArray(j) ? j : Array.isArray(j?.models) ? j.models : [];
      for (const m of arr) add(String(m?.id ?? m?.modelId ?? m?.slug ?? m?.name ?? ''), typeof m?.displayName === 'string' ? m.displayName : typeof m?.label === 'string' ? m.label : undefined);
      return models;
    } catch {}
  }
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.replace(ANSI, '').trim().replace(/^[*>•\-]\s*/, '');
    const m = line.match(/^((?:gemini|gemma)-[\w.\-]+)(?:\s+(.+))?$/i);
    if (m) add(m[1], m[2]?.replace(/\s*[(（]?\s*(current|default|当前|默认)\s*[)）]?\s*$/i, '').trim() || undefined);
  }
  return models;
}

/** 型号列表：问 agy（`agy models`，只列登录的账号能用的）。在临时目录里跑，免得读进某个项目的配置。 */
export async function geminiModels(c: GeminiCmd, env: NodeJS.ProcessEnv = geminiEnv()): Promise<ModelList> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-gemini-'));
  try {
    const r = await runGemini(c, ['models'], env, 60_000, cwd);
    const models = parseGeminiModels(r.out);
    if (!models.length) return { provider: 'google', source: 'gemini_cli', at: Date.now(), models, error: `拿型号列表失败：${(r.err || r.out).replace(ANSI, '').trim().split('\n').slice(-2).join(' ').slice(0, 160) || `退出码 ${r.code}`}` };
    return { provider: 'google', source: 'gemini_cli', at: Date.now(), models };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

// ---------------- 登录 ----------------

const ANSI = /\u001b\[[0-9;?<>=]*[A-Za-z~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[()][A-Z0-9]/g;
const plain = (s: string) => s.replace(ANSI, '');

/** 终端输出里的 Google 登录网址 */
export function parseGeminiAuthUrl(text: string): string | undefined {
  return plain(text).match(/https:\/\/accounts\.google\.com\/o\/oauth2\/[^\s"'<>│]+/)?.[0];
}

export interface GeminiLoginHandle {
  /** 把授权码写进终端 */
  submit(code: string): void;
  cancel(): void;
}

type Pty = { spawn(file: string, args: string[], opt: Record<string, unknown>): { onData(cb: (d: string) => void): void; onExit(cb: (e: { exitCode: number }) => void): void; write(d: string): void; kill(): void } };

function loadPty(): Pty | undefined {
  try {
    const req = createRequire(import.meta.url);
    const dir = path.dirname(req.resolve('node-pty/package.json'));
    if (process.platform !== 'win32')
      for (const helper of [path.join(dir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'), path.join(dir, 'build', 'Release', 'spawn-helper')]) {
        try {
          const st = fs.statSync(helper);
          if (!(st.mode & 0o111)) fs.chmodSync(helper, st.mode | 0o755);
        } catch {}
      }
    return req('node-pty') as Pty;
  } catch {
    return undefined;
  }
}

/** agy login 失败时终端里的输出 → 手机上看的原因（去掉回显的授权码） */
export function agyLoginError(out: string, code = ''): string {
  let t = plain(out);
  if (code) t = t.split(code).join('');
  const lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = [...lines].reverse().find((l) => /^(Error|error)[:\s]/.test(l)) ?? [...lines].reverse().find((l) => /error|failed|denied|not (allowed|available|eligible|supported)|unable/i.test(l));
  const raw = (err ?? lines[lines.length - 1] ?? '').replace(/^E\d{4} [\d:.]+\s+\d+ \S+\]\s*/, '').slice(0, 300);
  if (/invalid_grant|Malformed auth code/i.test(raw)) return `授权码不对或已过期：每次点登录网址都会变，要用这一次网址登录后给的授权码，复制完整（${raw}）`;
  if (/not (eligible|available) .*location|UNSUPPORTED_LOCATION|location is not supported/i.test(raw))
    return `这个 Google 账号所在国家 / 地区用不了 Antigravity（Google 按账号关联的国家判断，不看电脑的网络）：换一个关联国家受支持的账号登录，或在 https://policies.google.com/country-association-form 申请改账号的国家 / 地区（${raw}）`;
  if (/state mismatch/i.test(raw)) return `贴的是旧登录网址的结果：用这一次的登录网址重新登录（${raw}）`;
  return raw ? `登录没有完成，agy 报：${raw}` : '登录没有完成（agy 没说原因）';
}

/**
 * 开始登录（`agy login --no-browser`）：拿到网址 onUrl；登录成功（进程退出码 0 且 `agy login --status` 认）onDone(null)，失败 onDone(原因)。
 * 授权码几分钟就过期，这里 6 分钟还没完成就结束。
 */
export function startGeminiLogin(c: GeminiCmd, onUrl: (url: string) => void, onDone: (err: string | null) => void, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; pty?: Pty } = {}): GeminiLoginHandle {
  const pty = opts.pty ?? loadPty();
  if (!pty) {
    queueMicrotask(() => onDone('这台电脑的电脑端缺少终端组件（node-pty），没法登录 Gemini'));
    return { submit() {}, cancel() {} };
  }
  const env = { ...geminiEnv(), ...(opts.env ?? {}) } as Record<string, string>;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-gemini-login-'));
  const term = pty.spawn(c.cmd, [...c.pre, 'login', '--no-browser'], { name: 'xterm-256color', cols: 4000, rows: 50, cwd, env });
  let buf = '';
  let url: string | undefined;
  let finished = false;
  let submitted = false;
  const done = (err: string | null) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try {
      term.kill();
    } catch {}
    fs.rmSync(cwd, { recursive: true, force: true });
    onDone(err);
  };
  let code = '';
  let afterSubmit = 0;
  term.onData((d) => {
    buf = (buf + d).slice(-20000);
    if (!url) {
      url = parseGeminiAuthUrl(buf);
      if (url) onUrl(url);
    }
  });
  term.onExit(({ exitCode }) => {
    if (finished) return;
    if (!submitted) return done('登录已结束');
    // 等一下终端里最后的输出
    setTimeout(() => {
      if (finished) return;
      if (exitCode !== 0) {
        const why = agyLoginError(buf.slice(afterSubmit), code);
        console.log(`[connect] Gemini 登录失败：${why}`);
        return done(why);
      }
      void checkGeminiLogin(c, env).then(
        (ok) => done(ok ? null : '登录没有完成：agy 说还没登录'),
        () => done('登录没有完成'),
      );
    }, 300);
  });
  const timer = setTimeout(() => done('超过 6 分钟没有完成登录，授权码已过期'), opts.timeoutMs ?? 6 * 60_000);
  return {
    submit(c: string) {
      submitted = true;
      code = c.trim();
      afterSubmit = buf.length;
      term.write(code + '\r');
    },
    cancel: () => done('已取消'),
  };
}
