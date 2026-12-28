// 桌面 App 外壳的更新情况报给 relay（只记日志，查“外壳为什么没自己更新”用）。
// 2026-12-22 之前的外壳自己不会上报，但接活程序会自动更新，所以由它代报：连上后报一次外壳目录里的更新记录。
// 只读 Awen 自己的更新目录（<userData>/updates）：update.log 最后几行、坏版本列表、下到一半的包；用户目录换成 ~，不带用户名。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ShellReport { phase: string; current?: string; detail: string }

export function shellReport(current: string | undefined, env: NodeJS.ProcessEnv = process.env, execPath = process.execPath, home = os.homedir()): ShellReport | undefined {
  const agentHome = env.ERRAND_PKG_HOME || env.ERRAND_HOME;
  if (env.ERRAND_PACKAGED !== '1' || !agentHome) return undefined;
  const dir = path.join(path.dirname(agentHome), 'updates');
  const read = (f: string) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch { return ''; } };
  const parts: string[] = [];
  if (process.platform === 'win32') {
    const un = path.join(path.dirname(execPath), `Uninstall ${path.basename(execPath, path.extname(execPath))}.exe`);
    parts.push(fs.existsSync(un) ? '安装版' : '免安装版');
  }
  try {
    const files = fs.readdirSync(dir).filter((f) => /\.(exe|zip|part)$/.test(f)).map((f) => `${f}(${Math.round(fs.statSync(path.join(dir, f)).size / 1048576)}MB)`);
    if (files.length) parts.push('包 ' + files.join(' '));
  } catch { parts.push('没有更新目录'); }
  const bad = read('bad.json');
  if (bad) parts.push('坏版本 ' + bad.slice(0, 80));
  const log = read('update.log').split(/\r?\n/).filter(Boolean).slice(-3).map((l) => l.slice(0, 90));
  if (log.length) parts.push('日志 ' + log.join(' / '));
  const detail = parts.join('；').split(home).join('~').replace(/([\\/]Users[\\/])[^\\/\s]+/gi, '$1~').slice(0, 300);
  return { phase: 'report', ...(current ? { current } : {}), detail };
}
