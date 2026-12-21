// agent.log 每行前面加本地时间（到毫秒）：2026-12-20 10:48:12.345 [secretary] …
// 电脑端的输出由启动它的那一方写进 agent.log（mac 的 launchd、Windows 的 start.ps1、桌面 App），都不带时间，统一在这里加。
// 只改 console.log / info / warn / error 的第一个参数前缀，不改内容。ERRAND_LOG_STAMP=0 关掉。
import { format } from 'node:util';

export function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

let installed = false;

export function installLogStamp() {
  if (installed || process.env.ERRAND_LOG_STAMP === '0') return;
  installed = true;
  for (const k of ['log', 'info', 'warn', 'error'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...args: unknown[]) => orig(`${stamp()} ${format(...args)}`);
  }
}
