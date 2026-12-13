// 教训沉淀：事项关闭时负责 AI 写的“这次学到的”（问题 + 以后的规则），按项目归进项目规则；秘书自己的教训单独一份（秘书规则）。
// 存在 relay 上（DATA_DIR/lessons/<账号 id>.json，0600），不写进项目目录：项目主目录多出没提交的文件会挡住合并，而且同一个仓库可能在几台电脑上。
// 之后新开的工人（每一轮的系统提示）、负责 AI、秘书的输入里自动带上对应的规则。
// 防膨胀：一条规则最多 RULE_MAX 字；和已有规则差不多的（相似度够高）合并成一条、计数 +1，不新增；
// 每份最多 perScopeMax 条，满了丢掉“被印证次数最少、最久没被印证”的那条；带给 AI 时再按 injectMax 字截断（印证多的、新的在前）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { similarity } from './friction';
import { normRemote } from '../../shared/gitremote';

export const LESSONS = {
  /** 一条规则 / 问题最多几个字 */
  ruleMax: 200,
  problemMax: 200,
  /** 每份规则最多几条 */
  perScopeMax: 20,
  /** 多像算同一条（合并） */
  similar: 0.55,
  /** 带给 AI 时每份最多多少字 */
  injectMax: 1500,
  /** 一个事项关闭时最多存几条 */
  perTaskMax: 3,
  /** 项目最多多少份 */
  scopesMax: 200,
};

/** 秘书规则那一份的 key */
export const SECRETARY_SCOPE = 'secretary';
/** 项目规则的 key（按项目名：同一个仓库在几台电脑上算一份） */
export const projectScope = (name: string) => `project:${normName(name)}`;
export const normName = (name: string) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80);

export type LessonBy = 'lead' | 'secretary' | 'user';

export interface Rule {
  id: string;
  /** 以后怎么做（规则本身） */
  rule: string;
  /** 遇到的问题（为什么有这条） */
  problem?: string;
  /** 第一次记下 / 最近一次被印证（改写也算） */
  createdAt: number;
  at: number;
  /** 被印证（重复写到）的次数 */
  hits: number;
  by: LessonBy;
  /** 最近一次来自哪个事项 */
  taskId?: string;
  taskTitle?: string;
}

/** 一份规则：项目规则（project:名字）或秘书规则（secretary） */
export interface RuleScope {
  key: string;
  /** 给人看的名字（项目原名 / 秘书） */
  name: string;
  rules: Rule[];
}

export interface LessonInput {
  rule: unknown;
  problem?: unknown;
  taskId?: string;
  taskTitle?: string;
  by: LessonBy;
}

/**
 * 每个账号一份的“项目关联”（DATA_DIR/lessons/<账号>.links.json）：
 * - alias：别名 key → 正名 key。同一个产品在几台电脑上的仓库（项目名不同）共用一份规则，读写都按正名那份；
 * - remotes：每个项目名 key 见过的 git 远程地址（归一化后）。两个不同名的项目远程地址一样 → 自动关联；
 * - names：key → 项目原名（正名那份规则被删空后再记时用它的名字）；
 * - removed：用户删掉的规则原文（归一化），系统自动记的（复盘提案、事项沉淀）一模一样的不再加回来；
 * - how：别名是怎么关联上的（auto 远程地址一样自动认的 / manual 用户在界面上关联的 / migrate 部署时的迁移）；老数据没有，按远程地址推断；
 * - unlinked：用户解除过关联的两个项目（"a|b"，key 排序），以后自动关联、迁移都不再把它们并到一起，用户手动关联才清掉。
 */
export type LinkHow = 'auto' | 'manual' | 'migrate';
export interface LinkData {
  alias: Record<string, string>;
  remotes: Record<string, string[]>;
  names: Record<string, string>;
  removed: string[];
  how: Record<string, LinkHow>;
  unlinked: string[];
}

/** 一个关联到某份规则的别名（界面显示用） */
export interface AliasInfo {
  key: string;
  name: string;
  how: LinkHow;
}

