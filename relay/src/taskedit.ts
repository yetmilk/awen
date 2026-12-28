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
const UASK_LINE_RE = /^（待你处理）「([^」]*)」(?:：(.*)|过期了.*)$/;
const UASK_YES_RE = /^(?:同意|确认|确定|好[的啊]?|行|可以|是[的]?|执行|就?这样|按推荐的?|我弄好了)[。！!]*$/;

/** 解包「待你处理」卡片按钮文本：用户点“同意/确认/按推荐的”时，把卡片标题纳入终点意图识别 */
function unwrapUaskWords(words: string): string {
  return String(words ?? '')
    .split('\n')
    .map((line) => {
      const m = UASK_LINE_RE.exec(line.trim());
      if (!m) return line;
      const title = (m[1] ?? '').trim();
      const choice = (m[2] ?? '').replace(/（来自已关闭的事项[^）]*）$/, '').trim();
      if (!choice || /^用户说不用了[。！!]*$/.test(choice)) return '';
      if (UASK_YES_RE.test(choice)) return title;
      return `${title} ${choice}`.trim();
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * 用户本人发话的这一轮要改终点（asked）：往窄改照改；往宽改到项目默认终点为止；
 * 比默认还宽的，用户原话里说到了那个终点才算（支持待你处理确认卡片标题解包）。超出的按能放到的最宽处。
 */
export function allowEndpoint(asked: Endpoint, cur: Endpoint | undefined, def: Endpoint, words: string): Endpoint {
  const effective = unwrapUaskWords(words);
  const said = NAMES_ENDPOINT.test(effective) ? parseEndpoint(effective) : undefined;
  if (said === asked) return asked;
  const ceil = cur ? wider(cur, def) : def;
  return narrower(asked, ceil);
}

/** 整个按钮只由“同意 + 合并 / 上线”这些词拼成（“同意合并推送上线”“确认发布 ¥5,980”）；带了别的条件、对象的（“等我看过上线”“取消发布”“部署到测试服”）一律不认 */
const GO_RE = /^(?:同意|可以|确认|批准|好的?|行|直接|现在|就|立即|马上|合并|合进去|合进主分支|合进 ?main|推送|到 ?main|更新上去|上线|发布|部署|并|吧|了|[，,、\s！!。]|¥?\s?\d[\d,.]*\s?元?)+$/i;
const GO_WORD = /上线|部署|发布|更新上去|合进|合并|推送/;
/** 问题的最后一句就是在问要不要合 / 上线（“现在上线吗？”） */
const GO_ASK = /^(?:现在|是否|要|可以|能|直接|就|把?它|确认|一起|这次|\s)*(?:合并|合进去|合进主分支|推送|更新上去|上线|发布|部署|并|到 ?main|\s)+(?:了|吗|么|吧|呢)*[？?]$/i;
/**
 * 用户在卡片上点了要合进去 / 上线的那个按钮（问的是什么 + 点的是哪个）：终点放宽到他点的那一步，发给执行 AI 的话才不会还写着“只在本地”。
 * 只会放宽，只认说得明明白白的；认不准的不动，执行 AI / Awen 照样能按他的原话报改终点（allowEndpoint 把关）。
 */
export function approvedEndpoint(cur: Endpoint, question: string, choice: string): Endpoint | undefined {
  const c = choice.trim();
  const ask = question.trim().split(/[，,。；;！!\n]/).filter(x => x.trim()).at(-1)?.trim().replace(/(.)不\1/g, '$1') ?? ''; // “要不要上线”不是否定
  const s = UASK_YES_RE.test(c) ? (GO_ASK.test(ask) ? ask : '') : GO_RE.test(c) && !/还是|哪个|文案/.test(question) ? c : '';
  if (!GO_WORD.test(s)) return;
  const to: Endpoint = /上线|部署|发布|更新上去/.test(s) ? 'deploy' : 'main';
  return to !== cur && wider(to, cur) === to ? to : undefined;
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
