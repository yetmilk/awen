// 电脑端落后时系统自动更新，什么时候重启（2026-12-18）：以前写死“等空闲”（等电脑上没有在跑的工人再重启），
// 一直有事项在跑的电脑就一直挂着不更新，用户的规矩（“更新或重启电脑端不用等空闲，直接做”）管不到。
// 现在时机是每个账号的一项设置，Awen 用 set_auto_update 改（立即 / 等空闲 / 不自动更新）；
// 更新开关按账号管理，旧规则文案只用于兼容。
// 系统只留防失控的上限：立即重启的自动更新，同一台电脑两次之间至少隔 AUTO_NOW_GAP_MS（部署扎堆时别反复打断工人）。
// 12-24 起：没设过的按“等空闲”（以前按“立即”，成员的活会被直接打断）；每天最多一次等节奏见 updatepace.ts。
import fs from 'node:fs';
import path from 'node:path';

export type AutoWhen = 'now' | 'idle' | 'off';
export const AUTO_WHENS: AutoWhen[] = ['now', 'idle', 'off'];
export const AUTO_WHEN_DEFAULT: AutoWhen = 'idle';
/** 规矩里的默认条目（通用一节，每个账号只放一次） */
export const AUTO_WHEN_RULE = '更新或重启电脑端不用等空闲，直接做。';
/** 立即重启的自动更新：同一台电脑两次之间至少隔这么久 */
export const AUTO_NOW_GAP_MS = 30 * 60_000;

export function parseAutoWhen(v: unknown): AutoWhen | undefined {
  const s = String(v ?? '').trim();
  return (AUTO_WHENS as string[]).includes(s) ? (s as AutoWhen) : undefined;
}

/** 给 Awen 看的一句（电脑那一节，落后的电脑后面） */
export function autoWhenNote(w: AutoWhen): string {
  if (w === 'off') return '系统不自动更新（set_auto_update 现在是 off）';
  if (w === 'idle') return '系统会等这台电脑没活时自动更新，每天最多一次（set_auto_update 现在是 idle）';
  return '系统会自动更新、立即重启（set_auto_update 现在是 now）';
}

/** 这次自动更新要不要先缓一缓：立即重启的，离上次自动发起太近就等到隔够了再发 */
export function autoNowWait(w: AutoWhen, lastAt: number | undefined, now: number): boolean {
  return w === 'now' && !!lastAt && now - lastAt < AUTO_NOW_GAP_MS;
}

/** 每个账号的设置，存在数据目录的 auto-update-when.json */
export class AutoWhenStore {
  private file: string;
  private batches: Record<string, number> = {};
  batch(acc: string) { return this.batches[acc] ?? 90; }
  setBatch(acc: string, seconds: number) {
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 300) throw new Error('合并窗口范围 0–300 秒');
    this.batches[acc] = seconds;
    fs.writeFileSync(this.file + '.batch.tmp', JSON.stringify(this.batches));
    fs.renameSync(this.file + '.batch.tmp', this.file + '.batch');
  }
  private map: Record<string, AutoWhen> = {};
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'auto-update-when.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file + '.batch', 'utf8'));
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 300) this.batches[k] = v;
    } catch {}
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      for (const [k, v] of Object.entries(raw)) {
        const w = parseAutoWhen(v);
        if (w) this.map[k] = w;
      }
    } catch {}
  }
  has(acc:string) { return Object.hasOwn(this.map,acc); }
  get(acc: string): AutoWhen {
    return this.map[acc] ?? AUTO_WHEN_DEFAULT;
  }
  set(acc: string, w: AutoWhen) {
    this.map[acc] = w;
    fs.writeFileSync(this.file, JSON.stringify(this.map, null, 2));
  }
}
