// 电脑端自己的版本和一键更新：
// - 版本：agent 所在的 git 仓库的 HEAD、分支、有没有没提交的改动；定期 git fetch，算出比 origin/main 落后 / 超前几个提交。
// - 谁在管这个进程：macOS 的 launchd（XPC_SERVICE_NAME=com.errand.agent，KeepAlive，退出就会被拉起来）、
//   Windows 的 start.ps1 循环（它把子进程 pid 写进 .local/agent.pid，退出 5 秒后重启），否则是手动启动的（manual）。
// - 一键更新：git fetch → 有没提交的改动 / 不能快进就拒绝（说明原因）→ git merge --ff-only origin/main →
//   依赖变了要 npm ci → 重启时机（见 restartSoon）→ 记下 .local/update-from → 退出让 launchd / start.ps1 重启；
//   手动启动的只报告“需要手动重启”。已是最新时：带 restart（秘书 / 负责 AI 安排的）照样重启，否则报 done 不重启。新版本起不来（启动后连续崩溃）由 updateguard.ts 退回更新前的版本。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentManaged, AgentVersionInfo, UpdatePhase } from '../../shared/protocol';
import { writeUpdateMarker } from './updateguard';
import { PACKAGED, pkgPrepareUpdate, pkgVersion } from './pkgmode';
import { withLongPaths } from './longpath';

export const AGENT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// ERRAND_SELFUPDATE_REPO：只给测试用（在临时仓库里跑一键更新，见 selfupdate-latest.test.ts）
const REPO_DIR = process.env.ERRAND_SELFUPDATE_REPO || path.resolve(AGENT_DIR, '..');
const LOCAL_DIR = path.join(AGENT_DIR, '.local');
/** 新版 start.ps1 启动前检查这个文件：有就先 npm ci（Windows 上 agent 跑着时删不掉 node_modules 里正在用的文件） */
export const NPM_CI_MARKER = path.join(LOCAL_DIR, 'npm-ci-pending');
const REMOTE = 'origin';
const BRANCH = process.env.ERRAND_UPDATE_BRANCH || 'main';
const UPSTREAM = `${REMOTE}/${BRANCH}`;

function git(args: string[], timeout = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotePath=false', ...withLongPaths(args)], { cwd: REPO_DIR, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) =>
      err ? reject(new Error(String(stderr || err.message).trim())) : resolve(String(stdout).trim()),
    );
  });
}
const tryGit = (args: string[], timeout?: number) => git(args, timeout).catch(() => null);

/** 这个 agent 进程是谁在管（退出后会不会被自动拉起来） */
export function detectManaged(): AgentManaged {
  const forced = process.env.ERRAND_MANAGED;
  if (PACKAGED) return 'app';
  if (forced === 'launchd' || forced === 'windows' || forced === 'windows-old' || forced === 'manual') return forced;
  if (process.platform === 'darwin' && /^com\.errand\./.test(process.env.XPC_SERVICE_NAME ?? '')) return 'launchd';
  if (process.platform === 'win32') {
    try {
      // start.ps1 把它启动的 node（tsx）进程 id 写在这里；我们是它（或它的子进程）
      const pid = Number(fs.readFileSync(path.join(LOCAL_DIR, 'agent.pid'), 'utf8').replace(/^﻿/, '').trim());
      if (pid && (pid === process.ppid || pid === process.pid)) return process.env.ERRAND_LOOP === '2' ? 'windows' : 'windows-old';
    } catch {}
  }
  return 'manual';
}

// 未知文件、改名跨目录和 diff 失败都重启。
export function canSyncWithoutRestart(diff: string | null): boolean {
  const files = diff?.split('\0').filter(Boolean);
  return !!files?.length && files.every(file => /^(?:docs\/|relay\/|site\/|brand\/|README(?:\.en)?\.md$)/.test(file));
}

let last: AgentVersionInfo | undefined;
/** 进程启动后第一次算出的提交：这个进程跑的代码 */
let bootCommit: string | undefined;
/** 安装包版查最新版本用的 relay 地址（main.ts 启动时设置） */
let pkgRelay: string | undefined;
export function setPackageRelay(url: string) {
  pkgRelay = url;
}

