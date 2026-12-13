// 这台电脑上可能同时有好几份 codex（npm 全局装的、PATH 上的、Codex 桌面版自带的），挑版本号最新的那个用。
// 为什么要挑：ChatGPT 按 codex 的版本下发能用的型号（2026-12 实测：0.174 拿不到 gpt-6.3-astra，0.177.1 才有），
// 用旧 codex 跑新型号会报 “model is not supported when using Codex with a ChatGPT account”。
// Windows 上 Codex 桌面版（Microsoft Store 包 OpenAI.Codex）的命令行有两处：
// - %LOCALAPPDATA%\OpenAI\Codex\bin\<哈希>\codex.exe：老版本桌面版放的，更新后不一定跟着换（台式机上一直停在 0.167）；
// - <安装目录>\app\resources\codex.exe：跟着 Store 更新走，安装目录（C:\Program Files\WindowsApps\OpenAI.Codex_<版本>_…）
//   列不出来，只能问 Get-AppxPackage。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** 从 `codex --version` 的输出里取版本号（codex-cli 0.177.1 → [0,177,1]，带 -alpha 之类的算比正式版旧一点） */
export function parseCodexVersion(out: string): { v: string; n: number[]; pre: boolean } | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)([\w.\-]*)/.exec(out);
  if (!m) return undefined;
  return { v: m[0], n: [+m[1], +m[2], +m[3]], pre: !!m[4] };
}

/** a 比 b 新返回正数 */
export function cmpCodexVersion(a: { n: number[]; pre: boolean }, b: { n: number[]; pre: boolean }): number {
  for (let i = 0; i < 3; i++) if (a.n[i] !== b.n[i]) return a.n[i] - b.n[i];
  return (b.pre ? 1 : 0) - (a.pre ? 1 : 0);
}

/** 版本号缓存：路径 + 修改时间 + 大小 → 版本（换了文件就重新问） */
const verCache = new Map<string, ReturnType<typeof parseCodexVersion> | null>();

function versionOf(file: string, run: (file: string) => string | undefined): ReturnType<typeof parseCodexVersion> | undefined {
  let key: string;
  try {
    const st = fs.statSync(file);
    key = `${file}|${st.mtimeMs}|${st.size}`;
  } catch {
    return undefined;
  }
  if (!verCache.has(key)) verCache.set(key, parseCodexVersion(run(file) ?? '') ?? null);
  return verCache.get(key) ?? undefined;
}

function runVersion(file: string): string | undefined {
  const js = /\.(c|m)?js$/i.test(file);
  try {
    const r = spawnSync(js ? process.execPath : file, js ? [file, '--version'] : ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    return r.status === 0 ? `${r.stdout}` : undefined;
  } catch {
    return undefined;
  }
}

/** 候选里挑版本最新的；问不出版本的排在后面（都问不出就按候选顺序取第一个） */
export function pickNewestCodex(candidates: string[], run: (file: string) => string | undefined = runVersion): string | undefined {
  let best: { f: string; v?: ReturnType<typeof parseCodexVersion> } | undefined;
  for (const f of [...new Set(candidates)]) {
    if (!fs.existsSync(f)) continue;
    const v = versionOf(f, run);
    if (!best || (v && (!best.v || cmpCodexVersion(v, best.v) > 0))) best = { f, v };
  }
  return best?.f;
}

let storeCache: { at: number; dirs: string[] } | undefined;
const STORE_TTL_MS = 10 * 60_000;

/** Store 版 Codex 桌面版的安装目录（问 Get-AppxPackage，10 分钟问一次；不是 Windows / 没装 = 空） */
export function codexStoreDirs(platform = process.platform): string[] {
  if (platform !== 'win32') return [];
  if (storeCache && Date.now() - storeCache.at < STORE_TTL_MS) return storeCache.dirs;
  let dirs: string[] = [];
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    if (r.status === 0) dirs = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {}
  storeCache = { at: Date.now(), dirs };
  return dirs;
}

/** Codex 桌面版自带的所有 codex.exe（Windows） */
export function codexAppBins(localAppData = process.env.LOCALAPPDATA, platform = process.platform, storeDirs = codexStoreDirs(platform)): string[] {
  if (platform !== 'win32') return [];
  const out: string[] = storeDirs.map((d) => path.join(d, 'app', 'resources', 'codex.exe'));
  if (localAppData) {
    const dir = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
    try {
      for (const d of fs.readdirSync(dir)) out.push(path.join(dir, d, 'codex.exe'));
    } catch {}
  }
  return out.filter((f) => fs.existsSync(f));
}
