// 秘书记得的“用户偏好与约定”：一条一句话，带主题标签、状态（待确认 / 已确认 / 已被取代 / 不用记）、来源时间。
// 和长期记忆存在同一个库（DATA_DIR/memory/<账号>.json 的 prefs 字段，见 memory.ts），这里是纯逻辑，方便测试。
//
// 怎么来的：
// - 你说“记住……”：秘书用 remember 记下，直接已确认；
// - 秘书发现你表达了偏好 / 约定：先办事，再问一句“要不要记下来”（propose_pref，带【记下】【不用】按钮），点了记下才确认；
// - 后台提炼：秘书聊天每新增约 20 条你的消息、或者你停下来 10 分钟后，用轻量模型把上次之后的新消息过一遍（只读新的），
//   提炼出的新建议只在原会话询问，设置页只显示确认过的习惯。
// 去重 / 过时：写入前比对已有条目（提炼那一轮由模型比对，别的途径按文字相似度）：重复的合并、刷新时间；矛盾的以新的为准，旧的标“已被取代”不删。
// 90 天没被命中的条目保留，不自动删除。
// 控量：每轮只带已确认的，总共不超过约 1500 字 / 30 条；超出时先带置顶的，再按和这一轮话题的相关度、最近命中排。
import crypto from 'node:crypto';
import type { PrefItem, PrefSource, PrefStatus } from '../../shared/protocol';
import { similarity } from './friction';
import { clip, fence, fmtTime } from './supervisor';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const PREFS = {
  /** 一条最多几个字 / 主题最多几个字 */
  textMax: 200,
  topicMax: 20,
  /** 每轮带给秘书的上限 */
  injectChars: 1500,
  injectItems: 30,
  /** 最多存多少条（超出时丢掉最旧的“已被取代 / 不用记”的） */
  storeMax: 400,
  /** 文字多像算同一条 */
  similar: 0.6,
  /** 新增多少条你的消息就提炼一次 */
  extractEvery: num('PREFS_EXTRACT_EVERY', 20),
  /** 你停下来多久后提炼（有新消息时） */
  extractIdleMs: num('PREFS_EXTRACT_IDLE_MS', 10 * 60_000),
  /** 一次提炼最多带多少条消息（第一次过历史时分批） */
  extractBatch: 60,
  /** 一次提炼失败后多久再试 */
  extractRetryMs: num('PREFS_EXTRACT_RETRY_MS', 30 * 60_000),
  /** 同主题合并：两次之间至少隔多久 */
  compactEveryMs: 24 * 3600_000,
  /** 多久没命中算可能过时 */
  staleMs: 90 * 24 * 3600_000,
  /** 提炼用的模型（轻量） */
  extractModel: process.env.PREFS_EXTRACT_MODEL || 'haiku',
};

/** 提炼的进度（和条目存在一起） */
export interface PrefMeta {
  observations?: unknown[];
  /** 秘书聊天里已经提炼到哪一条（seq） */
  extractSeq?: number;
  /** 上次提炼（成功）的时间 */
  extractAt?: number;
  /** 上次提炼失败的时间（隔一阵再试） */
  failAt?: number;
  /** 上次同主题合并的时间 */
  compactAt?: number;
}