/** 现在的版本（fetch：先 git fetch 再算落后几个提交） */
export async function agentVersion(fetch = false): Promise<AgentVersionInfo | undefined> {
  if (PACKAGED) return pkgRelay ? pkgVersion(pkgRelay, fetch) : undefined;
  const commit = await tryGit(['rev-parse', 'HEAD']);
  if (!commit) return undefined; // 不是 git 仓库（复制过来的文件），没法自动更新
  bootCommit ??= commit;
  let fetchedAt = last?.fetchedAt;
  if (fetch && (await tryGit(['fetch', '--quiet', REMOTE, BRANCH], 90_000)) != null) fetchedAt = Date.now();
  const branch = (await tryGit(['rev-parse', '--abbrev-ref', 'HEAD'])) ?? undefined;
  const dirtyList = ((await tryGit(['status', '--porcelain', '--untracked-files=no'])) ?? '').split('\n').filter(Boolean);
  const originMain = (await tryGit(['rev-parse', '--verify', '--quiet', UPSTREAM])) ?? undefined;
  let ahead: number | undefined;
  let behind: number | undefined;
  if (originMain) {
    const lr = (await tryGit(['rev-list', '--left-right', '--count', `HEAD...${UPSTREAM}`])) ?? '';
    const m = /^(\d+)\s+(\d+)$/.exec(lr);
    if (m) [ahead, behind] = [Number(m[1]), Number(m[2])];
  }
  last = {
    commit,
    running: bootCommit,
    ...(branch && branch !== 'HEAD' ? { branch } : {}),
    dirty: dirtyList.length > 0,
    ...(dirtyList.length ? { dirtyFiles: dirtyList.slice(0, 5).map((l) => l.slice(3)) } : {}),
    ...(originMain ? { originMain } : {}),
    ...(ahead != null ? { ahead, behind } : {}),
    ...(fetchedAt ? { fetchedAt } : {}),
  };
  return last;
}

export interface UpdateHooks {
  /** 报告进度（发给 relay） */
  report: (phase: UpdatePhase, text: string, version?: AgentVersionInfo) => void;
  /** 现在空闲吗（没有运行中的会话、没有总管在跑一轮） */
  idle: () => boolean;
  /** 总管（秘书 / 负责 AI）没在跑一轮：立即重启时只等它们（最多 supGraceMs()），好让发起重启的那一轮把话说完 */
  supIdle?: () => boolean;
  /** 立即重启前：把在跑的工人报成“电脑端程序重启，任务已中断”（relay 据此自动续上），返回打断了几个 */
  interruptWorkers?: (why: string) => number;
  /** 重启前：提醒开着的终端（返回终端个数） */
  warnTerminals: (text: string) => number;
  /** 退出进程（launchd / start.ps1 会重启） */
  exit: () => void;
}

let busy = false;
let releaseBatch: (() => void) | undefined;
let forceBatchRestart = false;

// 系统自动更新（hold）：只在手上没活时重启，不到点强制。用户又点了更新 / 重启时改回有上限的等待（releaseHold）
let holding = false;
let releasedAt = 0;
const envMs = (k: string, d: number) => (process.env[k] && Number(process.env[k]) >= 0 ? Number(process.env[k]) : d);
/** 等的时候隔多久看一次有没有更新的版本（等上几天，别换成几天前下的那个） */
const holdRefreshMs = () => envMs('ERRAND_HOLD_REFRESH_MS', 3600_000);
function releaseHold(h: UpdateHooks): boolean {
  if (!holding) return false;
  holding = false;
  releasedAt = Date.now();
  h.report('waiting_idle', `按你的要求更新，等正在跑的任务结束后重启，最多再等 ${Math.ceil(idleMaxMs() / 60_000)} 分钟，到时强制重启`);
  return true;
}

// 同一轮更新的截止点固定。后来的请求加入，不顺延；单独点立即重启可以提前结束。
async function collectUpdates(seconds: number, h: UpdateHooks) {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const delay = Math.min(seconds, 300);
  h.report('fetching', '合并连续更新，最多 ' + delay + ' 秒后拉取最新版本，当前执行继续');
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, delay * 1000);
    releaseBatch = () => { clearTimeout(timer); resolve(); };
  });
  releaseBatch = undefined;
}
/** 正在等空闲时又来了“立即重启”的请求：不再等工人 */
let nowRequested = false;

