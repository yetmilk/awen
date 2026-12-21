// Awen 数据目录（worktree、日志、secrets、回收记录等都放这里）。
// 优先级：环境变量 ERRAND_HOME > config.json 的 "dataDir" > 默认 ~/.errand。
// config.json 里配的 dataDir 在 loadConfig 时写进 process.env.ERRAND_HOME，
// 这样子进程（Claude Code、Codex、image-mcp）和所有模块读到的是同一个目录。
// 迁移旧数据见 docs/move-data-dir.md / agent/scripts/move-data-dir.ps1。
//
// 安装包版（桌面 App 启动，ERRAND_PACKAGED=1）：App 一直把 ERRAND_HOME 设成自己的 agent-home（config.json、
// 下载的版本、守护的状态都在那，见 desktop-app/src/agenthost.js）；用户在 App 里选了别的数据目录时，App 另外传
// ERRAND_DATA_DIR：这里把 agent-home 记到 ERRAND_PKG_HOME（pkgmode.ts 的版本 / 更新用它），ERRAND_HOME 换成数据目录，
// worktree、secrets 等就都去用户选的盘。老版本 agent 不认 ERRAND_DATA_DIR，照旧全放 agent-home，不会坏。
// 换过数据目录时，App 用 ERRAND_PREV_DATA_DIRS 传以前的目录（path.delimiter 分隔）：老工人的 worktree 留在原处接着用（inDataDirs）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveRedirect } from './pkgredirect';

/**
 * 安装包版：App 指定的数据目录（ERRAND_DATA_DIR）换进 ERRAND_HOME，原来的 agent-home 记到 ERRAND_PKG_HOME；幂等。
 * App 直接启动的那个进程（还没有 ERRAND_PKG_HOME）先看 agent-home 里的重定向标记（旧版 App 下迁移过数据目录，见 pkgredirect.ts）。
 * 没另选目录时也记 ERRAND_PKG_HOME：迁移会改 ERRAND_HOME，版本 / pending.json 得留在 App 的 agent-home（pkgmode.ts）。
 */
export function applyPackagedDataDir(env: NodeJS.ProcessEnv = process.env): void {
  if (env.ERRAND_PACKAGED !== '1') return;
  if (!env.ERRAND_PKG_HOME && env.ERRAND_HOME) {
    env.ERRAND_PKG_HOME = env.ERRAND_HOME;
    resolveRedirect(env, env.ERRAND_PKG_HOME);
  }
  const d = (env.ERRAND_DATA_DIR || '').trim();
  if (d) env.ERRAND_HOME = path.resolve(d);
}
applyPackagedDataDir();

const expandHome = (p: string) => p.replace(/^~(?=[/\\]|$)/, os.homedir());

/** 当前数据目录（每次现读，测试可以改 ERRAND_HOME） */
export const awenHome = () => path.resolve(process.env.ERRAND_HOME || path.join(os.homedir(), '.errand'));

/** 应用 config.json 的 dataDir（环境变量已设时以环境变量为准），返回最终的数据目录 */
export function applyDataDir(dataDir: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const d = typeof dataDir === 'string' ? dataDir.trim() : '';
  if (!env.ERRAND_HOME && d) {
    env.ERRAND_HOME = path.resolve(expandHome(d));
    env.ERRAND_HOME_SRC = 'config'; // 来自 config.json（不是外面写死的环境变量）：设置里能迁移（datamove.ts migrateBlocker）
  }
  return path.resolve(env.ERRAND_HOME || path.join(os.homedir(), '.errand'));
}

/** 以前用过的数据目录（App 换了数据目录后传进来，不含当前的） */
export function prevDataDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const cur = path.resolve(env.ERRAND_HOME || path.join(os.homedir(), '.errand'));
  const out: string[] = [];
  for (const raw of String(env.ERRAND_PREV_DATA_DIRS || '').split(path.delimiter)) {
    const p = raw.trim() && path.resolve(raw.trim());
    if (p && p !== cur && !out.includes(p)) out.push(p);
  }
  return out;
}

/** 数据目录里的路径：当前目录里没有、以前的数据目录里有，就用以前那份（换了数据目录后，老工人的 worktree 不搬，留在原处接着用） */
export function inDataDirs(...rel: string[]): string {
  const cur = path.join(awenHome(), ...rel);
  if (fs.existsSync(cur)) return cur;
  for (const p of prevDataDirs()) {
    const old = path.join(p, ...rel);
    if (fs.existsSync(old)) return old;
  }
  return cur;
}
