// 安装包版（Awen 桌面 App / 一行命令安装）里的 agent：不在 git 仓库里，版本和更新都不靠 git。
// - 由桌面 App 的守护（desktop-app/src/agenthost.js）启动：环境变量 ERRAND_PACKAGED=1、ERRAND_HOME=App 的 agent-home
//   （用户另选了数据目录时 App 还传 ERRAND_DATA_DIR，datahome.ts 把 agent-home 挪到 ERRAND_PKG_HOME，下面的 awenHome() 用它），
//   agent 程序是打包好的单个 agent.mjs（agent/scripts/build-package.mjs 打的），放在 <ERRAND_HOME>/agent/versions/<版本>/ 或 App 自带的目录里。
// - 版本：构建时写进 package.json 旁边的 build.json（version、commit）。
// - 更新：读 relay 的 /releases/agent/latest.json（{version, commit, files: {<平台-架构>: {file, sha256, size}}}），
//   新版本就下载 tgz → 校验 sha256 → 解压到 versions/<新版本>/ → 写 pending.json → 等空闲退出；守护看到 pending 就换成新版本启动，
//   新版本启动后连续崩溃由守护退回旧版本（见 agenthost.js）。整个过程只替换 JS 文件，不改 .app / .exe，所以没签名的 Mac 上也能更新。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentVersionInfo } from '../../shared/protocol';

export const PACKAGED = process.env.ERRAND_PACKAGED === '1';

export interface BuildInfo {
  version: string;
  commit: string;
  builtAt?: string;
}

export interface AgentRelease {
  version: string;
  commit: string;
  /** 键是 <platform>-<arch>，例如 darwin-arm64、win32-x64 */
  files: Record<string, { file: string; sha256: string; size: number }>;
  notes?: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function buildInfo(dir = HERE): BuildInfo | undefined {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(dir, 'build.json'), 'utf8'));
    if (typeof b?.version === 'string' && typeof b?.commit === 'string') return b;
  } catch {}
  return undefined;
}

