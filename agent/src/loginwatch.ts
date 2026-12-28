// 在 Awen 外面（终端、网页、别的 App）重新登录 / 换号 / 退出后，自动把登录状态、型号、额度刷新并上报，不用手动刷新或重启电脑端。
// - 每分钟比一次三家登录凭据的“指纹”（本机文件，macOS 上 Claude 的看钥匙串条目），不联网、不耗额度；变了才去问命令行。
// - 指纹之外兜底：Claude、Gemini 的登录状态每 10 分钟问一次命令行；Gemini 装了但没登录时每 3 分钟问一次（它的凭据可能只在系统钥匙串里，看不到变化）。
// - 指纹只在内存里比对（哈希），不写日志、不上报。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tickMs = Number(process.env.LOGIN_WATCH_MS) || 60_000;
export const LOGIN_WATCH = {
  tickMs,
  /** 指纹没变也问一次命令行 */
  recheckMs: 10 * 60_000,
  /** 没登录的 Gemini 多久复查一次 */
  downMs: 3 * 60_000,
  /** 账号没换、只是令牌变了：两次复查至少隔多久（命令行自己会续期写凭据，别跟着转圈） */
  credGapMs: 3 * tickMs,
};

/** who：哪个账号；cred：这次登录的凭据（同一账号重新登录、令牌续期都会变） */
export interface LoginMark { who: string; cred: string }
export type LoginChange = 'who' | 'cred';

export const loginDiff = (a: LoginMark, b: LoginMark): LoginChange | undefined => (a.who !== b.who ? 'who' : a.cred !== b.cred ? 'cred' : undefined);

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v) ?? '').digest('hex').slice(0, 16);

/** 没有这个文件是 null；读到一半 / 没权限抛错（这一次不比，下次再看） */
function readJson(file: string): any {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return JSON.parse(text);
}

/** 钥匙串条目的修改时间。只看属性、不取内容，不会弹授权框；没有这一条返回 '' */
function keychainStamp(service: string): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('security', ['find-generic-password', '-s', service], { timeout: 5000 }, (err, out) => {
      if (!err) return resolve(/"mdat"<timedate>=(\S+)/.exec(String(out))?.[1] ?? '');
      (err as { code?: unknown }).code === 44 ? resolve('') : reject(err); // 44 = 没有这一条
    }),
  );
}

const keychainRead = (service: string) =>
  new Promise<string>((resolve, reject) => execFile('security', ['find-generic-password', '-s', service, '-w'], { timeout: 5000 }, (err, out) => (err ? reject(err) : resolve(String(out)))));

const oauthHash = (o: any) => hash([o?.accessToken, o?.refreshToken]);
const chain = new Map<string, { stamp: string; cred: string }>();
/** 钥匙串里 Claude 登录令牌的哈希。同一条里还存着 MCP 的令牌，所以不能只看修改时间；修改时间变了才读一次内容 */
export async function keychainCred(service: string, stampOf = keychainStamp, read = keychainRead): Promise<string> {
  const stamp = await stampOf(service);
  if (!stamp) return '';
  const old = chain.get(service);
  if (old?.stamp === stamp) return old.cred;
  const cred = oauthHash(JSON.parse((await read(service)).trim())?.claudeAiOauth);
  chain.set(service, { stamp, cred });
  return cred;
}

/** Claude Code 的登录：账号写在 .claude.json，令牌在 .credentials.json（macOS 在钥匙串，自定义目录的条目名带目录哈希） */
export async function claudeMark(configDir?: string, platform = process.platform, chainCred: (service: string) => Promise<string> = keychainCred): Promise<LoginMark> {
  const acct = readJson(path.join(configDir || os.homedir(), '.claude.json'))?.oauthAccount;
  const oauth = readJson(path.join(configDir || path.join(os.homedir(), '.claude'), '.credentials.json'))?.claudeAiOauth;
  const service = `Claude Code-credentials${configDir ? `-${createHash('sha256').update(configDir).digest('hex').slice(0, 8)}` : ''}`;
  return {
    who: hash([acct?.accountUuid, acct?.organizationUuid]),
    cred: hash([oauthHash(oauth), platform === 'darwin' ? await chainCred(service) : '']),
  };
}

