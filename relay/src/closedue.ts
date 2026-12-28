// 关事项时核对用户说没说过停掉 / 并进别的事项，和“被 #N 接手”。
//  - 认“停掉 / 并进”分两档：宽的看提没提到；严的（sure：说的就是这个事项本身，不是先停一停、也不是活里的某样东西）才算用户说了可以关。
//  - 被接手（takenOver）不是暂停：执行会话停着、系统不推，但 Awen 可以直接关。没做完、没人接手、用户也没说停的，她关不掉，要问用户。
// 这里是规则，不依赖 server 状态；server.ts 只接线。
import type { TaskInfo } from '../../shared/protocol';
import { askedAnswer } from './taskflow';

/** 一句话最多牵出几个事项 */
const MAX_HITS = 5;

const one = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
};
export const taskName = (t: Pick<TaskInfo, 'no' | 'title'>) => `${t.no ? `#${t.no} ` : ''}「${one(t.title, 40)}」`;
export const takenLine = (x: NonNullable<TaskInfo['takenOver']>) => `已由 ${taskName(x)}接手`;

// ---- 用户的话里有没有说停掉 / 并进别的事项 ----

/** “12 号”“事项 12”都写成 #12 */
const nos = (s: string) => s.replace(/＃/g, '#').replace(/\d{1,2}\s*月\s*\d{1,2}\s*[号日]/g, ' ').replace(/#\s+(?=\d)/g, '#')
  .replace(/(?:事项|任务)\s*#?(\d{1,6})(?:\s*号)?/g, '#$1').replace(/(?<![\d#.])\s*(\d{1,6})\s*号(?!线|楼|机)/g, ' #$1');
const INTO = [
  /(?:并|合|归|挪|搬)[^#]{0,12}?(?:进|到|入|给)\s*(?:了)?\s*#(\d+)/,
  /(?:并|合并)\s*#\d+\s*(?:并|合并)?(?:进|到|入)\s*#(\d+)/,
  /(?:由|被|交给|归|改由)\s*#(\d+)[^#，,]{0,8}?(?:接手|接管|接着|接|替代|取代|一起|做|管|负责)/,
  /让\s*#(\d+)[^#，,]{0,8}?(?:接手|接管|替代|取代|一起|负责)/,
  /#(\d+)\s*(?:已经|已|会|来|直接)?\s*(?:接手|接管|替代|取代)/,
];
const STOP = /停掉|停了吧|(?:不|不用|不要|别|不想)(?:再)?(?:做|搞|弄|推|继续)了|不要了|作废|放弃|取消(?:掉|了|吧)|(?:关掉|关闭|关了|关上|关(?=\s*#)|结束(?:掉|了|吧))|撤掉/;
const NOT = /(?:先别|别|不要|不用|不能|不许|还没|没有|没|不)\s*(?:急着)?(?:停掉|关掉|关闭|关了|关上|关|放弃|作废|取消|结束|并进|并到|合并|撤掉)/g;
const ASKING = /(?:吗|没有?|[?？])\s*$|^\s*(?:为什么|为啥|怎么|是不是|有没有)/;
/** 别并、别交给它 */
const NOT_INTO = /(?:别|不要|不用|不能|没有?|不)\s*(?:让|交给|由|被|并|合|归|挪|转)/;
/** 先停一停、以后再说的：是暂停，不是不做了 */
const LATER = /先|暂时|暂停|暂缓|挂起|等(?:我|会|一)|回头|明天|晚点|以后|改天|过(?:几天|会|两天)/;
/** “停掉”说的就是事项本身（“#12 停掉”“这个不做了”“停掉吧”），不是“首页弹窗不要了” */
const WHOLE = new RegExp(`(?:^|#\\d+|这个|这件事?|这事|事项|任务|它)\\s*(?:(?:这个|这件|本)?(?:事项|任务|事))?\\s*(?:就|那|都|也|可以|直接|已经|现在|你|请|帮我|给我|全部)*\\s*(?:${STOP.source})`);
/** 点“待你处理”卡片回来的：标题是 AI 写的，只认他选的；他选的没写编号就用标题里唯一的那个 */
function own(line: string): string {
  const a = askedAnswer(line);
  if (a === undefined) return line;
  const ns = [...new Set(nos(line).match(/#\d+/g) ?? [])];
  return !/#\d/.test(nos(a)) && ns.length === 1 ? `${ns[0]} ${a}` : a;
}

/** 两段话里有没有一样的 4 个连续汉字（“放权进度并进 #526”说的是「放权进度页」） */
function sameName(text: string, title: string): boolean {
  for (const run of title.match(/[\u4e00-\u9fff]{4,}/g) ?? []) for (let i = 0; i + 4 <= run.length; i++) if (text.includes(run.slice(i, i + 4))) return true;
  return false;
}

/** sure：说的就是这个事项本身要停掉 / 并走，她要关时算用户说过 */
export interface EndHit { id: string; takenBy?: string; sure?: true }
/**
 * 他这段话说到停掉 / 并走的是哪几个开着的事项。touched：这一轮 Awen 照他的话暂停 / 转过话的，或者他正在哪个事项页说。
 */
export function endHits(text: string, list: readonly Pick<TaskInfo, 'id' | 'no' | 'title' | 'status' | 'direct'>[], touched: readonly string[] = []): EndHit[] {
  const out = new Map<string, EndHit>();
  const open = list.filter(t => t.direct && t.status !== 'closed');
  const add = (part: string, sure: boolean, into?: string) => {
    const named = [...part.matchAll(/#(\d+)/g)].map(m => m[1]).filter(n => n !== into);
    const target = into ? list.find(t => String(t.no) === into) : undefined;
    let hit = open.filter(t => t.no && named.includes(String(t.no)));
    if (!named.length) hit = open.filter(t => touched.includes(t.id) && t !== target);
    if (!hit.length && !named.length) hit = open.filter(t => t !== target && sameName(part, t.title));
    for (const t of hit) if ((!out.has(t.id) || (sure && !out.get(t.id)!.sure)) && (out.has(t.id) || out.size < MAX_HITS))
      out.set(t.id, { ...out.get(t.id), id: t.id, ...(target ? { takenBy: target.id } : {}), ...(sure ? { sure } : {}) });
  };
  for (const raw of nos(text.split('\n').map(own).join('\n')).split(/(?<=[。；;！!？?\n])/)) {
    const s = raw.replace(NOT, ' ').replace(/[。；;！!\n]+$/, '');
    if (!s.trim() || ASKING.test(s)) continue;
    const into = NOT_INTO.test(raw) ? undefined : INTO.map(r => s.match(r)?.[1]).find(Boolean);
    if (into) { add(s, list.some(t => String(t.no) === into) && !/代码|分支|改动|提交/.test(s), into); continue; }
    if (LATER.test(s)) continue;
    for (const c of s.split(/[，,]/)) if (STOP.test(c)) add(c, WHOLE.test(c.trim()));
  }
  return [...out.values()];
}
/**
 * 他这段话提没提到这个事项停掉 / 并走（here：他就在这个事项页说的、或者这一轮说的就是它，没写编号也算）。
 * sure：要关它时核对用的，只认说的就是这个事项本身的
 */
export const endsTask = (text: string | undefined, t: TaskInfo, list: readonly TaskInfo[], here = false, sure = false) =>
  !!text?.trim() && endHits(text, list, here ? [t.id] : []).some(h => h.id === t.id && (!sure || !!h.sure));

/** 整句话就是停掉 / 并走，没有别的内容（“放弃旧方案，按新方案继续”“等 #12 接手后再恢复”都不算） */
const ONLY_STOP = new RegExp(`^(?:#\\d+|这个|这件事?|这事|事项|任务|它)?\\s*(?:(?:这个|这件|本)?(?:事项|任务|事))?\\s*(?:就|那|都|也|可以|直接|现在|请|帮我|给我)*\\s*(?:${STOP.source})\\s*(?:这个|这件|本|#\\d+)?\\s*(?:事项|任务|事)?\\s*(?:吧|了|啦)*$`);
const ONLY_INTO = /^(?:#\d+|这个|这件事?|这事|事项|它)?\s*(?:不(?:用)?(?:再)?(?:单独)?做了[，,]?)?\s*(?:直接)?(?:并|合并|合)(?:进|到|入)\s*#\d+\s*(?:里|去|吧|了)*$/;
/** 暂停着的事项页里，他整句就是说这个事项不做了 / 并走了：不用问 Awen，直接关 */
export function endsNow(text: string, t: TaskInfo, list: readonly TaskInfo[]): EndHit | undefined {
  const s = nos(text).trim().replace(/[。！!\s]+$/, '');
  return ONLY_STOP.test(s) || ONLY_INTO.test(s) ? endHits(text, list, [t.id]).find(h => h.id === t.id && h.sure) : undefined;
}

/** 接手的链条绕回自己（A 被 B 接手、B 又被 A 接手）不行 */
export function takenLoop(t: TaskInfo, by: TaskInfo, get: (id: string) => TaskInfo | undefined): boolean {
  for (let x: TaskInfo | undefined = by, n = 0; x && n < 50; x = x.takenOver && get(x.takenOver.id), n++) if (x.id === t.id) return true;
  return false;
}
