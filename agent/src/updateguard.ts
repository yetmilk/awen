// 一键更新后的保护：新版本起不来（启动后很快连续崩溃）就退回更新前的版本，免得这台电脑再也连不上。
// - 一键更新退出前写 .local/update-from（更新前后的提交）；
// - 每次启动先到这里（index.ts 在加载 main.ts 之前调用）：记下这次启动；短时间内启动太多次（= 前面几次都崩了）就
//   git reset --keep 回更新前的提交，依赖变了就 npm ci（Windows 上 agent 跑着删不掉 node_modules 里的文件：留给 start.ps1 做），
//   记下 .local/update-reverted，退出让 launchd / start.ps1 用旧版本重启；旧版本连上 relay 后报“更新失败已回退”。
// - 新版本连上 relay、稳定跑了一会儿：更新算成功，删掉 update-from。
// 这个文件和 index.ts 要尽量小、少改、只用 node 自带的模块：main.ts 那边坏了（语法错、启动就崩）也要能跑到这里。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLongPaths } from './longpath';

const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_DIR = path.resolve(AGENT_DIR, '..');
const LOCAL_DIR = path.join(AGENT_DIR, '.local');
const UPDATE_FROM = path.join(LOCAL_DIR, 'update-from');
const UPDATE_REVERTED = path.join(LOCAL_DIR, 'update-reverted');
const NPM_CI_MARKER = path.join(LOCAL_DIR, 'npm-ci-pending');
/** 更新后这么多次崩溃（WINDOW_MS 之内）就退回 */
const CRASHES = Number(process.env.ERRAND_UPDATE_CRASHES) || 3;
const WINDOW_MS = Number(process.env.ERRAND_UPDATE_WINDOW_MS) || 120_000;
/** 连上 relay 后稳定跑这么久，更新算成功 */
export const HEALTHY_MS = Number(process.env.ERRAND_UPDATE_HEALTHY_MS) || 60_000;
const SHA = /^[0-9a-f]{40}$/;

interface Marker {
  from: string;
  to: string;
  at: number;
  starts?: number[];
}

function git(args: string[]): string {
  return execFileSync('git', withLongPaths(args), { cwd: REPO_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, windowsHide: true }).trim();
}

const rm = (f: string) => fs.rmSync(f, { force: true });

/** 一键更新退出前调用：记下从哪个提交更新到哪个提交 */
export function writeUpdateMarker(from: string, to: string) {
  if (!SHA.test(from) || !SHA.test(to)) return;
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  fs.writeFileSync(UPDATE_FROM, JSON.stringify({ from, to, at: Date.now(), starts: [] } satisfies Marker));
}

/** 启动时最先调用：更新后连续崩溃就退回更新前的版本并退出进程 */
export function updateGuard(): void {
  let m: Marker;
  try {
    m = JSON.parse(fs.readFileSync(UPDATE_FROM, 'utf8'));
  } catch {
    return;
  }
  if (!SHA.test(m?.from ?? '') || !SHA.test(m?.to ?? '')) return rm(UPDATE_FROM);
  let head = '';
  try {
    head = git(['rev-parse', 'HEAD']);
  } catch {}
  // 有人手动换过版本（git pull / reset）：不归这里管
  if (head !== m.to) return rm(UPDATE_FROM);
  const now = Date.now();
  const starts = [...(m.starts ?? []).filter((t) => typeof t === 'number' && now - t <= WINDOW_MS), now];
  if (starts.length <= CRASHES) {
    fs.writeFileSync(UPDATE_FROM, JSON.stringify({ ...m, starts }));
    return;
  }
  revert(m, `更新到 ${m.to.slice(0, 7)} 后电脑端 ${Math.round(WINDOW_MS / 1000)} 秒内崩溃了 ${starts.length - 1} 次`);
}

function revert(m: Marker, why: string): never {
  console.error(`[update] ${why}，退回 ${m.from.slice(0, 7)}`);
  let error = '';
  try {
    git(['reset', '-q', '--keep', m.from]);
  } catch (err) {
    error = `git reset --keep 失败：${String((err as Error).message).split('\n')[0]}`;
  }
  if (!error) {
    let lockChanged = false;
    try {
      git(['diff', '--quiet', m.from, m.to, '--', 'agent/package-lock.json']);
    } catch {
      lockChanged = true;
    }
    if (lockChanged && process.platform === 'win32') fs.writeFileSync(NPM_CI_MARKER, new Date().toISOString());
    else if (lockChanged) {
      try {
        const npm = process.env.ERRAND_NPM || 'npm';
        execFileSync(npm, ['ci', '--no-audit', '--no-fund'], { cwd: AGENT_DIR, stdio: 'ignore', timeout: 10 * 60_000 });
      } catch (err) {
        error = `退回后 npm ci 失败：${String((err as Error).message).split('\n')[0]}`;
      }
    }
  }
  fs.writeFileSync(UPDATE_REVERTED, JSON.stringify({ from: m.from, to: m.to, at: Date.now(), why, ...(error ? { error } : {}) }));
  rm(UPDATE_FROM);
  console.error(error ? `[update] 退回没做完：${error}` : `[update] 已退回 ${m.from.slice(0, 7)}，退出等重启`);
  process.exit(1);
}

/** 新版本连上 relay 并且稳定跑了一会儿：更新算成功 */
export function updateHealthy() {
  rm(UPDATE_FROM);
}

/** 上次更新失败退回了：给 relay 的一句话（只报一次） */
export function takeRevertNotice(): string | undefined {
  let r: { from?: string; to?: string; why?: string; reason?: string; error?: string };
  try {
    // start.ps1 写的可能带 BOM
    r = JSON.parse(fs.readFileSync(UPDATE_REVERTED, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
  rm(UPDATE_REVERTED);
  const s = (c?: string) => String(c ?? '?').slice(0, 7);
  if (!r.why && r.reason === 'npm_ci') r.why = '新版本的依赖装不上（npm ci 失败，见 agent/.local/npm-ci.log）';
  return r.error
    ? `更新到 ${s(r.to)} 失败（${r.why ?? '启动后崩溃'}），退回 ${s(r.from)} 时出错：${r.error}`
    : `更新失败已回退：${r.why ?? '更新后启动失败'}，已退回 ${s(r.from)}`;
}
