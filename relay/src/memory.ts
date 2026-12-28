// 总管的长期记忆：每个账号一份 Markdown，存在 DATA_DIR/memory/<账号 id>.json（只有 relay 进程能读，0600）。
// 写入途径：你在设置里编辑、你发消息的那一轮总管用 remember 追加、整理那一轮用 submit_memory 提交新版本、你恢复到某个版本。
// 每次改动都存一个版本，保留最近 10 个，设置页可以对比、一键恢复。
import { migrate, defaults, choices, basics, insert, trackEdits, hasFileTriage, type Layers } from './rulelayers';
import {
  autonomyMeta,
  cleanAutonomy,
  DEFAULT_AUTONOMY_PRESET,
  isAutonomyCap,
  isAutonomyMode,
  isAutonomyPreset,
  type AutonomyConfig,
} from './autonomy';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { MemoryBy, MemoryInfo, PrefItem } from '../../shared/protocol';
import type { PrefMeta } from './prefs';
import { ruleItems, where } from './ruleedit';

/** 每轮带给总管的上限（字），超出的部分不带，并提示整理 */
export const MEMORY_LIMIT = 20000;
/** 能存的上限（字） */
export const MEMORY_MAX = 20000;
/** 保留的版本数 */
export const MEMORY_VERSIONS = 10;
/** 你连续手动改规矩时，多久之内的并成一个版本 */
export const USER_MERGE_MS = 10 * 60_000;
/** 秘书记下的条目的标记（设置页高亮出来，整理时保留，不能当成你自己写的规则） */
export const SUP_TAG = '（Awen 记）';
/** 改名前用的标记：旧记忆里还有，一样认 */
export const OLD_SUP_TAGS = ['（秘书记）', '（总管记）'];
/** 你删掉 / 改掉的条目记多久、最多几条（回看习惯、夜里整理时不加回来） */
export const REMOVED_KEEP_MS = 30 * 86400_000;
const REMOVED_MAX = 100;
/** 手动整理的最短间隔 */
export const MANUAL_CONSOLIDATE_MS = 10 * 60_000;

interface Version {
  id: string;
  at: number;
  by: MemoryBy;
  text: string;
}

export interface RemovedRule { at: number; section: string; text: string }

interface MemoryFile {
  layers?: Layers;
  text: string;
  updatedAt?: number;
  by?: MemoryBy;
  /** 新的在前；第一个就是现在的内容 */
  versions: Version[];
  consolidatedAt?: number;
  /** 上次整理之后记忆有改动（你编辑、总管记下、恢复），或者你在聊天里说了“记住” */
  dirty?: boolean;
  /** 上次自动整理是哪一天（账号时区的 YYYY-MM-DD），一天最多一次 */
  autoDay?: string;
  /** 最新那个版本是哪一轮改的：同一轮接着改的并进去，撤销时一次撤完 */
  batch?: string;
  /** 上次手动整理的时间（最多 10 分钟一次） */
  manualAt?: number;
  /** 秘书记得的偏好与约定（一条一句话，见 prefs.ts） */
  prefs?: PrefItem[];
  /** 提炼偏好的进度 */
  prefMeta?: PrefMeta;
  /** 你最近删掉 / 改掉的条目原文（不带日期） */
  removed?: RemovedRule[];
}

const safeId = (acc: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
  return acc;
};

