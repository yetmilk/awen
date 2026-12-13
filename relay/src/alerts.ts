// 秘书主动告诉你的大事（alert_user）：后台协调轮里，负责 AI 留言说发现了你该知道的大事（Awen 的 bug、事项卡死、数据可能丢了……），
// 以前秘书只能 note_for_user 留备注，等你下次来聊才提；现在可以直接发到秘书聊天并推送。
// 防刷屏（relay 强制，秘书的提示里也说明）：
// - 只在后台协调轮里有；一轮最多 1 条；
// - 同一件事（key：秘书给这件事起的短标识，例如 "login-500"）3 天内只发一次；同一个事项 12 小时内只发一次；
// - 每个账号 24 小时最多 3 条，超了就让秘书改用 note_for_user。
// 普通进展、已经在“需要你”里的（等你回答 / 确认）不发：那些已经有提醒了。
import fs from 'node:fs';
import path from 'node:path';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const ALERT = {
  perRound: 1,
  perDay: num('ALERTS_PER_DAY', 3),
  sameKeyMs: 3 * 86400_000,
  sameTaskMs: 12 * 3600_000,
  keyMax: 60,
  titleMax: 30,
  detailMax: 1200,
};

export interface AlertRec {
  at: number;
  key: string;
  taskId?: string;
  title: string;
}

/** 规范化 key：小写、空白变 -，最多 60 字 */
export function alertKey(k: unknown): string {
  return String(k ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, ALERT.keyMax);
}

/** 能不能发：不能发就返回原因（给秘书看的，告诉它怎么办） */
export function alertBlocked(list: AlertRec[], a: { key: string; taskId?: string }, now: number, sentThisRound: number): string | undefined {
  if (sentThisRound >= ALERT.perRound) return `一轮最多主动告诉用户 ${ALERT.perRound} 件事：别的用 note_for_user 留备注`;
  const same = list.find((x) => x.key === a.key && now - x.at < ALERT.sameKeyMs);
  if (same) return `这件事（${a.key}）${Math.max(1, Math.round((now - same.at) / 3600_000))} 小时前已经告诉过用户了（「${same.title}」），不重复发：有新进展用 note_for_user 留备注`;
  if (a.taskId) {
    const t = list.find((x) => x.taskId === a.taskId && now - x.at < ALERT.sameTaskMs);
    if (t) return `这个事项 12 小时内已经主动告诉过用户一次了（「${t.title}」），不再发：用 note_for_user 留备注`;
  }
  const day = list.filter((x) => now - x.at < 86400_000).length;
  if (day >= ALERT.perDay) return `24 小时内已经主动告诉用户 ${day} 件事了（上限 ${ALERT.perDay}），防止刷屏：这件用 note_for_user 留备注，等用户来了再说`;
  return undefined;
}

/** 每个账号发过的（存盘，relay 重启后照样防重复） */
export class AlertStore {
  private dir: string;
  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'inbox');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  private file(acc: string) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
    return path.join(this.dir, `${acc}.alerts.json`);
  }
  list(acc: string): AlertRec[] {
    try {
      const l = JSON.parse(fs.readFileSync(this.file(acc), 'utf8'));
      return Array.isArray(l) ? l : [];
    } catch {
      return [];
    }
  }
  add(acc: string, rec: AlertRec) {
    const now = Date.now();
    const keep = this.list(acc).filter((x) => now - x.at < ALERT.sameKeyMs * 2);
    const f = this.file(acc);
    fs.writeFileSync(f + '.tmp', JSON.stringify([...keep, rec].slice(-200), null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
  }
}

/** 检查参数，拼出秘书聊天里的那一条和推送 */
export function alertInput(a: Record<string, unknown>): { key: string; title: string; detail?: string } {
  const title = String(a.title ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('title 不能为空：一句话说清楚出了什么事（不超过 30 字）');
  if ([...title].length > ALERT.titleMax) throw new Error(`title 有 ${[...title].length} 字，超过 ${ALERT.titleMax} 字：缩短成一句话，后面的放进 detail`);
  const detail = String(a.detail ?? '').trim() || undefined;
  if (detail && detail.length > ALERT.detailMax) throw new Error(`detail 最多 ${ALERT.detailMax} 字`);
  const key = alertKey(a.key);
  if (!key) throw new Error('key 不能为空：给这件事起个短标识（同一件事以后用同一个 key，系统据此不重复发），例如 "login-500"');
  return { key, title, ...(detail ? { detail } : {}) };
}
