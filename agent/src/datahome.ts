// Awen 数据目录（worktree、日志、secrets、回收记录等都放这里）。
// 优先级：环境变量 ERRAND_HOME > config.json 的 "dataDir" > 默认 ~/.errand。
// config.json 里配的 dataDir 在 loadConfig 时写进 process.env.ERRAND_HOME，
// 这样子进程（Claude Code、Codex、image-mcp）和所有模块读到的是同一个目录。
// 迁移旧数据见 docs/move-data-dir.md / agent/scripts/move-data-dir.ps1。

import os from 'node:os';
import path from 'node:path';

const expandHome = (p: string) => p.replace(/^~(?=[/\\]|$)/, os.homedir());

/** 当前数据目录（每次现读，测试可以改 ERRAND_HOME） */
export const awenHome = () => path.resolve(process.env.ERRAND_HOME || path.join(os.homedir(), '.errand'));

/** 应用 config.json 的 dataDir（环境变量已设时以环境变量为准），返回最终的数据目录 */
export function applyDataDir(dataDir: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const d = typeof dataDir === 'string' ? dataDir.trim() : '';
  if (!env.ERRAND_HOME && d) env.ERRAND_HOME = path.resolve(expandHome(d));
  return path.resolve(env.ERRAND_HOME || path.join(os.homedir(), '.errand'));
}