/** 立即重启时最多等总管（秘书 / 负责 AI）这一轮多久 */
export const supGraceMs = () => (process.env.ERRAND_RESTART_SUP_GRACE_MS && Number(process.env.ERRAND_RESTART_SUP_GRACE_MS) >= 0 ? Number(process.env.ERRAND_RESTART_SUP_GRACE_MS) : 90_000);

/** 更新 / 重启的时机：now 立即（打断在跑的工人，重启后 relay 让它们自动接着做）；否则等空闲（自动更新、你点的按钮） */
export interface RestartOpts {
  now?: boolean;
  /** 一键更新时已是最新（没有新代码 / 新版本）也照样重启：秘书 / 负责 AI 安排的更新，求助方要的是新进程生效（运行目录里的代码可能已经是新的、进程还是旧的） */
  restart?: boolean;
  batchSeconds?: number;
  /** 系统自动更新：只等手上没活，不到点强制重启 */
  hold?: boolean;
}

/**
 * 已是最新时怎么办：restart（照样重启，why 是重启原因）或 done（不重启，text 如实说没重启）。
 * 手动启动的进程退出后起不来，不能重启。
 */
export function latestAction(latest: string, managed: AgentManaged, opts: RestartOpts): { restart: true; why: string } | { restart: false; text: string } {
  if (!opts.restart) return { restart: false, text: latest };
  if (managed === 'manual') return { restart: false, text: `${latest}，这台电脑的 agent 是手动启动的，没有重启（要新进程生效就手动重启）` };
  return { restart: true, why: `${latest}，按要求照样重启` };
}

export function updateBusy() {
  return busy;
}

function npmCi(): Promise<void> {
  const cmd = process.env.ERRAND_NPM || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  return new Promise((resolve, reject) => {
    execFile(cmd, ['ci', '--no-audit', '--no-fund'], { cwd: AGENT_DIR, timeout: 10 * 60_000, windowsHide: true, shell: process.platform === 'win32', maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error(String(stderr || stdout || err.message).trim().split('\n').slice(-3).join(' '))) : resolve(),
    );
  });
}

const short = (c?: string) => (c ? c.slice(0, 7) : '?');

export function idleMaxMs() {
  const raw = process.env.ERRAND_RESTART_IDLE_MAX_MS?.trim();
  const ms = Number(raw);
  return raw && Number.isSafeInteger(ms) && ms >= 0 ? ms : 30 * 60_000;
}

async function waitIdle(h: UpdateHooks, why: string, deadline: number) {
  let told = false;
  while (!nowRequested && !h.idle()) {
    if (holding) return 'hold' as const;
    if (releasedAt) deadline = Math.max(deadline, releasedAt + idleMaxMs());
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    if (!told) h.report('waiting_idle', `${why}，等正在跑的任务结束后重启，最多再等 ${Math.ceil(remaining / 60_000)} 分钟，到时强制重启`);
    told = true;
    await new Promise((r) => setTimeout(r, Math.min(2000, remaining)));
  }
  return true;
}