/** id_token 里是哪个用户（团队版同一个工作区换人，account_id 不变） */
function tokenUser(jwt: unknown): string | undefined {
  try {
    const sub = JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'))?.sub;
    return typeof sub === 'string' ? sub : undefined;
  } catch {
    return undefined;
  }
}

/** Codex 的登录（CODEX_HOME/auth.json） */
export function codexMark(codexHome: string): LoginMark {
  const t = readJson(path.join(codexHome, 'auth.json'))?.tokens;
  return { who: hash([!!(t?.access_token || t?.refresh_token), t?.account_id, tokenUser(t?.id_token)]), cred: hash([t?.access_token, t?.refresh_token]) };
}

/** agy 的登录：令牌文件（有的系统上只在钥匙串里，那就靠定时问命令行）。文件里看不出是哪个账号，账号由命令行报 */
export function geminiMark(home = os.homedir()): LoginMark {
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  const cred = ['antigravity-oauth-token', 'antigravity-oauth-token-unified'].map((f) => {
    try {
      return fs.readFileSync(path.join(dir, f), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  });
  return { who: '', cred: hash(cred) };
}

/** 一处要盯的登录 */
export interface LoginTarget {
  /** 去重用；同一个 key 的指纹前后比 */
  key: string;
  mark: () => LoginMark | Promise<LoginMark>;
  /** 指纹变了（change）或到了该复查的时候（没有 change）。返回 false = 没查成，下次再来 */
  check: (change?: LoginChange) => Promise<boolean>;
  /** 多久没查过就复查一次；不写 = 只看指纹 */
  every?: () => number;
}

export class LoginWatch {
  private seen = new Map<string, { mark?: LoginMark; at: number; credAt?: number }>();
  private busy = false;
  private timer?: NodeJS.Timeout;

  constructor(private targets: () => LoginTarget[], private now: () => number = Date.now) {}

  start() {
    void this.tick();
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), LOGIN_WATCH.tickMs);
    this.timer.unref?.();
  }

  /** 看一遍。第一次只记下指纹（刚启动 / 连上时本来就会查一遍） */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await Promise.all(this.targets().map((t) => this.look(t).catch(() => {})));
    } finally {
      this.busy = false;
    }
  }

  /** 主动同步某一项当前指纹（不触发 check）：避免本机刚跑失败的 CLI 改写凭据文件，下一次 tick 误判成用户外部重新登录 */
  async sync(key: string) {
    const t = this.targets().find((x) => x.key === key);
    if (!t) return;
    const mark = await Promise.resolve().then(t.mark).catch(() => undefined);
    if (!mark) return;
    const old = this.seen.get(key);
    this.seen.set(key, { mark, at: old?.at ?? this.now(), ...(old?.credAt !== undefined ? { credAt: old.credAt } : {}) });
  }

  private async look(t: LoginTarget) {
    const old = this.seen.get(t.key);
    const mark = await Promise.resolve().then(t.mark).catch(() => undefined);
    if (!old) return void this.seen.set(t.key, { mark, at: this.now() });
    const change = old.mark && mark ? loginDiff(old.mark, mark) : undefined;
    old.mark ??= mark;
    if (!change && !(t.every && this.now() - old.at >= t.every())) return;
    if (change === 'cred' && old.credAt && this.now() - old.credAt < LOGIN_WATCH.credGapMs) return;
    if (!(await t.check(change))) {
      if (!change) old.at = this.now(); // 定时复查没查成：等下一个周期；凭据变了没查成：下次接着查
      return;
    }
    // 查的过程中凭据又变了的话，记的是查之前的指纹，下次还会再查
    this.seen.set(t.key, { mark: mark ?? old.mark, at: this.now(), credAt: change === 'cred' ? this.now() : change ? undefined : old.credAt });
  }
}