/** 一条规则在哪一份里 */
export interface FoundRule {
  key: string;
  /** 那一份给人看的名字（项目原名 / 秘书） */
  name: string;
  rule: Rule;
}

export interface AddResult {
  scope: string;
  /** added 新增 / merged 和已有的合并 / skipped 空的 */
  result: 'added' | 'merged' | 'skipped';
  rule?: Rule;
  /** 满了被挤掉的 */
  evicted?: Rule;
}

const safeId = (acc: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
  return acc;
};

const oneLine = (t: unknown, max: number) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** 排序：印证多的在前，一样多的新的在前 */
const rank = (a: Rule, b: Rule) => b.hits - a.hits || b.at - a.at;

export class LessonStore {
  private dir: string;
  private cache = new Map<string, Record<string, RuleScope>>();
  private linkCache = new Map<string, LinkData>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'lessons');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.json`);
  }

  private load(acc: string): Record<string, RuleScope> {
    let m = this.cache.get(acc);
    if (m) return m;
    try {
      m = JSON.parse(fs.readFileSync(this.file(acc), 'utf8')) as Record<string, RuleScope>;
      if (!m || typeof m !== 'object' || Array.isArray(m)) m = {};
    } catch {
      m = {};
    }
    this.cache.set(acc, m);
    return m;
  }

  private save(acc: string) {
    const f = this.file(acc);
    fs.writeFileSync(f + '.tmp', JSON.stringify(this.load(acc), null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    try {
      fs.chmodSync(f, 0o600);
    } catch {
      /* Windows */
    }
  }

  /** 所有份（项目规则 + 秘书规则） */
  scopes(acc: string): RuleScope[] {
    return Object.values(this.load(acc));
  }

  scope(acc: string, key: string): RuleScope | undefined {
    return this.load(acc)[this.resolve(acc, key)];
  }

  /** 记一条到某一份（项目：scopeKey 用 projectScope(名字)，name 传项目原名；秘书：SECRETARY_SCOPE） */
  add(acc: string, key0: string, name: string, input: LessonInput, now = Date.now()): AddResult {
    const key = this.resolve(acc, key0);
    const rule = oneLine(input.rule, LESSONS.ruleMax);
    if (!rule) return { scope: key, result: 'skipped' };
    // 用户删过的同一句：系统自动记的（复盘提案、事项沉淀）不再加回来；秘书当场记的（用户刚纠正它）照记
    if (input.by !== 'secretary' && this.wasRemoved(acc, rule)) return { scope: key, result: 'skipped' };
    const problem = oneLine(input.problem, LESSONS.problemMax);
    const all = this.load(acc);
    let s = all[key];
    if (!s) {
      if (Object.keys(all).length >= LESSONS.scopesMax) throw new Error('规则份数太多了');
      s = all[key] = { key, name: this.links(acc).names[key] ?? (oneLine(name, 80) || key), rules: [] };
    }
    const from = { by: input.by, ...(input.taskId ? { taskId: input.taskId } : {}), ...(input.taskTitle ? { taskTitle: oneLine(input.taskTitle, 80) } : {}) };
    // 和已有的差不多：合并（印证 +1，用新的说法，问题没写的补上）
    let best: Rule | undefined;
    let bestSim = 0;
    for (const r of s.rules) {
      const sim = Math.max(similarity(r.rule, rule), problem && r.problem ? similarity(`${r.problem}${r.rule}`, `${problem}${rule}`) : 0);
      if (sim > bestSim) (best = r), (bestSim = sim);
    }
    if (best && bestSim >= LESSONS.similar) {
      best.hits++;
      best.at = now;
      best.rule = rule;
      if (problem) best.problem = problem;
      Object.assign(best, from);
      this.save(acc);
      return { scope: key, result: 'merged', rule: best };
    }
    const r: Rule = { id: crypto.randomUUID(), rule, ...(problem ? { problem } : {}), createdAt: now, at: now, hits: 1, ...from };
    s.rules.push(r);
    let evicted: Rule | undefined;
    if (s.rules.length > LESSONS.perScopeMax) {
      // 挤掉印证最少、最久没被印证的（不挤掉刚加的这条）
      const victim = [...s.rules].filter((x) => x !== r).sort((a, b) => a.hits - b.hits || a.at - b.at)[0];
      s.rules = s.rules.filter((x) => x !== victim);
      evicted = victim;
    }
    this.save(acc);
    return { scope: key, result: 'added', rule: r, ...(evicted ? { evicted } : {}) };
  }

  /** 删一条（你在界面上删的；以后的复盘提案也用它） */
  remove(acc: string, key0: string, id: string): boolean {
    const key = this.resolve(acc, key0);
    const s = this.load(acc)[key];
    if (!s) return false;
    const n = s.rules.length;
    s.rules = s.rules.filter((r) => r.id !== id);
    if (s.rules.length === n) return false;
    if (!s.rules.length) delete this.load(acc)[key];
    this.save(acc);
    return true;
  }

  /** 带给 AI 的规则文字（一行一条，印证多的、新的在前，最多 max 字）；没有就是空字符串 */
  text(acc: string, key: string, max = LESSONS.injectMax, opts: { ids?: boolean } = {}): string {
    const s = this.load(acc)[this.resolve(acc, key)];
    return s ? rulesText(s.rules, max, opts) : '';
  }

  /** 项目规则文字（按项目名；关联过的项目读同一份） */
  projectText(acc: string, projectName: string, max = LESSONS.injectMax): string {
    return this.text(acc, projectScope(projectName), max);
  }

  // ---------- 项目关联（同一个产品在几台电脑上的仓库共用一份规则） ----------

  private linkFile(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.links.json`);
  }

  private links(acc: string): LinkData {
    let l = this.linkCache.get(acc);
    if (l) return l;
    let raw: Partial<LinkData> = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.linkFile(acc), 'utf8')) as Partial<LinkData>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
    } catch {
      raw = {};
    }
    l = {
      alias: raw.alias && typeof raw.alias === 'object' ? raw.alias : {},
      remotes: raw.remotes && typeof raw.remotes === 'object' ? raw.remotes : {},
      names: raw.names && typeof raw.names === 'object' ? raw.names : {},
      removed: Array.isArray(raw.removed) ? raw.removed : [],
      how: raw.how && typeof raw.how === 'object' ? raw.how : {},
      unlinked: Array.isArray(raw.unlinked) ? raw.unlinked : [],
    };
    this.linkCache.set(acc, l);
    return l;
  }

  private saveLinks(acc: string) {
    const f = this.linkFile(acc);
    fs.writeFileSync(f + '.tmp', JSON.stringify(this.links(acc), null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
  }

  /** key 的正名（没关联过就是它自己） */
  resolve(acc: string, key: string): string {
    const a = this.links(acc).alias;
    let k = key;
    for (let i = 0; i < 5 && a[k] && a[k] !== k; i++) k = a[k];
    return k;
  }

  /** 关联到这一份的其他项目名（给人看：“errand（另一台电脑上叫 Remote Claude）”） */
  aliasNames(acc: string, key: string): string[] {
    const k = this.resolve(acc, key);
    const l = this.links(acc);
    return Object.keys(l.alias)
      .filter((x) => x !== k && this.resolve(acc, x) === k)
      .map((x) => l.names[x] ?? x.replace(/^project:/, ''));
  }

  /**
   * 把 from 那份关联到 to 那份（以后两边读写同一份）：from 的规则搬进 to（一字不差的合并计数，其余照搬，不挤掉任何一条），
   * 然后删掉 from 那份。已经是同一份的不做事。返回搬过去几条。
   */
  link(acc: string, from: { key: string; name: string }, to: { key: string; name: string }, how: LinkHow = 'manual'): { moved: number; linked: boolean } {
    const fk = this.resolve(acc, from.key);
    const tk = this.resolve(acc, to.key);
    const l = this.links(acc);
    if (how === 'manual') l.unlinked = l.unlinked.filter((p) => !this.pairHits(p, [from.key, fk], [to.key, tk]));
    l.names[from.key] ??= oneLine(from.name, 80);
    l.names[to.key] ??= oneLine(to.name, 80);
    if (fk === tk) {
      this.saveLinks(acc);
      return { moved: 0, linked: false };
    }
    const all = this.load(acc);
    const src = all[fk];
    let moved = 0;
    if (src?.rules.length) {
      const dst = (all[tk] ??= { key: tk, name: l.names[tk] ?? oneLine(to.name, 80), rules: [] });
      for (const r of src.rules) {
        const same = dst.rules.find((x) => x.rule === r.rule);
        if (same) {
          same.hits += r.hits;
          same.at = Math.max(same.at, r.at);
          same.createdAt = Math.min(same.createdAt, r.createdAt);
          if (!same.problem && r.problem) same.problem = r.problem;
        } else dst.rules.push(r);
        moved++;
      }
    }
    delete all[fk];
    // 指向 from 的别名都改指 to
    for (const [k, v] of Object.entries(l.alias)) if (this.resolve(acc, v) === fk || v === fk) l.alias[k] = tk;
    l.alias[fk] = tk;
    l.how[fk] = how;
    if (from.key !== fk) (l.alias[from.key] = tk), (l.how[from.key] = how);
    this.save(acc);
    this.saveLinks(acc);
    return { moved, linked: true };
  }

  /**
   * 电脑上报的项目（带 git 远程地址的）：记下“项目名 → 远程地址”；另一个名字不同的项目远程地址一样，就自动关联成一份。
   * 正名取规则多的那份（一样多取先见过的）。没有远程地址（老版电脑端、不是 git、没有 origin）的不关联。返回这次新关联的。
   */
  noteProjects(acc: string, projects: { name: string; remote?: unknown; chat?: boolean }[]): { from: string; to: string; moved: number }[] {
    const l = this.links(acc);
    const out: { from: string; to: string; moved: number }[] = [];
    let dirty = false;
    for (const p of projects) {
      if (p.chat || !p.name) continue;
      const rem = normRemote(p.remote);
      if (!rem) continue;
      const key = projectScope(p.name);
      if (!l.names[key]) (l.names[key] = oneLine(p.name, 80)), (dirty = true);
      const seen = (l.remotes[key] ??= []);
      if (!seen.includes(rem)) seen.push(rem), (dirty = true);
      if (seen.length > 5) seen.splice(0, seen.length - 5);
      const mine = this.resolve(acc, key);
      const other = Object.keys(l.remotes).find(
        (k) => k !== key && l.remotes[k].includes(rem) && this.resolve(acc, k) !== mine && !this.isUnlinked(acc, key, k),
      );
      if (!other) continue;
      const theirs = this.resolve(acc, other);
      const n = (k: string) => this.load(acc)[k]?.rules.length ?? 0;
      // 正名：规则多的；一样多时先见过的（other）
      const [f, t] = n(mine) > n(theirs) ? [theirs, mine] : [mine, theirs];
      const r = this.link(acc, { key: f, name: l.names[f] ?? f }, { key: t, name: l.names[t] ?? t }, 'auto');
      if (r.linked) out.push({ from: l.names[f] ?? f, to: l.names[t] ?? t, moved: r.moved });
      dirty = false; // link 已经存过
    }
    if (dirty) this.saveLinks(acc);
    return out;
  }

  /** 关联到这一份的别名，带“怎么关联上的”（老数据没记：两边见过同一个远程地址算自动，否则算手动） */
  aliasInfo(acc: string, key: string): AliasInfo[] {
    const k = this.resolve(acc, key);
    const l = this.links(acc);
    const mine = new Set([k, ...Object.keys(l.alias).filter((x) => this.resolve(acc, x) === k)].flatMap((x) => l.remotes[x] ?? []));
    return Object.keys(l.alias)
      .filter((x) => x !== k && this.resolve(acc, x) === k)
      .map((x) => ({
        key: x,
        name: l.names[x] ?? x.replace(/^project:/, ''),
        how: l.how[x] ?? ((l.remotes[x] ?? []).some((r) => mine.has(r) && (l.remotes[k] ?? []).includes(r)) ? 'auto' : 'manual'),
      }));
  }

  /** 这一份（正名）见过的 git 远程地址 */
  remotesOf(acc: string, key: string): string[] {
    const k = this.resolve(acc, key);
    const l = this.links(acc);
    return [...new Set([k, ...Object.keys(l.alias).filter((x) => this.resolve(acc, x) === k)].flatMap((x) => l.remotes[x] ?? []))];
  }

  /** 项目名 → 原名（见过的） */
  nameOf(acc: string, key: string): string | undefined {
    return this.links(acc).names[key];
  }

  private pairHits(p: string, as: string[], bs: string[]): boolean {
    return as.some((a) => bs.some((b) => p === [a, b].sort().join('|')));
  }

  /** 用户解除过这两个项目的关联 */
  isUnlinked(acc: string, a: string, b: string): boolean {
    const l = this.links(acc);
    const as = [a, this.resolve(acc, a)];
    const bs = [b, this.resolve(acc, b)];
    return l.unlinked.some((p) => this.pairHits(p, as, bs));
  }

  /**
   * 解除关联：别名 key 以后自己一份规则（从空的开始；已经并进去的规则留在正名那份，分不回来）。
   * 记下这一对，自动关联（远程地址一样）和迁移都不再把它们并回去。返回原来并在哪一份。
   */
  unlink(acc: string, key: string): { from: string; to: string } {
    const l = this.links(acc);
    const tk = this.resolve(acc, key);
    if (tk === key || !l.alias[key]) throw new Error('这个项目没有关联到别的项目');
    // 指向它的别名（只经过它的）跟着它走：直接指到正名
    for (const [k, v] of Object.entries(l.alias)) if (v === key) l.alias[k] = tk;
    delete l.alias[key];
    delete l.how[key];
    const pair = [key, tk].sort().join('|');
    if (!l.unlinked.includes(pair)) l.unlinked.push(pair);
    if (l.unlinked.length > 200) l.unlinked.splice(0, l.unlinked.length - 200);
    this.saveLinks(acc);
    return { from: l.names[key] ?? key, to: l.names[tk] ?? tk };
  }

  /** 把删掉的一条放回去（撤销删除）：放回原来那份（关联过就放进正名那份），并从“用户删过的”里拿掉 */
  restore(acc: string, f: FoundRule): FoundRule {
    const all = this.load(acc);
    const key = this.resolve(acc, f.key);
    const s = (all[key] ??= { key, name: this.links(acc).names[key] ?? f.name, rules: [] });
    if (!s.rules.some((r) => r.id === f.rule.id)) s.rules.push(f.rule);
    const l = this.links(acc);
    const t = oneLine(f.rule.rule, LESSONS.ruleMax);
    l.removed = l.removed.filter((x) => x !== t);
    this.save(acc);
    this.saveLinks(acc);
    return { key, name: s.name, rule: f.rule };
  }

  // ---------- 按 id 找 / 删 / 改（秘书工具、界面） ----------

  /** 按 id 找一条（写全的或者前 8 位都行；前缀对上不止一条时报错） */
  find(acc: string, id: string): FoundRule | undefined {
    const q = String(id ?? '').trim().replace(/^\[?r:/, '').replace(/\]$/, '').toLowerCase();
    if (q.length < 6) return undefined;
    const hit: FoundRule[] = [];
    for (const s of this.scopes(acc)) for (const r of s.rules) if (r.id.toLowerCase() === q || r.id.toLowerCase().startsWith(q)) hit.push({ key: s.key, name: s.name, rule: r });
    if (hit.length > 1) throw new Error(`id ${q} 对上了 ${hit.length} 条，写长一点`);
    return hit[0];
  }

  /** 删一条（按 id）：记下原文，系统自动记的一模一样的不再加回来。返回删掉的 */
  removeById(acc: string, id: string): FoundRule {
    const f = this.find(acc, id);
    if (!f) throw new Error('这条规则找不到了（可能已经删了）：写输入里 [r:…] 的 r: 后面那段');
    this.remove(acc, f.key, f.rule.id);
    const l = this.links(acc);
    const t = oneLine(f.rule.rule, LESSONS.ruleMax);
    if (!l.removed.includes(t)) l.removed.push(t);
    if (l.removed.length > 200) l.removed.splice(0, l.removed.length - 200);
    this.saveLinks(acc);
    return f;
  }

  /** 改写一条（按 id）：rule 必填，problem 不写就不改 */
  update(acc: string, id: string, edit: { rule: unknown; problem?: unknown }, now = Date.now()): FoundRule {
    const f = this.find(acc, id);
    if (!f) throw new Error('这条规则找不到了（可能已经删了）：写输入里 [r:…] 的 r: 后面那段');
    const rule = oneLine(edit.rule, LESSONS.ruleMax + 1);
    if (!rule) throw new Error('rule 不能为空：写改成的一句话');
    if (rule.length > LESSONS.ruleMax) throw new Error(`rule 最多 ${LESSONS.ruleMax} 字`);
    f.rule.rule = rule;
    if (edit.problem != null) {
      const p = oneLine(edit.problem, LESSONS.problemMax);
      if (p) f.rule.problem = p;
      else delete f.rule.problem;
    }
    f.rule.at = now;
    f.rule.by = 'user';
    this.save(acc);
    return f;
  }

  /** 原文被用户删过（一字不差） */
  wasRemoved(acc: string, rule: string): boolean {
    return this.links(acc).removed.includes(oneLine(rule, LESSONS.ruleMax));
  }

  /** 有数据的账号（迁移用） */
  accounts(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => /^[A-Za-z0-9_-]{1,80}\.json$/.test(f))
        .map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  }
}

