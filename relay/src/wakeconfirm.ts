// 按钮确认定时与名额提示（最小修毛病，严守安全边界）：
// 1. post_message 选项可带结构化 wake：relay 校验并生成人话时间 when，前端透明展示时间与备注，
//    用户亲点后由 relay 直接落为 source:'user'（不占自主回查名额、不额外耗一轮模型）；
// 2. 兼容普通按钮（例如旧版电脑端或未带 wake 的选项）：仅认“本轮用户亲点按钮上肉眼可见的 label”
//    （绝不认隐藏的 opt.text、不认往轮按钮），且 label 必须明确含时间/周期/提醒语义，每个按钮最多核准一次。
import type { SupOption } from '../../shared/protocol';
import { cronDaily, parseCron } from './cron';
import { repeatText, WAKE, type TodoWakes, type Wake, type WakeKind, type WakeQuotaInfo } from './todowake';

export type WakeOptionSpec = NonNullable<SupOption['wake']>;

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const str = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 按钮上肉眼可见文字必须明确带时间 / 周期 / 定时提醒语义，防止用“好的”“继续”类普通按钮套壳 */
export const WAKE_LABEL_RE = /\d{1,2}[:：]\d{2}|\d+\s*(?:点半?|分钟|分后|小时|天后)|每天|每日|每晚|每早|每周|每月|工作日|定时|提醒|叫醒|回查|复查/;

export interface ParseWakeOptDeps {
  now: number;
  parseAt: (raw: unknown) => number | undefined;
  fmtAt: (at: number) => string;
  hasTodo: (id: string) => boolean;
  findTask: (ref: unknown) => { id: string } | undefined;
}

export function parseWakeOption(raw: unknown, d: ParseWakeOptDeps): WakeOptionSpec {
  if (!raw || typeof raw !== 'object') throw new Error('按钮里的 wake 需要是对象');
  const a = raw as Record<string, unknown>;
  const note = str(a.note, WAKE.noteMax);
  if (!note) throw new Error('按钮里的 wake.note 不能为空');
  let daily = a.daily != null && String(a.daily).trim() !== '' ? String(a.daily).trim() : undefined;
  if (daily != null && !HHMM.test(daily)) throw new Error(`按钮里的 wake.daily 写成 HH:MM（例如 09:00）：${daily}`);
  const spec = a.cron != null && String(a.cron).trim() !== '' ? parseCron(String(a.cron)) : undefined;
  let cron = spec?.expr;
  let at: number | undefined;
  if (a.at != null && a.at !== '') {
    at = d.parseAt(a.at);
    if (!at) throw new Error(`认不出按钮里的 wake.at：${String(a.at)}（写成 2026-12-22 09:00）`);
  }
  if ([daily, cron, at].filter(x => x != null).length !== 1) throw new Error('按钮里的 wake 只能且必须写 daily、cron、at 中的一个');
  if (at != null && at <= d.now) throw new Error('按钮里的 wake.at 已经过了');
  if (spec && cronDaily(spec)) { daily = cronDaily(spec); cron = undefined; }
  const hhmm = daily ? daily.padStart(5, '0') : undefined;
  const todoId = a.todoId != null && String(a.todoId).trim() !== '' ? str(a.todoId, 40) : undefined;
  if (todoId && !d.hasTodo(todoId)) throw new Error(`按钮里的 wake.todoId 不存在：${todoId}`);
  const about = a.taskId == null || String(a.taskId).trim() === '' ? undefined : d.findTask(a.taskId);
  if (a.taskId != null && String(a.taskId).trim() !== '' && !about) throw new Error('按钮里的 wake.taskId 关联事项不存在');
  let kind: WakeKind | undefined;
  if (a.kind != null && a.kind !== '') {
    if (a.kind !== 'todo' && a.kind !== 'other' && a.kind !== 'watch') throw new Error(`按钮里的 wake.kind 只能是 todo、watch 或 other：${String(a.kind)}`);
    kind = a.kind;
  }
  const when = hhmm ? `每天 ${hhmm}` : cron ? repeatText({ cron }) : d.fmtAt(at!);
  return {
    ...(hhmm ? { daily: hhmm } : cron ? { cron } : { at }),
    when,
    ...(kind ? { kind } : {}),
    ...(todoId ? { todoId } : {}),
    ...(about ? { taskId: about.id } : {}),
    note,
    ...(typeof a.to_user === 'boolean' ? { user: a.to_user } : {}),
  };
}

/** 用户点击带 wake 的确认按钮：由 relay 直接落成 source:'user'（不受自主上限阻挡） */
export function applyWakeOption(todoWakes: TodoWakes, acc: string, spec: WakeOptionSpec, now: number): { wake: Wake; note: string } {
  if (spec.at != null && spec.at <= now) throw new Error('这个定时时间已经过了');
  const wake = todoWakes.set(
    acc,
    {
      daily: spec.daily,
      cron: spec.cron,
      at: spec.at,
      kind: spec.kind,
      taskId: spec.taskId,
      todoId: spec.todoId,
      note: spec.note,
      ...(spec.user != null ? { user: spec.user } : {}),
    },
    now,
    { source: 'user' },
  );
  return { wake, note: `已设为用户定时：${spec.when}` };
}

/**
 * 核对普通按钮点击授权：
 * - 只看本轮用户亲点按钮上的肉眼可见 label（绝不看隐藏 opt.text，也不看历史轮次）
 * - label 自身必须带明确时间/周期/提醒语义
 * - 每个被点击按钮最多授权一条用户定时（防止单次点击刷多条）
 */
export function matchClickedWakeLabel(clicked: readonly { key: string; label: string }[], quote: string, used: Set<string>): boolean {
  if (quote.length < 4) return false;
  for (const c of clicked) {
    if (used.has(c.key)) continue;
    if (WAKE_LABEL_RE.test(c.label) && c.label.includes(quote)) {
      used.add(c.key);
      return true;
    }
  }
  return false;
}

/** set_wake 接近或触达自主上限时的精简引导文案 */
export function wakeQuotaHint(info: WakeQuotaInfo, full: boolean): string {
  const legacyNote = info.legacy ? `，其中 ${info.legacy} 条是旧定时（用户可在「设置 › 自动唤醒」一键转为「我的定时」释放名额）` : '';
  const mergeNote = info.mergeCandidates.length
    ? '可优先用 set_wake(id) 并入 mergeCandidates 里的已有周期定时，或用 cancel_wake 清理过期回查'
    : '可用 list_wakes 查看并用 cancel_wake 清理不再需要的回查';
  return full
    ? `自主回查名额已满（${info.used}/${info.max}${legacyNote}）。${mergeNote}；若是用户明确要求的定时，请带 user_request 原话或用带 wake 的确认按钮`
    : `自主回查名额接近上限（${info.used}/${info.max}${legacyNote}），后续巡检${mergeNote}`;
}