/** 自动更新：一直等到没活（或用户改了主意）。refresh：隔一阵看看有没有更新的版本，返回新的说法 */
async function waitHold(h: UpdateHooks, why: string, refresh?: () => Promise<string | undefined>): Promise<string> {
  let told = false;
  let looked = Date.now();
  while (holding && !nowRequested && !h.idle()) {
    if (!told) h.report('waiting_idle', `${why}，等手上没活时再重启，不打断在跑的任务`);
    told = true;
    if (refresh && Date.now() - looked >= holdRefreshMs()) {
      looked = Date.now();
      const next = await refresh().catch(() => undefined);
      if (next && next !== why) [why, told] = [next, false];
      continue;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return why;
}

/** 立即重启：只等总管这一轮（最多 supGraceMs()），然后打断在跑的工人 */
async function waitSupThenInterrupt(h: UpdateHooks, why: string, grace = supGraceMs()): Promise<number> {
  const until = Date.now() + grace;
  let told = false;
  while (h.supIdle && !h.supIdle() && Date.now() < until) {
    if (!told) h.report('waiting_idle', `${why}，等 Awen 这一轮说完就重启（最多 ${Math.round(grace / 1000)} 秒）`);
    told = true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  h.report('restarting', `${why}，马上重启`);
  return h.interruptWorkers?.(why) ?? 0;
}

/**
 * 重启（更新后，或者你点了“重启电脑端”）：
 * - 立即（now，秘书 / 负责 AI 安排的默认这样）：告诉 relay 要重启了 → 在跑的工人报成被重启打断（relay 重启回来后自动续上）→ 退出；
 * - 等空闲：等空闲 → 告诉 relay 要重启了（它先不往这台电脑派任务）→ 再确认一次空闲 → 退出。
 * 两种都是：依赖变了就 npm ci → 提醒终端 → 退出。
 */
async function restartSoon(h: UpdateHooks, managed: AgentManaged, why: string, npm: 'none' | 'now' | 'marker', rollback?: string, to?: string, catchUp = false, refresh?: () => Promise<string | undefined>) {
  let cut = 0;
  const since = Date.now();
  const deadline = since + idleMaxMs();
  for (;;) {
    if (holding && !nowRequested) why = await waitHold(h, why, refresh);
    if (nowRequested) {
      cut = await waitSupThenInterrupt(h, why);
      break;
    }
    const ready = h.idle() || (await waitIdle(h, why, deadline));
    if (ready === 'hold') continue;
    if (!ready) {
      why += '，等待空闲已到上限';
      cut = await waitSupThenInterrupt(h, why, 0);
      break;
    }
    if (nowRequested) continue;
    h.report('restarting', `${why}，马上重启`);
    // relay 收到“要重启了”之前可能刚派了任务过来：等一下再确认还是空闲
    await new Promise((r) => setTimeout(r, 1200));
    if (h.idle()) break;
  }
  // 一键更新：从拉代码到真正重启可能隔了很久（等空闲），这期间 origin/main 又有了新提交——重启前再拉一次，免得用旧代码重启、重启后还落后
  if (catchUp) {
    const c = await catchUpBeforeRestart(h, managed, rollback);
    if (c) {
      why = `代码已更新到 ${short(c.to)}`;
      rollback = c.base;
      to = c.to;
      if (c.lockChanged && npm === 'none') npm = managed === 'windows' ? 'marker' : 'now';
    }
  }
  if (npm === 'now') {
    h.report('installing', '依赖有变化，正在 npm ci（大约 1 分钟）');
    try {
      await npmCi();
    } catch (err) {
      // 依赖装坏了不能重启：退回原来的代码，再装一次原来的依赖
      if (rollback) await tryGit(['reset', '--keep', rollback]);
      await npmCi().catch(() => {});
      throw new Error(`npm ci 失败，已退回原来的版本：${(err as Error).message}`);
    }
  } else if (npm === 'marker') {
    fs.mkdirSync(LOCAL_DIR, { recursive: true });
    fs.writeFileSync(NPM_CI_MARKER, new Date().toISOString());
  }
  // 更新：记下从哪个版本更新过来的（新版本起不来时退回；start.ps1 的 npm ci 失败时也按它退回）
  if (rollback && to) writeUpdateMarker(rollback, to);
  const n = h.warnTerminals('Awen 电脑端要重启（更新），这个终端会被关闭');
  h.report('restarting', `${why}，正在重启${cut ? `（打断了 ${cut} 个在跑的事项，重启后自动接着做）` : ''}${n ? `（关闭了 ${n} 个终端）` : ''}`);
  setTimeout(() => h.exit(), n ? 1500 : 500);
  void managed;
}

/**
 * 重启前再拉一次最新代码（一键更新等空闲期间 origin/main 可能又有了新提交）：能快进就快进到最新，返回更新后的提交；
 * 已是最新、拉不下来、不能快进（有改动 / 分叉 / 不在 main 上）就返回 undefined，照原来拉好的代码重启（报告里如实说）。
 * base：这次更新之前的提交（新版本起不来时退回到它、依赖有没有变也跟它比）。
 */
async function catchUpBeforeRestart(h: UpdateHooks, managed: AgentManaged, base?: string): Promise<{ to: string; base: string; lockChanged: boolean } | undefined> {
  if (PACKAGED || managed === 'windows-old' || managed === 'manual') return undefined;
  const v = await agentVersion(true);
  if (!v || !v.originMain || (v.behind ?? 0) === 0) return undefined;
  if (v.dirty || v.branch !== BRANCH || (v.ahead ?? 0) > 0) {
    h.report('restarting', `重启前想再拉一次最新代码没成（${v.dirty ? '有没提交的改动' : (v.ahead ?? 0) > 0 ? '和 ' + UPSTREAM + ' 分叉了' : '不在 ' + BRANCH + ' 上'}），照 ${short(v.commit)} 重启，重启后可能还落后 ${v.behind} 个提交`);
    return undefined;
  }
  h.report('merging', `重启前再拉一次：更新到 ${short(v.originMain)}（等待期间又落后了 ${v.behind} 个提交）`);
  try {
    await git(['merge', '--ff-only', UPSTREAM]);
  } catch (err) {
    h.report('restarting', `重启前再拉一次没成（${(err as Error).message.split('\n')[0]}），照 ${short(v.commit)} 重启，重启后可能还落后`);
    return undefined;
  }
  const after = await agentVersion(false);
  if (!after?.commit || after.commit === v.commit) return undefined;
  const from = base ?? v.commit;
  const lockChanged = (await tryGit(['diff', '--quiet', from, after.commit, '--', 'agent/package-lock.json'])) == null;
  return { to: after.commit, base: from, lockChanged };
}

/** 一键更新 */
export async function selfUpdate(h: UpdateHooks, opts: RestartOpts = {}): Promise<void> {
  if (busy) {
    if (releaseBatch) {
      forceBatchRestart ||= !!opts.restart;
      if (!opts.batchSeconds && opts.now) releaseBatch();
      return;
    }
    if (opts.hold) return void (holding && h.report('waiting_idle', '新版本已经在等，手上没活时再重启')); // 系统又来催一次：接着等
    // 已经在等空闲后重启：这次要立即的，就不再等工人
    if (opts.now && !nowRequested) return void ((nowRequested = true), h.report('waiting_idle', '已经在更新，改成立即重启'));
    if (releaseHold(h)) return;
    throw new Error('已经在更新了');
  }
  busy = true;
  nowRequested = !!opts.now;
  holding = !!opts.hold && !opts.now;
  releasedAt = 0;
  try {
    const managed = detectManaged();
    if (PACKAGED) {
      // 安装包版：下载新版本包、交给守护切换（见 pkgmode.ts），不碰 git
      if (!pkgRelay) throw new Error('安装包版没有 relay 地址');
      // 已是最新时的 done 先留着：要照样重启的就不报 done（relay 收到 done 会当成“不用重启就结束了”）
      let latest = '';
      const r = await pkgPrepareUpdate(pkgRelay, (phase, text) => (phase === 'done' ? void (latest = text) : h.report(phase, text)));
      const relay = pkgRelay;
      const text = (x: { to: string; from: string }) => `新版本 ${x.to} 已下载（现在 ${x.from}）`;
      if (r) return void (await restartSoon(h, managed, text(r), 'none', undefined, undefined, false, async () => {
        const x = await pkgPrepareUpdate(relay, () => {});
        return x && text(x);
      }));
      const a = latestAction(latest || '已经是最新', managed, opts);
      if (a.restart) return void (await restartSoon(h, managed, a.why, 'none'));
      h.report('done', a.text, last);
      return;
    }
    forceBatchRestart = false;
    if (opts.batchSeconds && managed !== 'manual') await collectUpdates(opts.batchSeconds, h);
    if (forceBatchRestart) opts = { ...opts, restart: true };
    h.report('fetching', `正在拉取 ${UPSTREAM}`);
    const before = await agentVersion(true);
    if (!before) throw new Error('电脑端不在 git 仓库里（是复制过来的文件），没法自动更新：手动更新');
    if (!before.originMain) throw new Error(`没有 ${UPSTREAM}（git fetch 失败，或者仓库没有 ${REMOTE} 远程）`);
    if (before.dirty) throw new Error(`有没提交的改动（${(before.dirtyFiles ?? []).join('、')}${(before.dirtyFiles?.length ?? 0) >= 5 ? ' 等' : ''}），没法自动更新：先提交或还原`);
    if (before.branch !== BRANCH) throw new Error(`电脑端的仓库现在在 ${before.branch ?? '游离的 HEAD'} 上，不在 ${BRANCH} 上：先切回 ${BRANCH}`);
    if ((before.behind ?? 0) === 0) {
      const latest = (before.ahead ?? 0) > 0 ? `本地比 ${UPSTREAM} 还新（多 ${before.ahead} 个没推送的提交），不用更新` : `已经是最新（${short(before.commit)}）`;
      // 磁盘可能已被外部快进。运行代码确实有变时，仍需重启。
      const stale = before.running && before.running !== before.commit &&
        !canSyncWithoutRestart(await tryGit(['diff', '--name-only', '--no-renames', '-z', before.running, before.commit]));
      const a = latestAction(latest, managed, stale ? { ...opts, restart: true } : opts);
      if (a.restart) return void (await restartSoon(h, managed, a.why, 'none', undefined, undefined, true));
      h.report('done', a.text, before);
      return;
    }
    if ((before.ahead ?? 0) > 0) throw new Error(`本地有 ${before.ahead} 个没推送的提交，和 ${UPSTREAM} 分叉了，不能快进：先推送或合并`);
    const lockChanged = (await tryGit(['diff', '--quiet', 'HEAD', UPSTREAM, '--', 'agent/package-lock.json'])) == null;
    if (lockChanged && managed === 'windows-old')
      throw new Error('依赖有变化：这台 Windows 电脑上的 start.ps1 是旧版，agent 跑着时没法更新依赖。手动更新一次：结束 start.ps1 和 node，git pull，npm ci，再启动（之后就能一键更新了）');
    h.report('merging', `更新到 ${short(before.originMain)}（落后 ${before.behind} 个提交）`);
    try {
      await git(['merge', '--ff-only', UPSTREAM]);
    } catch (err) {
      throw new Error(`git merge --ff-only 失败：${(err as Error).message.split('\n')[0]}`);
    }
    const after = await agentVersion(false);
    const what = `代码已更新到 ${short(after?.commit)}`;
    if (!opts.restart && !lockChanged && after?.commit && before.running && after.commit === before.originMain &&
        canSyncWithoutRestart(await tryGit(['diff', '--name-only', '--no-renames', '-z', before.running, after.commit]))) {
      h.report('done', what + '，运行代码未变，保留当前进程（' + short(before.running) + '）', after);
      return;
    }
    if (managed === 'manual') {
      h.report('manual_restart', `${what}，这台电脑的 agent 是手动启动的：需要手动重启${lockChanged ? '（依赖有变化：重启前先在 agent 目录 npm ci）' : ''}`, after);
      return;
    }
    await restartSoon(h, managed, what, !lockChanged ? 'none' : managed === 'windows' ? 'marker' : 'now', before.commit, after?.commit, true);
  } finally {
    busy = false;
    nowRequested = false;
    holding = false;
  }
}

/** 只重启（秘书 / 负责 AI 的 restart_agent 默认 now 立即重启）：没人管的进程不能重启（退出了就起不来） */
export async function restartAgent(h: UpdateHooks, opts: RestartOpts = {}): Promise<void> {
  const managed = detectManaged();
  if (managed === 'manual') throw new Error('这台电脑的 agent 是手动启动的，退出后不会自动起来，不能远程重启');
  if (releaseBatch) {
    forceBatchRestart = true;
    if (opts.now) releaseBatch();
    return;
  }
  // 已经在更新 / 等空闲后重启：这次请求算已经在办（不算失败），照样等那一次重启；这次要立即的，就不再等工人
  if (busy) {
    if (opts.now && !nowRequested) return void ((nowRequested = true), h.report('waiting_idle', '已经在等空闲后重启，改成立即重启'));
    if (releaseHold(h)) return;
    return void h.report('waiting_idle', '已经在等空闲后重启');
  }
  busy = true;
  nowRequested = !!opts.now;
  try {
    await restartSoon(h, managed, '按你的要求重启电脑端', 'none');
  } finally {
    busy = false;
    nowRequested = false;
    holding = false;
  }
}