/** 规则在输入里的短 id（秘书删改时写它） */
export const shortId = (r: Pick<Rule, 'id'>) => r.id.slice(0, 8);

/**
 * 规则列表 → 带给 AI 的文字（一行一条，印证多的、新的在前，最多 max 字）。
 * 放不下时先把排在后面的“起因”省掉、只留规则本身；还放不下的不悄悄丢：最后写一句还有几条没带上。
 * ids：每条前面带 [r:短 id]（秘书能删改的那一轮）。
 */
export function rulesText(rules: Rule[], max = LESSONS.injectMax, opts: { ids?: boolean } = {}): string {
  const sorted = [...rules].sort(rank);
  const head = (r: Rule) => `- ${opts.ids ? `[r:${shortId(r)}] ` : ''}${r.rule}`;
  const tail = (r: Rule) => `${r.hits > 1 ? `〔印证 ${r.hits} 次〕` : ''}`;
  const full = sorted.map((r) => `${head(r)}${r.problem ? `（起因：${r.problem}）` : ''}${tail(r)}`);
  const short = sorted.map((r) => `${head(r)}${tail(r)}`);
  const size = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0);
  // 从后往前把起因省掉，直到放得下
  const lines = [...full];
  for (let i = lines.length - 1; i >= 0 && size(lines) > max; i--) lines[i] = short[i];
  const out: string[] = [];
  let len = 0;
  for (let i = 0; i < lines.length; i++) {
    const more = `（还有 ${lines.length - i} 条放不下，没带上）`;
    const reserve = i < lines.length - 1 ? more.length + 1 : 0;
    if (len + lines[i].length + 1 + reserve > max && out.length) {
      out.push(more);
      break;
    }
    out.push(lines[i]);
    len += lines[i].length + 1;
  }
  return out.join('\n');
}