/** 统一换行、去掉控制字符和首尾空白 */
export function cleanMemoryText(t: unknown): string {
  return String(t ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
}

export class MemoryStore {
  private dir: string;
  private cache = new Map<string, MemoryFile>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'memory');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(acc: string) {
    return path.join(this.dir, `${safeId(acc)}.json`);
  }

  private load(acc: string): MemoryFile {
    let m = this.cache.get(acc);
    if (m) return m;
    const f = this.file(acc);
    try {
      m = JSON.parse(fs.readFileSync(f, 'utf8')) as MemoryFile;
      if (typeof m.text !== 'string' || !Array.isArray(m.versions)) throw new Error('bad');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      m = { text: '', versions: [] };
    }
    this.cache.set(acc, m);
    return m;
  }

  private save(acc: string, m: MemoryFile) {
    const f = this.file(acc);
    fs.writeFileSync(f + '.tmp', JSON.stringify(m, null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    fs.chmodSync(f, 0o600);
  }

  initialize(acc: string, flags: boolean[]) {
    const m = this.load(acc);
    const plan = migrate(m.text, m.versions, flags, m.layers);
    if (plan.doc.length > MEMORY_MAX) {
      // 保留旧正文且不影响其他账号启动，超长升级留给用户手动采用。
      plan.doc=m.text;
      for (const [id,e] of Object.entries(plan.layers.entries)) {
        if(e.state==='follow' && e.original!==m.layers?.entries[id]?.original) e.state='available';
      }
    }
    if (JSON.stringify(plan.layers) === JSON.stringify(m.layers) && plan.doc === m.text) return;
    if (plan.layers.legacy) {
      const backup = this.file(acc) + '.pre-layers';
      if (!fs.existsSync(backup)) fs.writeFileSync(backup, JSON.stringify(m), {mode:0o600,flag:'wx'});
    }
    this.commitLayers(acc,plan.doc,plan.layers,'restore');
  }

  private commitLayers(acc:string,doc:string,layers:Layers,by:MemoryBy) {
    const m=this.load(acc);
    const saved=structuredClone(m);
    m.layers=layers;
    try {
      if (!this.set(acc,doc,by,{byUser:by==='user'})) this.save(acc,m);
    } catch (e) { this.cache.set(acc,saved); throw e; }
  }

  layerInfo(acc:string) {
    const m=this.load(acc);
    const version=crypto.createHash('sha256').update(JSON.stringify([m.text,m.layers])).digest('hex');
    return {...this.info(acc),version,layers:m.layers,defaults,choices,basics,autonomy:this.autonomy(acc),autonomyMeta:autonomyMeta()};
  }

  autonomy(acc: string): AutonomyConfig {
    const m = this.load(acc);
    return cleanAutonomy(m.layers?.autonomy ?? { preset: DEFAULT_AUTONOMY_PRESET });
  }

  checkVersion(acc:string,version:unknown) {
    if (version!==this.layerInfo(acc).version) throw Error('规矩已在别处更新，请重新打开后再改');
  }

  layerAction(acc:string,action:string,id:string) {
    const m=this.load(acc);
    const l=structuredClone(m.layers ?? { legacy: false, setup: true, entries: {}, archived: [] });
    let doc=m.text;
    if(action==='finish') l.setup=true;
    else if(action==='timeout'||action==='unlimited') l.timeout=action==='timeout';
    else if(action==='autonomy_preset') {
      if(!isAutonomyPreset(id)) throw Error('未知授权档位');
      l.autonomy = { preset: id };
    } else if(action==='autonomy_cap') {
      const [cap, mode] = String(id ?? '').split(':');
      if(!isAutonomyCap(cap)) throw Error('未知授权能力');
      const cur = cleanAutonomy(l.autonomy);
      const overrides = { ...(cur.overrides ?? {}) };
      if(mode==='default' || !mode) delete overrides[cap];
      else if(isAutonomyMode(mode)) overrides[cap] = mode;
      else throw Error('未知授权模式');
      l.autonomy = cleanAutonomy({ preset: cur.preset, overrides });
    }
    else if(action==='choose'&&Object.hasOwn(choices,id)) doc=insert(doc,choices[id]);
    else if(Object.hasOwn(defaults,id)&&Object.hasOwn(l.entries,id)) {
      const e=l.entries[id];
      if(action==='decline'&&e.state==='available') e.state='declined';
      else if(action==='follow') {
        doc=insert(doc,defaults[id]);
        e.state='follow';e.original=defaults[id];
      } else throw Error('无效操作');
    } else throw Error('未知条目');
    this.commitLayers(acc,doc,l,'user');
  }

  selfInboxAuto(acc:string) {
    const m=this.load(acc);
    return m.text.split('\n').includes('- '+choices['7A']);
  }

  /** 你转来的聊天记录、文件，规矩里让不让直接分发 */
  fileTriage(acc:string) { return hasFileTriage(this.load(acc).text); }

  idleTimeout(acc:string) { return !!this.load(acc).layers?.timeout; }

  text(acc: string): string {
    return this.load(acc).text;
  }

  info(acc: string): MemoryInfo {
    const m = this.load(acc);
    return {
      text: m.text,
      updatedAt: m.updatedAt,
      by: m.by,
      limit: MEMORY_LIMIT,
      max: MEMORY_MAX,
      versions: m.versions.map((v) => ({ id: v.id, at: v.at, by: v.by, size: v.text.length })),
      consolidatedAt: m.consolidatedAt,
      dirty: !!m.dirty,
    };
  }

  version(acc: string, id: string): string {
    const v = this.load(acc).versions.find((x) => x.id === String(id));
    if (!v) throw new Error('这个版本不存在');
    return v.text;
  }

  /** 存一份新内容（和现在一样就不存）。返回是否有改动。byUser：这次改动是你的意思（少掉的条目记下来，之后不自动加回） */
  set(acc: string, raw: unknown, by: MemoryBy, o: { byUser?: boolean; /** Awen 的哪一轮：同一轮改的几条算一个版本 */ batch?: string } = {}): boolean {
    const text = cleanMemoryText(raw);
    if (text.length > MEMORY_MAX) throw new Error(`记忆太长了（${text.length} 字），最多 ${MEMORY_MAX} 字`);
    const m = this.load(acc);
    const now = Date.now();
    if (text === m.text) {
      if (by === 'consolidate') {
        // 整理后没变：也算整理过了
        m.consolidatedAt = now;
        m.dirty = false;
        this.save(acc, m);
      }
      return false;
    }
    // 第一次保存时，把原来的内容（可能是空的）也记成一个版本，方便撤销
    if (!m.versions.length && m.text) m.versions.unshift({ id: crypto.randomUUID(), at: m.updatedAt ?? now, by: m.by ?? 'user', text: m.text });
    if (m.layers) trackEdits(m.layers,text);
    this.trackRemoved(m, text, o.byUser ?? (by === 'user' || by === 'restore'), now);
    m.text = text;
    m.updatedAt = now;
    m.by = by;
    // 你一条一条地改（设置页每改一条存一次）：10 分钟内接着改的并进同一个版本，免得几下就把 10 个版本挤满
    const top = m.versions[0];
    if (by === 'user' && top?.by === 'user' && now - top.at < USER_MERGE_MS && m.versions.length > 1) {
      Object.assign(top, { id: crypto.randomUUID(), text, at: now }); // 换个 id：前端按 id 缓存了版本内容
    } else if (o.batch && o.batch === m.batch && m.versions.length > 1) Object.assign(top, { id: crypto.randomUUID(), text, at: now });
    else m.versions.unshift({ id: crypto.randomUUID(), at: now, by, text });
    m.batch = o.batch;
    m.versions.length = Math.min(m.versions.length, MEMORY_VERSIONS);
    if (by === 'consolidate') {
      m.consolidatedAt = now;
      m.dirty = false;
    } else if (by !== 'restore') m.dirty = true; // 恢复（多半是撤销整理）不会让夜里再整理一遍
    this.save(acc, m);
    return true;
  }

  private trackRemoved(m: MemoryFile, next: string, byUser: boolean, now: number) {
    // 按“节 + 正文”记：两节里有一样的，只删其中一条也算删了
    const rows = (doc: string) => new Map(ruleItems(doc).map((x) => [where(x) + '\n' + x.text, { section: where(x), text: x.text }]));
    const have = rows(next);
    const gone = byUser ? [...rows(m.text)].filter(([k]) => !have.has(k)) : [];
    const again = new Set(gone.map(([k]) => k));
    // 又写回来的（撤销、你重新说了）就不算删掉的了
    const old = (m.removed ?? []).filter((r) => { const k = r.section + '\n' + r.text; return now - r.at < REMOVED_KEEP_MS && !have.has(k) && !again.has(k); });
    m.removed = [...old, ...gone.map(([, r]) => ({ at: now, ...r }))].slice(-REMOVED_MAX);
  }

  /** 你最近删掉 / 改掉的条目（那一节里已经没有了） */
  removed(acc: string): RemovedRule[] {
    return (this.load(acc).removed ?? []).filter((r) => Date.now() - r.at < REMOVED_KEEP_MS);
  }

  restore(acc: string, id: string): boolean {
    return this.set(acc, this.version(acc, id), 'restore');
  }

  /**
   * 总管记下一条：追加到对应的段落（“## 关于你”“## 项目：X”“## 其他”），没有这个段落就新建。
   * section：关于你 / 其他 / 项目名（会变成“项目：项目名”）
   */
  remember(acc: string, sectionRaw: unknown, textRaw: unknown): { section: string; size: number } {
    const item = cleanMemoryText(textRaw).replace(/\s*\n\s*/g, ' ');
    if (!item) throw new Error('text 不能为空');
    if (item.length > 500) throw new Error('一条记忆最多 500 字，写简短一些');
    let section = cleanMemoryText(sectionRaw).replace(/[#\n]/g, '').trim().slice(0, 40) || '其他';
    if (/^(关于你|用户|你)$/.test(section)) section = '关于你';
    else if (/^(其他|其它|other)$/i.test(section)) section = '其他';
    else if (!/^项目[：:]/.test(section)) section = `项目：${section}`;
    else section = section.replace(/^项目[：:]\s*/, '项目：');
    const m = this.load(acc);
    const lines = m.text ? m.text.split('\n') : [];
    const bare = (l: string) => l.replace(/^\s*[-*]\s*/, '').replace(SUP_TAG, '').replace(OLD_SUP_TAGS[0], '').replace(OLD_SUP_TAGS[1], '').trim();
    if (lines.some((l) => bare(l) === item)) return { section, size: m.text.length }; // 已经记过了
    const head = lines.findIndex((l) => l.trim() === `## ${section}`);
    if (head < 0) {
      if (lines.length && lines[lines.length - 1].trim()) lines.push('');
      lines.push(`## ${section}`, `- ${SUP_TAG}${item}`);
    } else {
      // 段落的最后一行（下一个标题之前，跳过结尾的空行）
      let end = head + 1;
      while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
      let at = end;
      while (at > head + 1 && !lines[at - 1].trim()) at--;
      lines.splice(at, 0, `- ${SUP_TAG}${item}`);
    }
    this.set(acc, lines.join('\n'), 'supervisor');
    return { section, size: this.load(acc).text.length };
  }

  /** 手动整理：10 分钟内只能一次，上次整理之后没有新内容就不用整理 */
  manualConsolidate(acc: string) {
    const m = this.load(acc);
    if (!m.dirty) throw new Error('上次整理之后没有新内容，不用整理');
    const wait = (m.manualAt ?? 0) + MANUAL_CONSOLIDATE_MS - Date.now();
    if (wait > 0) throw new Error(`刚整理过，${Math.ceil(wait / 60000)} 分钟后再试`);
    m.manualAt = Date.now();
    this.save(acc, m);
  }

  /** 你在聊天里说了“记住”：夜里整理时把这些话也带上 */
  markDirty(acc: string) {
    const m = this.load(acc);
    if (m.dirty) return;
    m.dirty = true;
    this.save(acc, m);
  }

  /** 该自动整理了吗：有新内容、今天（账号时区）还没整理过、已经过了整理时间 */
  dueForAuto(acc: string, day: string): boolean {
    const m = this.load(acc);
    return !!m.dirty && m.autoDay !== day;
  }

  /** 记下今天自动整理过了（不管成没成功，一天只试一次） */
  markAuto(acc: string, day: string) {
    const m = this.load(acc);
    m.autoDay = day;
    this.save(acc, m);
  }

  /** 偏好与约定（只读用；要改用 editPrefs） */
  prefs(acc: string): PrefItem[] {
    return this.load(acc).prefs ?? [];
  }

  prefMeta(acc: string): PrefMeta {
    return this.load(acc).prefMeta ?? {};
  }

  /** 改偏好（fn 就地改 list / meta），改完存盘。fn 抛错就不存 */
  editPrefs<T>(acc: string, fn: (list: PrefItem[], meta: PrefMeta) => T): T {
    const m = this.load(acc);
    const list = structuredClone(m.prefs ?? []);
    const meta = { ...(m.prefMeta ?? {}) };
    const r = fn(list, meta);
    m.prefs = list;
    m.prefMeta = meta;
    this.save(acc, m);
    return r;
  }

  /** 有记忆文件的账号（自动整理时逐个检查） */
  accounts(): string[] {
    try {
      return fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  }
}
