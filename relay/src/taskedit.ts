// 事项的目标 / 终点跟着用户的话变（执行 AI 的 report_status、Awen 的 update_task、复盘轮的 edit_task）。
// 标题是用户找事项的门牌：只有 update_task（用户明确要改名）和网页上手改能改，改了旧标题留作曾用名（tasks.ts）。
// 谁说了算：只有用户本人发话引起的那一轮能改（调用方核对）；这里只管怎么改、改了记一行。
import type { Endpoint, TaskInfo } from '../../shared/protocol';
import { narrower, parseEndpoint } from './ruledoc';

const NARROW: Endpoint[] = ['local', 'self', 'main', 'deploy'];

/** 两个终点里更宽的 */
export function wider(a: Endpoint, b: Endpoint): Endpoint {
  return NARROW.indexOf(a) >= NARROW.indexOf(b) ? a : b;
}

/** 用户原话里说到了终点（上线 / 合进 / MR / 本地 / 先别……） */
const NAMES_ENDPOINT = /上线|部署|发布|deploy|主分支|\bmain\b|合进|合并|推送|\bMR\b|\bPR\b|发版|提交|本地/i;

/**
 * 用户本人发话的这一轮要改终点（asked）：往窄改照改；往宽改到项目默认终点为止；
 * 比默认还宽的，用户原话里说到了那个终点才算。超出的按能放到的最宽处。
 */
export function allowEndpoint(asked: Endpoint, cur: Endpoint | undefined, def: Endpoint, words: string): Endpoint {
  const said = NAMES_ENDPOINT.test(words) ? parseEndpoint(words) : undefined;
  if (said === asked) return asked;
  const ceil = cur ? wider(cur, def) : def;
  return narrower(asked, ceil);
}

/** 开事项时的终点：项目默认终点；你开事项那句原话里说到了做到哪（“先别上线”“做完上线”“只在本地”）就按你说的（宽窄都认，只认你的原文） */
export function openEndpoint(def: Endpoint, words: string): Endpoint {
  return (NAMES_ENDPOINT.test(words) ? parseEndpoint(words) : undefined) ?? def;
}

/** 只要和现在不一样的：标题去掉换行、≤80 字；目标 ≤1000 字，空串表示清掉 */
export function taskEditPatch(t: Pick<TaskInfo, 'title' | 'goal'>, input: { title?: unknown; goal?: unknown }): { title?: string; goal?: string } | undefined {
  const out: { title?: string; goal?: string } = {};
  if (typeof input.title === 'string') {
    const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (title && title !== t.title) out.title = title;
  }
  if (typeof input.goal === 'string') {
    const goal = input.goal.trim().slice(0, 1000);
    if (goal !== (t.goal ?? '')) out.goal = goal;
  }
  return out.title !== undefined || out.goal !== undefined ? out : undefined;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

/** 事项记录里那一行 */
export function taskEditLine(before: Pick<TaskInfo, 'title' | 'goal'>, patch: { title?: string; goal?: string }, by: 'user' | 'awen' | 'worker'): string {
  const who = by === 'awen' ? 'Awen' : by === 'worker' ? '按你说的' : '你';
  const parts: string[] = [];
  if (patch.title !== undefined) parts.push(`标题“${clip(before.title, 40)}”→“${patch.title}”`);
  if (patch.goal !== undefined) parts.push(patch.goal ? `目标改为“${clip(patch.goal, 120)}”` : '目标清空');
  return `${who}改了事项：${parts.join('；')}`;
}

// ---- Awen 复盘轮（manager.ts 的判断，不带工具）回 edit_task：按用户本人最新一句原话改事项 ----

export type TaskEditSpec = { goal?: string; endpoint?: Endpoint };

const ENDPOINTS: readonly Endpoint[] = ['deploy', 'main', 'self', 'local'];

/** 她回的 edit_task：只认字符串的目标和四种终点（标题不认），什么都没有就不算 */
export function cleanEditSpec(v: unknown): TaskEditSpec | undefined {
  if (!v || typeof v !== 'object') return;
  const a = v as Record<string, unknown>;
  const out: TaskEditSpec = {};
  if (typeof a.goal === 'string') out.goal = a.goal.slice(0, 2000);
  if (ENDPOINTS.includes(a.endpoint as Endpoint)) out.endpoint = a.endpoint as Endpoint;
  return out.goal !== undefined || out.endpoint ? out : undefined;
}

/** 用户本人最新那句话还没让事项改过（seq 比上次改时的大）才算“新的原话”；同一句最多生效一次 */
export function freshOwnWords<T extends { seq: number }>(own: T | undefined, editedSeq: number | undefined): T | undefined {
  return own && own.seq > (editedSeq ?? 0) ? own : undefined;
}

/** 每轮带给执行 AI 的一行：事项现在的标题和目标（目标截短），它才对照得出目标要不要改 */
export function taskBrief(t: Pick<TaskInfo, 'title' | 'goal'>): string {
  const goal = t.goal?.replace(/\s+/g, ' ').trim();
  return `（事项：${t.title}${goal ? '；目标：' + clip(goal, 200) : ''}）`;
}
