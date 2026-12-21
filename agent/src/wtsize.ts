// 工作目录 / 预备池条目的真实占用（“实占”）：删掉它能腾出多少空间。
//
// - macOS（APFS）：预备池用 cp -c（clonefile，写时复制）从主目录克隆 Library、node_modules 这类缓存目录，
//   克隆出来的文件和主目录共用磁盘块，du 会把它们全额算一遍（63GB 的 Library 克隆两份 du 说 126GB，实际只多占几百 MB）。
//   这里对缓存目录（shareDirs）里的文件：主目录同一路径的文件大小、修改时间都一样 → 算“和主目录共享”（克隆后没改过，删了不腾空间）；
//   不一样（克隆后改写过，或者本来就是自己生成的）→ 算实占。cp -c 会保留修改时间，克隆后改写过的文件修改时间会变。
//   其余文件（git 检出的、新生成的）都算实占。按分配的块算（st.blocks × 512），稀疏文件、小文件都更准。
// - Linux：Awen 不用 reflink，没有共享块，按块算就是实占；硬链接只算一次（同一个 inode）。
// - Windows：没有写时复制（ReFS 的块克隆 Awen 不用），文件大小向上取整到 4KB（接近资源管理器的“占用空间”）。
// 统计可能很慢（Unity 工程几十万个文件），所以：有时间预算（超时返回已经数到的、partial=true），结果缓存在 <数据目录>/wtsize.json，
// 6 小时内不重算；磁盘低于红线时不统计（只删）。

import fs from 'node:fs';
import path from 'node:path';
import { awenHome } from './datahome';

export interface SizeResult {
  /** 实占（删了能腾出来的） */
  bytes: number;
  /** 和主目录共享的克隆块（删了不腾空间） */
  shared: number;
  /** 超时没数完 */
  partial?: boolean;
  at: number;
}

export interface SizeOpts {
  /** 主目录：缓存目录里的文件和它比 */
  main?: string;
  /** 可能是从主目录克隆来的缓存目录（相对工作目录的第一层名字，比如 Library、node_modules） */
  shareDirs?: string[];
  /** 截止时间（毫秒时间戳） */
  deadline?: number;
  platform?: NodeJS.Platform;
}

const BLOCK = 4096;

/** 一个文件占多少：有块数按块算，没有（Windows）按大小向上取整到 4KB */
export function allocBytes(st: { size: number; blocks?: number }, platform: NodeJS.Platform = process.platform): number {
  if (platform !== 'win32' && typeof st.blocks === 'number' && Number.isFinite(st.blocks) && st.blocks >= 0) return st.blocks * 512;
  return Math.ceil(st.size / BLOCK) * BLOCK;
}

/** 统计 dir 的实占 / 共享。不会抛错（读不到的跳过） */
export async function measureDir(dir: string, opts: SizeOpts = {}): Promise<SizeResult> {
  const platform = opts.platform ?? process.platform;
  const share = platform === 'darwin' && opts.main ? new Set((opts.shareDirs ?? []).map((x) => x.replace(/[\\/]+$/, '')).filter(Boolean)) : new Set<string>();
  const seen = new Set<string>();
  let bytes = 0;
  let shared = 0;
  let partial = false;
  // [绝对路径, 相对路径, 是否在缓存目录里]
  const stack: [string, string, boolean][] = [[dir, '', false]];
  while (stack.length) {
    if (opts.deadline && Date.now() > opts.deadline) {
      partial = true;
      break;
    }
    const [abs, rel, inShare] = stack.pop()!;
    let ents: fs.Dirent[];
    try {
      ents = await fs.promises.readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    const files: [string, string][] = [];
    for (const e of ents) {
      const a = path.join(abs, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push([a, r, inShare || (!rel && share.has(e.name))]);
      else if (e.isFile()) files.push([a, r]);
    }
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(
        files.slice(i, i + 64).map(async ([a, r]) => {
          let st: fs.Stats;
          try {
            st = await fs.promises.lstat(a);
          } catch {
            return;
          }
          if (st.nlink > 1 && platform !== 'win32') {
            const key = `${st.dev}:${st.ino}`;
            if (seen.has(key)) return;
            seen.add(key);
          }
          const n = allocBytes(st, platform);
          if (inShare && opts.main) {
            try {
              const m = await fs.promises.lstat(path.join(opts.main, r));
              if (m.isFile() && m.size === st.size && Math.floor(m.mtimeMs) === Math.floor(st.mtimeMs) && m.dev === st.dev) {
                shared += n;
                return;
              }
            } catch {}
          }
          bytes += n;
        }),
      );
    }
  }
  return { bytes, shared, ...(partial ? { partial: true } : {}), at: Date.now() };
}

// ---------------- 缓存 ----------------

const cacheFile = () => path.join(awenHome(), 'wtsize.json');
let cache: Record<string, SizeResult> | undefined;

function load(): Record<string, SizeResult> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    cache = raw && typeof raw === 'object' ? raw : {};
  } catch {
    cache = {};
  }
  return cache!;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    fs.writeFileSync(cacheFile() + '.tmp', JSON.stringify(cache ?? {}));
    fs.renameSync(cacheFile() + '.tmp', cacheFile());
  } catch {}
}

/** 缓存里的结果（没算过返回 undefined） */
export function cachedSize(dir: string): SizeResult | undefined {
  return load()[dir];
}

/** 目录删掉了：从缓存里去掉 */
export function forgetSize(dir: string) {
  const c = load();
  if (c[dir]) {
    delete c[dir];
    save();
  }
}

/** 多久重算一次 */
export const SIZE_TTL_MS = 6 * 3600_000;

/**
 * 按顺序统计这些目录（缓存还新鲜的跳过），总时间不超过 budgetMs；返回这次算了几个。
 * 缓存里路径不存在了的条目顺手清掉。
 */
export async function refreshSizes(list: { dir: string; opts?: SizeOpts }[], budgetMs = 3 * 60_000, force = false): Promise<number> {
  const c = load();
  for (const k of Object.keys(c)) if (!fs.existsSync(k)) delete c[k];
  const end = Date.now() + budgetMs;
  let n = 0;
  // 没算过的先算，其次最旧的
  const todo = list
    .filter((x) => force || !c[x.dir] || c[x.dir].partial || Date.now() - c[x.dir].at > SIZE_TTL_MS)
    .sort((a, b) => (c[a.dir]?.at ?? 0) - (c[b.dir]?.at ?? 0));
  for (const x of todo) {
    if (Date.now() > end) break;
    const r = await measureDir(x.dir, { ...x.opts, deadline: end });
    if (!fs.existsSync(x.dir)) continue;
    // 超时没数完：已经有完整的旧结果就留着旧的
    if (r.partial && c[x.dir] && !c[x.dir].partial) break;
    c[x.dir] = r;
    n++;
    if (r.partial) break;
  }
  save();
  return n;
}
