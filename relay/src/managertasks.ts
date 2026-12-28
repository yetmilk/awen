// Awen 被叫醒判断事项时（manager.ts）另开事项：她的决定里带 create_tasks，relay 照现有建单逻辑（openDirect）建好、关联到原事项、告诉你。
// 起因 #301：执行 AI 用 ask_awen 交来“用户要另开一个事项”，那一轮的 Awen 不带工具、决定里没有建单，只能空口答应或拖到兜底原样转给你。
// 这里只放不依赖 server 状态的规则：认参数、防重复、防失控上限；接线在 server.ts（managerSpawn）。
import type { TaskInfo } from '../../shared/protocol';

export const SPAWN = {
  /** 一次决定最多另开几个 */
  perDecision: 3,
  /** 防失控：从一个事项另开、还没关的最多几个 */
  openPerTask: 5,
};

export interface SpawnSpec { title: string; text: string; goal?: string; project?: string; by?: 'user' | 'self'; why?: string }

const str = (v: unknown, max: number) => typeof v === 'string' ? v.trim().slice(0, max) : '';

/** 决定里的 create_tasks（数组）或 create_task（一个）：标题必填，说明没写就用标题 */
export function cleanSpawns(many: unknown, one?: unknown): SpawnSpec[] {
  const raw = Array.isArray(many) ? many : one && typeof one === 'object' ? [one] : [];
  const out: SpawnSpec[] = [];
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const title = str(o.title, 80).replace(/\s*\n\s*/g, ' ');
    if (!title) continue;
    const text = str(o.text, 4000) || title;
    const goal = str(o.goal, 1000), project = str(o.project, 80), why = str(o.why, 120), by = o.by === 'user' || o.by === 'self' ? o.by : undefined;
    out.push({ title, text, ...(goal ? { goal } : {}), ...(project ? { project } : {}), ...(by ? { by } : {}), ...(why ? { why } : {}) });
    if (out.length >= SPAWN.perDecision) break;
  }
  return out;
}

/** 比标题：只去掉空白和标点（数字、版本号留着：“iOS 17”和“iOS 18”不是一件） */
const norm = (s: string) => s.replace(/[\s「」“”"'，,。、:：!！?？()（）#]+/g, '').toLowerCase();

/** 从原事项另开、还没关的（关联在原事项上、由 Awen 建的） */
export function openSpawned(list: TaskInfo[], source: TaskInfo): TaskInfo[] {
  const rel = new Set(source.related ?? []);
  return list.filter(x => x.id !== source.id && rel.has(x.id) && x.createdBy === 'supervisor' && x.status !== 'closed' && x.createdAt >= source.createdAt);
}

/**
 * 能不能开：同一个标题已经有开着的事项（从这个事项另开的，或别处 Awen 刚开的）就不重开，指回那个；
 * 从这个事项另开、还没关的到上限了就不开。
 */
export function spawnCheck(list: TaskInfo[], source: TaskInfo, spec: SpawnSpec, now = Date.now()): { ok: true } | { dup: TaskInfo } | { error: string } {
  const key = norm(spec.title);
  const dup = list.find(x => x.id !== source.id && x.status !== 'closed' && key && norm(x.title) === key &&
    ((source.related ?? []).includes(x.id) || now - x.createdAt < 86400_000));
  if (dup) return { dup };
  if (openSpawned(list, source).length >= SPAWN.openPerTask) return { error: `从这个事项另开、还没关的已经有 ${SPAWN.openPerTask} 个了` };
  return { ok: true };
}

/** 新事项的说明：她写的说明 + 从哪个事项另开的（不扩大用户授权） */
export function spawnText(spec: SpawnSpec, source: Pick<TaskInfo, 'title' | 'no'>) {
  return `${spec.text}\n\n（Awen 从事项${source.no ? ' #' + source.no : ''}「${source.title}」另开的，不扩大用户授权）`;
}