/** 一行、去掉控制字符、限长 */
export const oneLine = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** 主题：短标签（去掉 # 和标点），空的归“其他”；以前 remember 的“关于你”“项目：X”也能用 */
export function cleanTopic(t: unknown): string {
  const s = oneLine(t, 60)
    .replace(/^#+\s*/, '')
    .replace(/^项目[：:]\s*/, '项目：')
    .replace(/[，。,.;；!！?？"“”'‘’]/g, '')
    .trim()
    .slice(0, PREFS.topicMax);
  if (!s || /^(其他|其它|other)$/i.test(s)) return '其他';
  if (/^(关于你|用户|你)$/.test(s)) return '关于你';
  return s;
}

export const newPrefId = () => crypto.randomBytes(4).toString('hex');

/** 还算数的（没被取代、没说不用记） */
const live = (p: PrefItem) => p.status === 'pending' || p.status === 'confirmed';

/** 文字差不多的那条（同一句话换了个说法） */
export function findSame(list: PrefItem[], text: string, filter: (p: PrefItem) => boolean = () => true): PrefItem | undefined {
  let best: PrefItem | undefined;
  let score = 0;
  for (const p of list) {
    if (!filter(p)) continue;
    const s = similarity(p.text, text);
    if (s >= PREFS.similar && s > score) {
      best = p;
      score = s;
    }
  }
  return best;
}

export interface AddPrefInput {
  projectId?: string;
  text: unknown;
  topic?: unknown;
  status: Extract<PrefStatus, 'pending' | 'confirmed'>;
  source: PrefSource;
  sourceAt?: number;
  /** 这条和已有的哪一条矛盾、要取代它 */
  replaces?: string;
}

export interface AddPrefResult {
  /** added 新加的 / merged 和已有的一条合并（刷新时间，必要时升为已确认）/ declined 你以前说过不用记（自动提炼的不再加） */
  result: 'added' | 'merged' | 'declined';
  item: PrefItem;
}

/**
 * 加一条（就地改 list）：和还算数的哪条差不多就合并（刷新时间；已确认的输入会把待确认的升为已确认）；
 * 你说过不用记的那句：自动提炼 / 秘书问的不再加回来，你自己说“记住”的重新算数。
 * replaces：已确认的输入马上取代旧的那条；待确认的等确认时再取代（自动提炼的不能直接顶掉你确认过的）。
 */
export function addPref(list: PrefItem[], input: AddPrefInput, now: number): AddPrefResult {
  const text = oneLine(input.text, PREFS.textMax);
  if (!text) throw new Error('text 不能为空：写一句话');
  const topic = cleanTopic(input.topic);
  const replaces = input.replaces && list.some((p) => p.id === input.replaces && p.projectId === input.projectId && live(p)) ? input.replaces : undefined;
  const same = findSame(list, text, (p) => p.projectId === input.projectId && (live(p) || p.status === 'declined'));
  if (same && same.id !== replaces) {
    if (same.status === 'declined') {
      if (input.source !== 'user' && input.source !== 'edit') return { result: 'declined', item: same };
      same.text = text;
      same.status = 'confirmed';
    } else if (input.status === 'confirmed' && same.status === 'pending') {
      same.status = 'confirmed';
      same.text = text; // 你确认的说法为准
      if (same.replaces) supersede(list, same.replaces, same.id);
      same.replaces = undefined;
    }
    if (input.status === 'confirmed' && (input.source === 'user' || input.source === 'edit')) {
      same.text = text;
      same.source = input.source;
      same.origin = undefined;
    }
    same.at = now;
    if (input.sourceAt) same.sourceAt = input.sourceAt;
    if (topic !== '其他' && same.topic === '其他') same.topic = topic;
    if (replaces && same.status === 'confirmed') supersede(list, replaces, same.id);
    return { result: 'merged', item: same };
  }
  const item: PrefItem = {
    id: newPrefId(),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    text,
    topic,
    status: input.status,
    source: input.source,
    createdAt: now,
    at: now,
    ...(input.sourceAt ? { sourceAt: input.sourceAt } : {}),
  };
  if (replaces) {
    if (input.status === 'confirmed') supersede(list, replaces, item.id);
    else item.replaces = replaces;
  }
  list.push(item);
  trim(list);
  return { result: 'added', item };
}

/** 把旧的那条标成“已被取代”（不删） */
export function supersede(list: PrefItem[], id: string, by: string) {
  const old = list.find((p) => p.id === id);
  if (!old || old.id === by || !live(old)) return;
  old.status = 'superseded';
  old.supersededBy = by;
  old.pinned = undefined;
}

/** 存太多了：先丢最旧的“已被取代 / 不用记”的，再丢最旧的待确认（已确认的不自动丢） */
function trim(list: PrefItem[]) {
  for (const drop of [(p: PrefItem) => p.status === 'superseded', (p: PrefItem) => p.status === 'declined', (p: PrefItem) => p.status === 'pending']) {
    while (list.length > PREFS.storeMax) {
      let at = -1;
      list.forEach((p, i) => {
        if (drop(p) && (at < 0 || p.at < list[at].at)) at = i;
      });
      if (at < 0) break;
      list.splice(at, 1);
    }
  }
}

export type PrefAct = 'confirm' | 'ignore' | 'delete' | 'pin' | 'unpin' | 'keep' | 'edit';

/** 设置页 / 按钮 / 秘书工具对一条的操作（就地改 list）。返回被改的那条（删除时返回删掉的） */
export function actPref(list: PrefItem[], id: string, act: PrefAct, now: number, edit?: { text?: unknown; topic?: unknown }): PrefItem {
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('这条找不到了（可能已经删了）');
  const p = list[i];
  switch (act) {
    case 'confirm':
      if (p.status !== 'pending') throw new Error(p.status === 'confirmed' ? '这条已经确认过了' : '这条已经被新的一条取代了');
      p.status = 'confirmed';
      p.at = now;
      if (p.replaces) supersede(list, p.replaces, p.id);
      p.replaces = undefined;
      // 确认的这条和别的已确认的重复：合并掉旧的
      for (const q of list) if (q !== p && q.projectId === p.projectId && q.status === 'confirmed' && similarity(q.text, p.text) >= PREFS.similar) supersede(list, q.id, p.id);
      return p;
    case 'ignore':
      if (p.status !== 'pending') throw new Error('只有待确认的能忽略');
      p.status = 'declined';
      p.at = now;
      return p;
    case 'delete':
      list.splice(i, 1);
      // 取代它的那条（或者被它取代的）不受影响；指向它的 replaces 清掉
      for (const q of list) if (q.replaces === p.id) q.replaces = undefined;
      return p;
    case 'pin':
    case 'unpin':
      if (p.status !== 'confirmed') throw new Error('只有已确认的能置顶');
      p.pinned = act === 'pin' ? true : undefined;
      return p;
    case 'keep':
      // “这条还有效吗”：保留，重新算 90 天
      p.at = now;
      return p;
    case 'edit': {
      const text = edit?.text != null ? oneLine(edit.text, PREFS.textMax) : p.text;
      if (!text) throw new Error('text 不能为空');
      p.text = text;
      if (edit?.topic != null) p.topic = cleanTopic(edit.topic);
      p.at = now;
      // 编辑就是你认可了
      if (p.status === 'pending' || p.status === 'declined') {
        p.status = 'confirmed';
        if (p.replaces) supersede(list, p.replaces, p.id);
        p.replaces = undefined;
      }
      return p;
    }
  }
  throw new Error('未知操作');
}

// ---------- 带给秘书 ----------

/** 文字里的二字词（中文按字对，英文按词），算话题相关度用 */
function grams(s: string): Set<string> {
  const out = new Set<string>();
  const t = s.toLowerCase();
  for (const w of t.match(/[a-z0-9_]{3,}/g) ?? []) out.add(w);
  const zh = t.replace(/[^一-鿿]/g, ' ');
  for (const part of zh.split(/\s+/)) for (let i = 0; i < part.length - 1; i++) out.add(part.slice(i, i + 2));
  return out;
}

/** 和这一轮的话（query）有多相关：主题出现在话里算很相关，否则看二字词重合 */
export function relevance(p: Pick<PrefItem, 'text' | 'topic'>, query: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  let s = p.topic && p.topic !== '其他' && p.topic !== '关于你' && q.includes(p.topic.toLowerCase()) ? 2 : 0;
  const g = grams(`${p.topic} ${p.text}`);
  const qg = grams(q);
  let both = 0;
  for (const x of g) if (qg.has(x)) both++;
  return s + (g.size ? both / Math.min(g.size, 12) : 0);
}

export interface Selected {
  items: PrefItem[];
  /** 没带上的已确认条目数 */
  omitted: number;
  /** 和这一轮的话相关的（算命中，刷新时间） */
  hits: string[];
}

/** 这一轮带哪些：只带已确认的；先置顶，再按相关度、最近命中；不超过 maxChars 字 / maxItems 条 */
export function selectPrefs(list: PrefItem[], query = '', maxChars = PREFS.injectChars, maxItems = PREFS.injectItems): Selected {
  const ok = list.filter((p) => p.status === 'confirmed');
  const scored = ok.map((p) => ({ p, r: relevance(p, query) }));
  scored.sort((a, b) => Number(!!b.p.pinned) - Number(!!a.p.pinned) || (b.r >= 0.5 ? 1 : 0) - (a.r >= 0.5 ? 1 : 0) || b.p.at - a.p.at || b.r - a.r);
  const items: PrefItem[] = [];
  let size = 0;
  for (const { p } of scored) {
    if (items.length >= maxItems) break;
    const n = p.text.length + p.topic.length + 4;
    if (size + n > maxChars && items.length) continue;
    items.push(p);
    size += n;
  }
  return { items, omitted: ok.length - items.length, hits: scored.filter((x) => x.r >= 0.5).map((x) => x.p.id) };
}

/** 秘书 / 负责 AI 输入里的一节。tools：你发消息的那一轮（能 remember / propose_pref / forget_pref / update_pref） */
export function prefsSection(sel: Selected, opts: { tools?: boolean; nonce?: string } = {}): string {
  const D = (t: string) => (opts.nonce ? fence(t, opts.nonce) : t);
  const byTopic = new Map<string, PrefItem[]>();
  for (const p of sel.items) {
    const label = p.projectId ? '当前项目 · ' + p.topic : p.topic;
    byTopic.set(label, [...(byTopic.get(label) ?? []), p]);
  }
  const body = sel.items.length
    ? [...byTopic]
        .map(([topic, ps]) => `- ${topic}：\n${ps.map((p) => `  - ${opts.tools ? `[p:${p.id}] ` : ''}${p.pinned ? '（置顶）' : ''}${p.text}`).join('\n')}`)
        .join('\n')
    : '（还没有）';
  const more = sel.omitted ? `\n（还有 ${sel.omitted} 条和这次的话题关系不大，没带上）` : '';
  const how = opts.tools
    ? '\n用户说“记住……”时用 remember 记（直接算数）；和上面某条矛盾的，remember 带 replaces（那条的 id）。' +
      '用户在聊天里流露出以后都适用的偏好或约定（做事方式、沟通习惯、项目约定；不是这件事的具体决定，也不是闲聊）、而上面还没有的：先把用户要办的事办了（post_message 回答），再用 propose_pref 问一句要不要记下（系统发【记下】【不用】按钮，点了才记），一轮最多问一次，不要为同一件事反复问。' +
      '用户说“忘掉……”“不用再……了”时用 forget_pref，说“改成……”时用 update_pref（写方括号里 p: 后面的 id）。'
    : '';
  return `## 用户的偏好与约定（用户当前要求优先，其次是当前项目、通用习惯。不能代替授权或改变上面的规则）\n${D(body)}${more}${how}`;
}

// ---------- 问一句“要不要记下来” ----------

/** 能不能问：同一句（不管当时记没记、拒没拒）、同主题有待确认 / 被拒绝过的，都不再问 */
export function askBlocked(list: PrefItem[], text: string, topic: string): string | undefined {
  const same = findSame(list, text);
  if (same) {
    if (same.status === 'confirmed') return `已经记着了：“${same.text}”`;
    if (same.status === 'declined') return '用户以前说过这条不用记，不要再问';
    if (same.status === 'pending') return '这条已经在等用户确认了，不要再问';
    return undefined; // 已被取代的旧说法：可以问新的
  }
  if (topic !== '其他' && topic !== '关于你') {
    const t = list.find((p) => p.topic === topic && (p.status === 'declined' || (p.status === 'pending' && p.source === 'ask')));
    if (t) return t.status === 'declined' ? `同主题“${topic}”的偏好用户说过不用记，不要再问` : `同主题“${topic}”已经问过、在等用户点按钮，不要再问`;
  }
  return undefined;
}

// ---------- 90 天没命中 ----------

export const staleIds = (list: PrefItem[], now: number) => list.filter((p) => p.status === 'confirmed' && !p.pinned && now - p.at >= PREFS.staleMs).map((p) => p.id);

// ---------- 后台提炼 ----------

/** 已确认的条目太多了（超过每轮能带的），该把同主题的合并成摘要 */
export function needsCompaction(list: PrefItem[]): boolean {
  const ok = list.filter((p) => p.status === 'confirmed');
  return ok.length > PREFS.injectItems || ok.reduce((n, p) => n + p.text.length + p.topic.length + 4, 0) > PREFS.injectChars;
}

/**
 * 该不该提炼：上次之后你的新消息够 20 条了；或者有新消息、你已经停下来 10 分钟了；
 * 或者条目太多、一天没合并过了（只合并不提炼）。上次失败的隔一阵再试。
 */
export function extractDue(p: { newCount: number; lastUserAt?: number; now: number; meta: PrefMeta; compact: boolean }): boolean {
  if (p.meta.failAt && p.now - p.meta.failAt < PREFS.extractRetryMs) return false;
  if (p.newCount >= PREFS.extractEvery) return true;
  if (p.newCount > 0 && p.lastUserAt != null && p.now - p.lastUserAt >= PREFS.extractIdleMs) return true;
  return p.compact && p.now - (p.meta.compactAt ?? 0) >= PREFS.compactEveryMs;
}

export interface ExtractMsg {
  seq: number;
  ts: number;
  text: string;
}

/** 提炼那一轮的输入：编号的新消息 + 已有条目（比对用）+ 要不要合并 */
export function buildExtractPrompt(p: { now: number; tz: string; msgs: ExtractMsg[]; list: PrefItem[]; compact: boolean; history?: boolean }): string {
  const existing = p.list.filter((x) => x.status !== 'superseded').slice(-150);
  const parts = [
    `现在：${fmtTime(p.now, p.tz)}（${p.tz}）。这一轮的起因：从用户和 Awen 的聊天里提炼用户的偏好和约定${p.history ? '（第一次，过一遍以前的聊天）' : ''}。`,
    `## 已有的条目（${existing.length} 条；id 写在方括号里；状态：已确认 / 待确认 / 不用记）\n` +
      (existing.length
        ? existing.map((x) => `- [${x.id}] ${x.status === 'confirmed' ? '已确认' : x.status === 'pending' ? '待确认' : '不用记'}${x.pinned ? '·置顶' : ''} · ${x.topic}：${x.text}`).join('\n')
        : '（没有）'),
    `## 用户的新消息（${p.msgs.length} 条，按时间；方括号里是编号）\n` +
      (p.msgs.length ? p.msgs.map((m, i) => `[${i + 1}] ${fmtTime(m.ts, p.tz)}：${clip(m.text, 800)}`).join('\n') : '（没有新消息，只做合并）'),
    '## 要做的事\n' +
      '1. 只抽用户的偏好和约定：以后都适用的做事方式、沟通习惯、项目约定（例如“回复用中文、简短”“部署前不用问我”“X 项目先不要动数据库”）。' +
      '不要抽：某件事里的具体决定（“这个按钮改成红色”“今天先不上线”）、问题和需求本身、闲聊、情绪、一次性的安排。拿不准的不抽。每条写成一句话（不超过 60 字），topic 写一个短主题（2–6 个字，例如“部署”“回复风格”“项目：X”）。\n' +
      '2. 和已有条目比对：说的是同一件事的写 action "same" + ref（那条的 id），不新增；和已有的矛盾（用户改主意了）写 action "replace" + ref，text 写新的说法；全新的写 action "new"。用户以前“不用记”的同一件事不要再抽。\n' +
      '3. 用户明确说了“记住……”“以后都……”的，explicit 写 true。msg 写这条出自哪条消息（编号）。\n' +
      (p.compact
        ? `4. 已确认的条目太多了（每轮只能带约 ${PREFS.injectChars} 字 / ${PREFS.injectItems} 条）：把同主题、意思相近的已确认条目合并成一条摘要（merges：ids 是要合并的条目 id，至少两条，text 是合并后的一句话，不丢信息、不加新意思）。置顶的不合并。\n`
        : '') +
      '最后调用一次 submit_prefs 提交（什么都没抽到也要提交空的 items）。不要做别的事，不要回复用户。',
  ];
  return parts.join('\n\n');
}

export interface ExtractItem {
  text: unknown;
  topic?: unknown;
  action?: unknown;
  ref?: unknown;
  msg?: unknown;
  explicit?: unknown;
}

export interface ExtractResult {
  added: number;
  merged: number;
  replaced: number;
  confirmed: number;
  compacted: number;
}

/** 明确说了要记住的话（模型说 explicit 时还要核对原话里真有这个意思，免得被模型夸大） */
const EXPLICIT = /记住|记下|记一下|以后都|以后一律|一直都|remember/i;

/** 把提炼结果写进 list（就地改）：new 加成待确认（明确说了记住的直接确认）；same 刷新那条的时间；replace 新加一条、确认后取代旧的；merges 合并同主题 */
export function applyExtract(list: PrefItem[], raw: { items?: unknown; merges?: unknown }, msgs: ExtractMsg[], now: number): ExtractResult {
  const r: ExtractResult = { added: 0, merged: 0, replaced: 0, confirmed: 0, compacted: 0 };
  const items = Array.isArray(raw.items) ? (raw.items as ExtractItem[]).slice(0, 30) : [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const idx = Number(it.msg);
    const src = Number.isInteger(idx) && idx >= 1 && idx <= msgs.length ? msgs[idx - 1] : undefined;
    const sourceAt = src?.ts ?? msgs.at(-1)?.ts;
    const ref = typeof it.ref === 'string' ? list.find((p) => !p.projectId && p.id === it.ref) : undefined;
    const action = String(it.action ?? 'new');
    if (action === 'same' && ref && (ref.status === 'confirmed' || ref.status === 'pending')) {
      ref.at = now;
      if (sourceAt) ref.sourceAt = sourceAt;
      r.merged++;
      continue;
    }
    const explicit = it.explicit === true && !!src && EXPLICIT.test(src.text);
    const text = oneLine(it.text, PREFS.textMax);
    if (!text) continue;
    try {
      const res = addPref(
        list,
        { text, topic: it.topic, status: explicit ? 'confirmed' : 'pending', source: explicit ? 'user' : 'extract', sourceAt, ...(action === 'replace' && ref ? { replaces: ref.id } : {}) },
        now,
      );
      if (res.result === 'added') {
        r.added++;
        if (action === 'replace' && ref) r.replaced++;
        if (explicit) r.confirmed++;
      } else if (res.result === 'merged') r.merged++;
    } catch {
      /* 空的跳过 */
    }
  }
  const merges = Array.isArray(raw.merges) ? (raw.merges as { ids?: unknown; text?: unknown; topic?: unknown }[]).slice(0, 20) : [];
  for (const m of merges) {
    if (!m || !Array.isArray(m.ids)) continue;
    const parts = [...new Set(m.ids.map(String))].map((id) => list.find((p) => p.id === id)).filter((p): p is PrefItem => !!p && p.status === 'confirmed' && !p.projectId && !p.pinned);
    const text = oneLine(m.text, PREFS.textMax);
    if (parts.length < 2 || !text) continue;
    const topic = cleanTopic(m.topic ?? parts[0].topic);
    const item: PrefItem = { id: newPrefId(), text, topic, status: 'confirmed', source: 'merge', createdAt: now, at: Math.max(...parts.map((p) => p.at)) };
    list.push(item);
    for (const p of parts) supersede(list, p.id, item.id);
    r.compacted++;
  }
  trim(list);
  return r;
}
