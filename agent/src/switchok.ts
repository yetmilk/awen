// 切分支的规矩（只管 worktree 会话）：
// - 自己的工作树：一律拦，放行也不行（切走了下一轮就接不上）。
// - 别的目录（项目主目录、别的仓库）：默认拦；你放行了，被拦的那一次（同一个目录、切到同一个分支）能过，切成了就用掉。
// 起因 2026-12-22 #492：在主目录 git switch main 被当成切自己的工作树拦下，你点了“放行这一次”，拦的地方根本不知道，还是拦。
//
// 被拦的和放行的记在数据目录的 switchok/<会话>.json：拦在会话进程里，放行由主进程收（relay 发 switch_ok），电脑端重启也不丢。
// 和 branchguard.ts 一样是防手滑，不是安全边界。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { branchSwitches, gitCommitResolver, ownSwitchReason } from './branchguard';
import { awenHome } from './datahome';
import { withLongPaths } from './longpath';

interface Blocked { dir: string; target: string; at: number }
/** from：已经用过一次、当时 HEAD 的位置（分支 + 动过几次）。一点没动说明没切成（比如有没提交的改动），允许再试；动过就是用掉了 */
interface Granted extends Blocked { from?: string }
interface State { blocked: Blocked[]; granted: Granted[] }

const BLOCKED_KEEP_MS = 24 * 3600_000;
const GRANT_KEEP_MS = 2 * 3600_000;

const fileOf = (sessionId: string) => path.join(awenHome(), 'switchok', sessionId.replace(/[^\w-]/g, '_') + '.json');

function load(sessionId: string, now: number): State {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(sessionId), 'utf8')) as State;
    return { blocked: j.blocked.filter((b) => now - b.at < BLOCKED_KEEP_MS), granted: j.granted.filter((g) => now - g.at < GRANT_KEEP_MS) };
  } catch {
    return { blocked: [], granted: [] };
  }
}

function save(sessionId: string, s: State) {
  const f = fileOf(sessionId);
  if (!s.blocked.length && !s.granted.length) return fs.rmSync(f, { force: true });
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(s));
  fs.renameSync(f + '.tmp', f);
}

const same = (a: Blocked, b: { dir: string; target: string }) => a.dir === b.dir && a.target === b.target;

/** 用户放行了：对上被拦的那一次，返回给时间线的说明。被拦的不止一种时，话里要点到是哪个分支 / 目录，点不清就都不放 */
export function approveSwitch(sessionId: string, text: string, now = Date.now()): string[] {
  const s = load(sessionId, now);
  // 话里说了切到哪个分支的，得对得上
  const named = [...text.matchAll(/(?:切(?:换)?(?:到|回|成)|\bswitch|\bcheckout)\s*(\w[\w./+@-]*)/g)].map((m) => m[1]);
  let hit = named.length ? s.blocked.filter((b) => named.includes(b.target)) : s.blocked;
  if (hit.length > 1) {
    const words: string[] = text.match(/[\w./+@-]+/g) ?? [];
    const by = (f: (b: Blocked) => boolean) => { const r = hit.filter(f); if (r.length) hit = r; };
    by((b) => words.includes(b.target));
    by((b) => text.includes(b.dir));
  }
  if (hit.length !== 1) return [];
  const [b] = hit;
  save(sessionId, { blocked: s.blocked.filter((x) => x !== b), granted: [...s.granted.filter((g) => !same(g, b)), { dir: b.dir, target: b.target, at: now }] });
  return [`已放行一次：在 ${b.dir} 切到 ${b.target}`];
}

const git = (dir: string, args: string[]) =>
  new Promise<string | undefined>((resolve) => {
    execFile('git', withLongPaths(args), { cwd: dir, windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? undefined : String(out).trim()));
  });
const real = (p: string) => {
  let r: string;
  try { r = fs.realpathSync.native(p); } catch { r = path.resolve(p); }
  return process.platform === 'win32' ? r.replace(/\\/g, '/') : r; // 说明里的路径能直接粘进 Git Bash
};
const topOf = async (dir: string) => { const t = await git(dir, ['rev-parse', '--show-toplevel']); return t ? real(t) : undefined; };
const headOf = async (dir: string) => `${(await git(dir, ['symbolic-ref', '-q', '--short', 'HEAD'])) ?? (await git(dir, ['rev-parse', 'HEAD']))}@${await git(dir, ['rev-list', '--walk-reflogs', '--count', 'HEAD'])}`;

export interface SwitchCheck {
  command: string;
  /** 会话自己的工作树 */
  own: string;
  /** 命令开始时 shell 所在的目录（没有就当在自己的工作树里） */
  shellCwd?: string;
  /** 会话自己的分支 */
  branch?: string;
  sessionId: string;
}

/** 命令执行前看一眼：要拦的返回说明，能过返回 undefined */
export async function guardBranchSwitch(c: SwitchCheck, now = Date.now()): Promise<string | undefined> {
  const list = await branchSwitches(c.command, c.shellCwd || c.own, gitCommitResolver(c.own));
  if (!list.length) return undefined;
  const own = real(c.own);
  const need: { what: string; dir: string; target: string; head: string }[] = [];
  for (const x of list) {
    const top = x.dir ? await topOf(x.dir) : undefined;
    if (top === own) return ownSwitchReason(x.what, c.branch);
    if (!top) return `看不出 ${x.what} 要切哪个目录的分支，先拦下。自己的工作树不能切分支；要切别的目录，写成 git -C <绝对路径> switch <分支>，由用户放行后再执行。`;
    // 得是本地已有的分支：提交号、标签、远程分支会变成游离 HEAD
    if (!x.target || (await git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${x.target}`])) === undefined) return `不能在 ${top} 用 ${x.what}：别的目录只有“切到已有分支”（git -C ${top} switch <分支>）能由用户放行，新建、改名、强制、游离都不行。`;
    need.push({ what: x.what, dir: top, target: x.target, head: await headOf(top) });
  }
  const s = load(c.sessionId, now);
  const grantOf = (n: (typeof need)[number]) => s.granted.find((g) => same(g, n) && (g.from === undefined || g.from === n.head));
  const miss = need.filter((n) => !grantOf(n));
  if (!miss.length) {
    for (const n of need) grantOf(n)!.from = n.head;
    save(c.sessionId, s);
    return undefined;
  }
  // 切成过的放行用掉了，清走；这次被拦的记下来，等用户放行
  save(c.sessionId, {
    granted: s.granted.filter((g) => !miss.some((n) => same(g, n))),
    blocked: [...s.blocked.filter((b) => !miss.some((n) => same(b, n))), ...miss.filter((n, i) => miss.findIndex((m) => same({ ...m, at: 0 }, n)) === i).map((n) => ({ dir: n.dir, target: n.target, at: now }))].slice(-5),
  });
  const { dir, target } = miss[0];
  return `${dir} 不是这个会话的工作树，切它的分支要用户放行。这一次（在 ${dir} 切到 ${target}）已记下：用 ask_awen 请用户定，标题写“放行在 ${dir} 切到 ${target} 分支？”，按钮“放行这一次”“不切”；用户放行后把同一条命令再执行一次就能过。`;
}
