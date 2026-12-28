import type { CloseWatch } from '../../shared/wake';
import type { TodoWakes } from './todowake';

const field = (v: unknown, limit: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, limit) : '');

export function parseWatch(raw: unknown): CloseWatch | undefined {
  if (!raw || typeof raw !== 'object') return;
  const w = raw as Record<string, unknown>;
  const reason = field(w.reason, 60),
    baseline = field(w.baseline, 100),
    check = field(w.check, 120);
  if (!reason || !baseline || !check || (w.at != null) === (w.delay_min != null)) return;
  if (typeof w.delay_min === 'number' && Number.isSafeInteger(w.delay_min) && w.delay_min > 0 && w.delay_min <= 525600)
    return { reason, baseline, check, minutes: w.delay_min };
  if (typeof w.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(w.at)) {
    const at = Date.parse(w.at);
    if (Number.isFinite(at)) return { reason, baseline, check, at };
  }
}

export function scheduleWatch(wakes: TodoWakes, acc: string, taskId: string, watch: CloseWatch, at: number, now: number, source?: 'user' | 'awen') {
  const end = (s: string) => (/[。！？]$/.test(s) ? s : s + '。');
  const note = `${end(watch.reason)}基线：${end(watch.baseline)}核查：${watch.check}`;
  return wakes.set(acc, { kind: 'watch', taskId, note, at }, now, source ? { source } : {});
}
