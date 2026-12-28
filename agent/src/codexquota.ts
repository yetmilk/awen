// OpenAI（Codex，ChatGPT 订阅）额度：问 Codex 自己（app-server 的 account/rateLimits/read，和 Codex 里 /status 看到的一样）。
// 返回 5 小时 / 每周这些窗口的已用 % 和重置时间；查不到（没登录、API Key、老版本）返回 undefined，不影响执行。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CodexCredits, PlanUsage } from '../../shared/protocol';
import type { CodexCmd } from './codex';

/** 窗口长度（分钟）→ 名字和 key（和 Claude 的 five_hour / seven_day 对齐，网页按同一套显示） */
function windowName(mins: number | undefined): { key: string; label: string } {
  if (mins === 300) return { key: 'five_hour', label: '5 小时额度' };
  if (mins === 10080) return { key: 'seven_day', label: '本周额度' };
  if (!mins) return { key: 'window', label: '额度' };
  if (mins % 1440 === 0) return { key: `d${mins / 1440}`, label: `${mins / 1440} 天额度` };
  return { key: `h${Math.round(mins / 60)}`, label: `${Math.round(mins / 60)} 小时额度` };
}

// ordinaryUsageAllowed 只表示套餐内用量。rateLimitResetCredits 是重置次数，不是消费积分。
function creditsOf(s: any): CodexCredits | undefined {
  const c = s.credits;
  const remaining = s.individualLimit?.remainingPercent;
  const blocked = s.spendControlReached === true || (typeof remaining === 'number' && remaining <= 0)
    || (s.rateLimitReachedType && s.rateLimitReachedType !== 'rate_limit_reached');
  if (!c && !blocked) return;
  const raw = c?.balance;
  const value = typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : raw;
  const balance = Number.isFinite(value) && value >= 0 ? value : undefined;
  const unlimited = c?.unlimited === true;
  const state = blocked ? 'blocked' : s.spendControlReached === null ? 'unknown' : unlimited ? 'available'
    : c?.hasCredits === false || balance === 0 ? 'empty'
    : c?.hasCredits === true && balance !== undefined ? 'available' : 'unknown';
  return { state, ...(balance !== undefined ? { balance } : {}), ...(unlimited ? { unlimited: true } : {}) };
}

/** account/rateLimits/read 的结果 → PlanUsage；认不出来返回 undefined */
export function parseCodexRateLimits(r: any, at = Date.now()): PlanUsage | undefined {
  if (!r || typeof r !== 'object') return;
  const byId: Record<string, any> = r.rateLimitsByLimitId && typeof r.rateLimitsByLimitId === 'object' ? r.rateLimitsByLimitId : {};
  const snaps: any[] = Object.keys(byId).length ? Object.entries(byId).map(([id, s]) => ({ ...s, limitId: s?.limitId || id })) : r.rateLimits ? [r.rateLimits] : [];
  const windows: PlanUsage['windows'] = [];
  let plan: string | undefined;
  for (const s of snaps) {
    if (!s || typeof s !== 'object') continue;
    plan ??= typeof s.planType === 'string' ? s.planType : undefined;
    // 默认那组（codex）不加后缀；按型号单独限额的带上型号名
    const extra = s.limitId && s.limitId !== 'codex' ? String(s.normalModelSlug || s.limitName || s.limitId) : '';
    const credits = creditsOf(s);
    for (const w of [s.primary, s.secondary]) {
      if (!w || typeof w.usedPercent !== 'number') continue;
      const n = windowName(typeof w.windowDurationMins === 'number' ? w.windowDurationMins : undefined);
      const resetsAt = typeof w.resetsAt === 'number' ? (w.resetsAt > 1e12 ? w.resetsAt : w.resetsAt * 1000) : undefined;
      windows.push({
        ...(credits ? { credits } : {}),
        key: extra ? `${n.key}_${extra}` : n.key,
        label: extra ? `${n.label.replace('额度', '')} ${extra} 额度` : n.label,
        percent: Math.max(0, Math.min(100, Math.round(w.usedPercent))),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }
  if (!windows.length) return;
  return { at, ...(plan ? { plan } : {}), windows };
}

/** 起一个 codex app-server 只读额度，读完就关；不发任何消息，不消耗额度 */
export function fetchCodexUsage(cmd: CodexCmd, env: NodeJS.ProcessEnv, timeoutMs = 20_000): Promise<PlanUsage | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const child = spawn(cmd.cmd, [...cmd.pre, 'app-server'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (u?: PlanUsage, why = '返回里没有认得的额度窗口') => {
      if (done) return;
      done = true;
      if (!u) console.log(`[codex] 额度没查到：${why}（${cmd.cmd}）`);
      clearTimeout(timer);
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      resolve(u);
    };
    const timer = setTimeout(() => finish(undefined, `${Math.round(timeoutMs / 1000)} 秒没回应`), timeoutMs);
    child.on('error', (e) => finish(undefined, `起不来 ${e.message}`));
    child.on('exit', (code) => finish(undefined, `中途退出 ${code}`));
    const write = (m: object) => !done && child.stdin.write(JSON.stringify(m) + '\n');
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.id === 1) {
        if (m.error) return finish(undefined, `初始化出错 ${String(m.error.message ?? '').slice(0, 200)}`);
        write({ method: 'initialized' });
        write({ id: 2, method: 'account/rateLimits/read' });
      } else if (m.id === 2) {
        if (m.error) return finish(undefined, `接口报错 ${String(m.error.message ?? '').slice(0, 200)}`);
        if (m.result?.accountId) {
          try {
            const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
            const auth = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'));
            if (auth.tokens?.account_id !== m.result.accountId) return finish(undefined, '额度账号不匹配');
          } catch { return finish(undefined, '无法核对额度账号'); }
        }
        finish(parseCodexRateLimits(m.result));
      }
    });
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'awen', version: '1' } } });
  });
}