/** 1.4.10 > 1.4.9；不是 x.y.z 的按 0 算 */
export function compareVersions(a: string, b: string): number {
  const p = (v: string) => v.split(/[.+-]/).slice(0, 3).map((x) => Number(x) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** wss://host/ws → https://host */
export function httpBase(relayUrl: string): string {
  const u = new URL(relayUrl);
  u.protocol = u.protocol === 'ws:' ? 'http:' : 'https:';
  u.pathname = '/';
  u.search = '';
  return u.origin;
}

export const platformKey = () => `${process.platform}-${process.arch}`;

let lastRelease: AgentRelease | undefined;
let fetchedAt: number | undefined;

async function fetchLatest(relayUrl: string): Promise<AgentRelease | undefined> {
  const res = await fetch(`${httpBase(relayUrl)}/releases/agent/latest.json`, { signal: AbortSignal.timeout(30_000), cache: 'no-store' });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`读不到最新版本（HTTP ${res.status}）`);
  const r = (await res.json()) as AgentRelease;
  if (typeof r?.version !== 'string' || typeof r?.commit !== 'string' || !r.files) throw new Error('latest.json 格式不对');
  return r;
}

/**
 * 安装包版的版本信息，套用 git 版的格式让 relay 照常显示和自动更新：
 * commit = 构建时的提交；originMain = 服务器上最新发布的提交；behind = 有更新的版本就是 1。另带 pkg（版本号）、latest（最新版本号）。
 */
export async function pkgVersion(relayUrl: string, fetchNow: boolean): Promise<AgentVersionInfo | undefined> {
  const b = buildInfo();
  if (!b) return undefined;
  if (fetchNow) {
    try {
      lastRelease = await fetchLatest(relayUrl);
      fetchedAt = Date.now();
    } catch (err) {
      console.warn('[update] 查最新版本失败：', (err as Error).message);
    }
  }
  const newer = !!lastRelease && compareVersions(lastRelease.version, b.version) > 0 && !!lastRelease.files[platformKey()] && !badVersions().includes(lastRelease.version);
  return {
    commit: b.commit,
    dirty: false,
    pkg: b.version,
    ...(lastRelease ? { latest: lastRelease.version, originMain: newer ? lastRelease.commit : b.commit, ahead: 0, behind: newer ? 1 : 0 } : {}),
    ...(fetchedAt ? { fetchedAt } : {}),
  };
}

/** 守护记下的、在这台电脑上起不来被退回的版本（不再自动更新到它们） */
export const badVersions = () => (process.env.ERRAND_BAD_VERSIONS ?? '').split(',').filter(Boolean);

/** 上次换新版本后起不来、守护退回了：取出说明（只取一次），连上 relay 后报“更新失败已退回” */
export function takePkgRevertNotice(): string | undefined {
  try {
    const file = path.join(awenHome(), 'agent', 'reverted.json');
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    return `更新到 ${r.from} 失败（${r.reason}），已自动退回 ${r.to ?? '原来的版本'}`;
  } catch {
    return undefined;
  }
}

/** 最近一次查到的最新版本号（给 App 的托盘显示） */
export const latestKnown = () => lastRelease?.version;

/** 安装包版的 agent-home（版本、pending、reverted 都在这，和 App 的守护对得上）：用户另选了数据目录时 ERRAND_HOME 是数据目录，这个在 ERRAND_PKG_HOME（见 datahome.ts） */
export function awenHome(): string {
  const h = process.env.ERRAND_PKG_HOME || process.env.ERRAND_HOME;
  if (!h) throw new Error('没有 ERRAND_HOME（安装包版由桌面 App 启动时设置）');
  return h;
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

function untar(file: string, dest: string): Promise<void> {
  // macOS 自带 bsdtar；Windows 10 1803 起自带 tar.exe（System32），不依赖 PATH
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((resolve, reject) =>
    execFile(tar, ['-xzf', file, '-C', dest], { windowsHide: true, timeout: 5 * 60_000 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve())),
  );
}

/** 下载并解压新版本到 versions/<版本>/，返回目录；已经下好的直接用 */
export async function downloadRelease(relayUrl: string, r: AgentRelease, home = awenHome()): Promise<string> {
  const f = r.files[platformKey()];
  if (!f) throw new Error(`新版本 ${r.version} 没有 ${platformKey()} 的包`);
  if (!/^[\w.+-]+\.tgz$/.test(f.file) || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error('latest.json 里的文件名或校验值不对');
  if (!/^[\w.+-]+$/.test(r.version)) throw new Error('版本号不对');
  const versions = path.join(home, 'agent', 'versions');
  const dir = path.join(versions, r.version);
  if (buildInfo(dir)?.version === r.version && fs.existsSync(path.join(dir, 'agent.mjs'))) return dir;
  fs.mkdirSync(versions, { recursive: true });
  const tmp = path.join(versions, `.dl-${r.version}-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tgz = path.join(tmp, f.file);
  try {
    const res = await fetch(`${httpBase(relayUrl)}/releases/agent/${encodeURIComponent(f.file)}`, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）`);
    const { Readable } = await import('node:stream');
    const { pipeline } = await import('node:stream/promises');
    await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(tgz));
    const got = await sha256File(tgz);
    if (got !== f.sha256) throw new Error('下载的文件校验不对（sha256 不一致），没有更新');
    const out = path.join(tmp, 'x');
    fs.mkdirSync(out);
    await untar(tgz, out);
    const b = buildInfo(out);
    if (b?.version !== r.version || !fs.existsSync(path.join(out, 'agent.mjs'))) throw new Error('新版本的包内容不对（缺 agent.mjs 或版本号对不上）');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(out, dir);
    return dir;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 告诉守护：下次启动换成这个版本（守护负责切换、崩溃退回） */
export function writePending(version: string, from: string, home = awenHome()) {
  const file = path.join(home, 'agent', 'pending.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version, from, at: Date.now() }));
}

/** 一键更新（安装包版）：查最新 → 下载解压 → 写 pending → 交给调用方等空闲退出 */
export async function pkgPrepareUpdate(relayUrl: string, report: (phase: 'fetching' | 'installing' | 'done', text: string) => void): Promise<{ to: string; from: string } | undefined> {
  const b = buildInfo();
  if (!b) throw new Error('安装包缺少 build.json，没法判断版本');
  report('fetching', '正在查最新版本');
  const r = await fetchLatest(relayUrl);
  lastRelease = r;
  fetchedAt = Date.now();
  if (!r || compareVersions(r.version, b.version) <= 0) {
    report('done', `已经是最新（${b.version}）`);
    return undefined;
  }
  if (badVersions().includes(r.version)) throw new Error(`新版本 ${r.version} 之前在这台电脑上起不来、已经退回过，不再自动更新到这个版本（等下一个版本）`);
  report('installing', `正在下载 ${r.version}`);
  await downloadRelease(relayUrl, r);
  writePending(r.version, b.version);
  return { to: r.version, from: b.version };
}
