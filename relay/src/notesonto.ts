// 标在旧版交互稿上的意见，对应到最新一版（FB-1223-5eba）：
// 新版交了以后用户还会接着标旧版（预览器一直开着、对照着旧版说）。以前发给 AI 的只有“对 v1 标了几处”，
// AI 就拿 v1 去改，v2、v3 改好的内容又退回去了。现在：
// - 网页发之前把每条意见在最新一版里找到对应的元素（public/artifact/rebase.js），一起发来（items[].to）；
// - 这里核对“最新”是不是真的最新（以存着的版本为准，对应的是更早的一版就作废），写成给 AI 的话：
//   以最新一版为底稿、已经改好的保留、每条意见落在最新稿的哪里、哪几处已经和旧版不一样。
import type { ArtifactRec, NoteItem, NotesRec } from './artifacts';

/** 一条旧版意见在最新一版里的位置 */
export interface NoteTo {
  /** same 找到了、和旧版一样；changed 找到了、但后来的版本改过；missing 找不到了；unseen 没核对上（要点开才看得到的画面、没加载出来） */
  state: 'same' | 'changed' | 'missing' | 'unseen';
  selector?: string;
  /** 这一处在最新一版里的文字 */
  text?: string;
  /** 和旧版不一样，提醒过用户，用户说仍要改 */
  ok?: true;
}

const s = (x: unknown, n: number) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, n) : '');

export function cleanTo(x: unknown): NoteTo | undefined {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const state = (['same', 'changed', 'missing', 'unseen'] as const).find((k) => k === o.state);
  if (!state) return undefined;
  const selector = s(o.selector, 300), text = s(o.text, 80);
  if ((state === 'same' || state === 'changed') && !selector) return undefined;
  return { state, ...(selector ? { selector } : {}), ...(text ? { text } : {}), ...(o.ok === true ? { ok: true as const } : {}) };
}

type Batch = Pick<NotesRec, 'v' | 'onto' | 'overall' | 'overalls' | 'items'>;

/** 整体意见，各说的是哪一版 */
export const saysOf = (n: Pick<NotesRec, 'v' | 'overall' | 'overalls'>) => n.overalls ?? (n.overall ? [{ v: n.v, text: n.overall }] : []);
/** 一批里涉及的版本（从小到大） */
const vs = (n: Batch) => [...new Set([...n.items.map((it) => itemV(n, it)), ...saysOf(n).map((x) => x.v)])].sort((a, b) => a - b);

/** 这条意见标在哪一版（一批里可以有几版的意见） */
export const itemV = (n: Pick<NotesRec, 'v'>, it: NoteItem) => it.v ?? n.v;

/** 有意见标在旧版上：记下对应到哪一版（现在最新的）；网页对应的不是这一版（刚好又交了新版）就不用它的对应结果 */
export function ontoLatest<T extends Batch>(rec: Pick<ArtifactRec, 'versions'>, data: T): T {
  const latest = rec.versions.at(-1)?.v ?? data.v;
  const old = vs(data).some((v) => v < latest);
  const { onto, ...rest } = data;
  const items = data.items.map(({ to, ...it }) => (old && to && onto === latest && itemV(data, it) < latest ? { ...it, to } : it));
  return { ...rest, ...(old ? { onto: latest } : {}), items } as unknown as T;
}

/** 一批里涉及的版本，例如「v1、v3」 */
export const versionsOf = (n: NotesRec) => (vs(n).length ? vs(n) : [n.v]).map((v) => `v${v}`).join('、');

/** 这条意见在最新一版里的选择器（没对应上就是空） */
const ontoSelector = (n: NotesRec, it: NoteItem) => (itemV(n, it) === n.onto ? it.selector : it.to && ['same', 'changed'].includes(it.to.state) ? it.to.selector : '') || '';

/** 每条意见下面补的一行：在最新一版里是哪里、有没有变 */
export function ontoLine(n: NotesRec, i: number): string | null {
  const it = n.items[i];
  if (!n.onto || itemV(n, it) >= n.onto) return null;
  const V = `v${n.onto}`, to = it.to;
  const ok = to?.ok ? '；我看过了，仍按这条改' : '；和这条意见有冲突就先问我';
  let line: string;
  if (to?.state === 'same') line = `对应到 ${V}：选择器 ${to.selector}`;
  else if (to?.state === 'changed') line = `对应到 ${V}：选择器 ${to.selector}（${V} 里这一处已经改过${to.text && to.text !== it.text ? `，现在是「${to.text}」` : ''}${ok}）`;
  else if (to?.state === 'missing') line = `${V} 里没找到这一处（可能删了或大改过${ok}）`;
  else line = `${V} 里的位置没核对上（可能要点开才看得到${to?.selector ? `；也可能是选择器 ${to.selector}` : ''}），按文字和意思在 ${V} 里找；找不到就先问我`;
  const sel = ontoSelector(n, it);
  const twin = sel ? n.items.findIndex((x, j) => j !== i && ontoSelector(n, x) === sel) : -1;
  return `   ${line}${twin >= 0 ? `；和第 ${twin + 1} 条说的是同一处，两条一起看` : ''}`;
}

/** 意见后面的“怎么改”：以哪一版为底稿、哪些要保留 */
export function ontoGuide(rec: ArtifactRec, n: NotesRec, link?: string): string[] {
  if (!n.onto) return [];
  const from = vs(n)[0] ?? n.v;
  const later = rec.versions.filter((x) => x.v > from && x.v <= n.onto!);
  const caps = later.filter((x) => x.caption).map((x) => `v${x.v} ${x.caption}`);
  return [
    `以最新的 v${n.onto} 为底稿改，只改下面说到的地方：${later.map((x) => `v${x.v}`).join('、')} 已经改好的内容都保留，不要退回旧版。${caps.length ? `（${caps.join('；').slice(0, 1500)}）` : ''}`,
    ...(link ? [`v${n.onto} 的页面（单文件 HTML，24 小时内有效，本地文件对不上时以它为准）：${link}`] : []),
  ];
}

/** 按 v 这一版实现时要带的意见：标在这一版的，加上从旧版对应到这一版的（换成这一版里的选择器） */
export function batchFor(n: NotesRec, v: number): NotesRec | null {
  const items = n.items.flatMap((it) => {
    if (itemV(n, it) === v) return [it];
    return n.onto === v ? [{ ...it, selector: it.to && it.to.state !== 'unseen' ? it.to.selector ?? '' : '', note: `${it.note}（原来标在 v${itemV(n, it)} 上）` }] : [];
  });
  const says = saysOf(n).filter((x) => x.v === v || n.onto === v).map((x) => (x.v === v ? x.text : `${x.text}（原来对 v${x.v} 说的）`));
  return items.length || says.length ? { ...n, overalls: undefined, overall: says.join('；') || undefined, items } : null;
}
