// 跨账号协作：以往事项 / 项目主目录的只读来源（项目电脑这边）。
// relay 只给会话 id（relay/src/peerrefs.ts），目录由这里按固定规则推算，并核对是同一个 git 仓库的 worktree；
// 目录已经清理的从留下的快照（带没提交的改动）或分支里读，不检出、不动任何文件。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PeerRef } from '../../shared/collaboration';
import type { ProjectConfig } from './config';
import { gitRun } from './git';
import { worktreePath } from './workspace';

/** prefixes：能换算成这个来源的绝对路径（对话里常直接写以往事项的完整路径） */
export type PeerSource = { key: string; prefixes: string[]; dir: string } | { key: string; prefixes: string[]; repo: string; ref: string };

const tryGit = (cwd: string, args: string[]) => gitRun(cwd, args, undefined, { timeoutMs: 15_000 }).then((s) => s.trim(), () => undefined);
const commonDir = async (dir: string) => {
  const d = await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  try { return d && fs.realpathSync(d); } catch { return undefined; }
};
const realDir = (dir: string) => {
  try { return fs.lstatSync(dir).isDirectory() ? fs.realpathSync(dir) : undefined; } catch { return undefined; }
};

export async function peerSources(project: ProjectConfig, cwd: string, refs: PeerRef[]): Promise<PeerSource[]> {
  let main: string;
  try { main = fs.realpathSync(project.path); } catch { return []; }
  if (project.chat) return [];
  const own = fs.realpathSync(cwd);
  const out: PeerSource[] = [];
  if (main !== own) out.push({ key: 'main', prefixes: [project.path, main], dir: main });
  const repo = await commonDir(main);
  const top = repo && (await tryGit(main, ['rev-parse', '--show-toplevel']));
  if (!repo || !top) return out;
  for (const r of refs.slice(0, 20)) {
    if (!/^[\w-]{1,32}$/.test(r.key) || !/^[0-9a-f-]{36}$/i.test(r.sessionId) || out.some((s) => s.key === r.key)) continue;
    const at = worktreePath(project, r.sessionId);
    const dir = realDir(at);
    if (dir) {
      // 必须就是这个 worktree 的根（不是仓库里的子目录、不是别的仓库）
      const root = await tryGit(dir, ['rev-parse', '--show-toplevel']);
      if (dir !== own && root && realDir(path.resolve(root)) === dir && (await commonDir(dir)) === repo) out.push({ key: r.key, prefixes: [at, dir], dir });
      continue;
    }
    for (const ref of [/^[0-9a-f]{7,64}$/i.test(r.restore ?? '') ? r.restore! : '', r.branch && !/[\x00-\x20:~^?*[\\]|\.\./.test(r.branch) ? `refs/heads/${r.branch}` : '']) {
      const sha = ref && (await tryGit(main, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]));
      if (!sha) continue;
      out.push({ key: r.key, prefixes: [at], repo: top, ref: sha });
      break;
    }
  }
  return out;
}

/** 绝对路径落在哪个来源里（最长的那个），换成来源里的相对路径 */
export function matchPrefix<T extends { prefixes: string[] }>(abs: string, list: T[]): { src: T; rel: string } | undefined {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  const want = norm(abs);
  let best: { src: T; rel: string; n: number } | undefined;
  for (const src of list) for (const p of src.prefixes) {
    const n = norm(p);
    if (want !== n && !want.startsWith(n + '/')) continue;
    if (!best || n.length > best.n) best = { src, n: n.length, rel: abs.replace(/\\/g, '/').replace(/\/+$/, '').slice(n.length + 1) || '.' };
  }
  return best;
}

/** 从提交里读：不跑过滤器、不联网补对象 */
function gitRaw(repo: string, args: string[], signal: AbortSignal | undefined, max: number, okCodes: number[] = [0]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile('git', ['--no-pager', ...args], { cwd: repo, encoding: 'buffer', maxBuffer: max, timeout: 30_000, signal, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1' } }, (err, stdout) => {
      if (err && !okCodes.includes(Number(err.code))) reject(Error('从以往事项的提交里没读到，路径可能不对'));
      else resolve(stdout);
    });
  });
}

export type GitEntry = { name: string; dir: boolean; file: boolean; oid: string; size: number };
/** 提交里的一个目录（rel 为 . 是根） */
export async function gitList(s: { repo: string; ref: string }, rel: string, signal?: AbortSignal): Promise<GitEntry[]> {
  const out = await gitRaw(s.repo, ['ls-tree', '-z', '-l', `${s.ref}:${rel === '.' ? '' : rel}`], signal, 32 * 1024 * 1024);
  return out.toString('utf8').split('\0').filter(Boolean).map((l) => {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\s+(\S+)\t([\s\S]*)$/.exec(l)!;
    return { name: m[5], dir: m[2] === 'tree', file: m[1] === '100644' || m[1] === '100755', oid: m[3], size: Number(m[4]) || 0 };
  });
}
export async function gitRead(s: { repo: string; ref: string }, rel: string, max: number, signal?: AbortSignal): Promise<Buffer> {
  const e = (await gitList(s, path.posix.dirname(rel), signal)).find((x) => x.name === path.posix.basename(rel));
  if (!e?.file) throw Error('路径不存在或不是可访问的普通文件');
  if (e.size > max) throw Error('文件太大');
  return gitRaw(s.repo, ['cat-file', 'blob', e.oid], signal, max + 1024);
}
/** 在提交里按字面搜内容和文件名，返回 [相对路径, 行号（0 = 文件名）, 这一行] */
export async function gitSearch(s: { repo: string; ref: string }, rel: string, query: string, signal?: AbortSignal): Promise<[string, number, string][]> {
  const under = rel === '.' ? [] : ['--', rel];
  const names = (await gitRaw(s.repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', s.ref, ...under], signal, 64 * 1024 * 1024)).toString('utf8').split('\0').filter(Boolean);
  const text = (await gitRaw(s.repo, ['grep', '-n', '-I', '-F', '-z', '--no-color', '--no-textconv', '--no-column', '--full-name', '-e', query, s.ref, ...under], signal, 32 * 1024 * 1024, [0, 1])).toString('utf8');
  const out: [string, number, string][] = [];
  const known = new Set(names); // 文件名里有换行时输出会错位：只认真有的路径
  for (const l of text.split('\n')) {
    const [p, n, ...rest] = l.split('\0');
    const at = p.slice(s.ref.length + 1);
    if (rest.length && known.has(at)) out.push([at, Number(n), rest.join('\0')]);
  }
  for (const n of names) if (path.posix.basename(n).includes(query)) out.push([n, 0, '']);
  return out;
}
