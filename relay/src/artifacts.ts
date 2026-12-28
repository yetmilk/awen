// 交互稿（设计讨论用的可点原型，单文件 HTML）：按事项存在 relay，各设备从 relay 取，原电脑关机也能看。
// - 一份稿 = 事项（不属于事项的：工人会话）+ 标题；同标题再交就是新版本 v1、v2…；版本只增不改；
// - 内容和上一版一模一样的不算新版本；
// - 保留：和成品图片一样，事项关闭后 30 天删，一直开着的最多留 180 天；总量超了先删最旧的稿；
// - 看稿链接：/api/artifact/<id>/<版本>?s=<过期时间>.<签名>，只对这一版、24 小时有效，不带登录令牌；
//   发出去的页面带沙箱 CSP（见 server.ts 的 ARTIFACT_CSP），读不到 Awen 的登录信息、连不了外网。
import { REPORT_HTML_MAX } from '../../shared/chatfiles';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { batchFor, cleanTo, ontoGuide, ontoLatest, ontoLine, versionsOf, type NoteTo } from './notesonto'; // 标在旧版上的意见对应到最新一版

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const ARTIFACT_LIMITS = {
  /** 一版最大 */
  htmlMax: REPORT_HTML_MAX,
  /** 一份稿最多几版（再多就不收，提醒工人换标题） */
  versionsMax: 50,
  /** 全部稿子总大小，超了先删最旧的稿 */
  totalMax: num('ARTIFACT_TOTAL_MAX', 500 * 1024 * 1024),
  keepAfterCloseMs: 30 * 86400_000,
  keepMaxMs: 180 * 86400_000,
  linkMs: 24 * 3600_000,
  /** 看稿链接的过期时间按这个粒度取整：几小时内同一版拿到的链接一模一样，浏览器缓存才用得上（缩略图下载过，点开预览器不再下载） */
  linkStepMs: 6 * 3600_000,
};

export interface ArtifactVersion {
  v: number;
  at: number;
  size: number;
  hash: string;
  /** 交这一版的工人会话 */
  sessionId: string;
  /** 工人写的一句说明 */
  caption?: string;
  /** 工作目录里的文件名（只用来显示） */
  name?: string;
  /** 稿子声明的画布：desktop = 电脑端宽屏稿（预览按 1280 宽画）；不写 = 手机竖屏稿（见 htmlViewport） */
  viewport?: 'desktop';
}

export type ArtifactDocKind = 'draft' | 'page';

export interface ArtifactRec {
  id: string;
  acc: string;
  taskId?: string;
  /** 不属于事项时按这个会话归 */
  sessionId: string;
  title: string;
  at: number;
  versions: ArtifactVersion[];
  /** 用户发过的标注意见（每批一个文件，见 addNotes） */
  notes?: string[];
  /** page = 清单 / 报告 / 媒体索引类普通网页附件（只作查看，不触发定稿和“按这版实现”）；省略 = 交互设计稿 */
  docKind?: 'page';
}

/** 标题比较用：去掉首尾空白、合并空白、不分大小写 */
export const titleKey = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();

/** 从 HTML 里取 <title>（没有就空） */
export function htmlTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.slice(0, 20000));
  return (m?.[1] ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * 稿子是按哪种屏幕画的（预览器默认按这个宽度显示、缩略图也按它缩）：
 * - <meta name="errand-viewport" content="desktop">（推荐写法；content="phone" 是手机竖屏）；
 * - 没写这个、但 <meta name="viewport" content="width=1280"> 这样写死了 ≥ 900 的宽度，也算电脑端；
 * - 都没有：手机竖屏（以前的稿全是这样）。
 */
export function htmlViewport(html: string): 'desktop' | 'phone' {
  const head = html.slice(0, 20000);
  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((x) => x != null) ?? '';
  for (const m of metas) {
    if (attr(m, 'name').toLowerCase() !== 'errand-viewport') continue;
    return /^\s*(desktop|pc|电脑|桌面)/i.test(attr(m, 'content')) ? 'desktop' : 'phone';
  }
  for (const m of metas) {
    if (attr(m, 'name').toLowerCase() !== 'viewport') continue;
    const w = /(?:^|[,;\s])width\s*=\s*(\d+)/i.exec(attr(m, 'content'));
    if (w && Number(w[1]) >= 900) return 'desktop';
  }
  return 'phone';
}

const EXPLICIT_DRAFT_RE = /交互稿|原型|设计稿|线框|样稿|概念稿|视觉稿|界面稿|改版方案|草图|prototype|mockup|wireframe|ui[-_\s]?draft/i;
const REPORT_TEXT_RE = /清单|目录|索引|汇总|总览|报告|简报|周报|月报|日报|对比表|对比报告|对比清单|对比页|对比合集|合集|验收表|验收清单|验收报告|验收页|检查表|检查结果|巡检|评测|跑分|覆盖率|诊断|排查|日志|台账|统计表|画廊|图集|视频集|视频列表|文件列表|附件列表|manifest|catalog|checklist|report|summary|digest|gallery|benchmark|audit|coverage|video[-_\s]?list|file[-_\s]?list|media[-_\s]?index/i;
const REPORT_FILE_RE = /(?:^|[-_.])(report|summary|manifest|catalog|checklist|gallery|videos|video[-_]?list|file[-_]?list|media|audit|benchmark|coverage|digest|log|qa[-_]?report|test[-_]?report)(?:[-_.]|\.html?$)/i;
const MEDIA_INDEX_HTML_RE = /<video\b|\b(?:href|src)\s*=\s*["'][^"']*\.(?:mp4|mov|webm|m4v|avi|mkv)(?:[?#][^"']*)?["']/i;
const MEDIA_NAME_RE = /\b[\w.-]+\.(?:mp4|mov|webm|m4v|avi|mkv)\b/gi;

function htmlMeta(html: string, metaName: string): string {
  const head = html.slice(0, 20000);
  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((x) => x != null) ?? '';
  for (const m of metas) {
    if (attr(m, 'name').toLowerCase() === metaName) return attr(m, 'content');
  }
  return '';
}

/** 仅按元信息（标题 / 说明 / 文件名 / 是否同轮附带视频）判断是不是普通清单/报告类 HTML */
export function isNonDraftHtmlMeta(o: { title?: string; name?: string; caption?: string; companionVideo?: boolean }): boolean {
  const titleCap = [o.title, o.caption].filter(Boolean).join(' ');
  if (EXPLICIT_DRAFT_RE.test(titleCap)) return false;
  const baseName = (o.name ?? '').split(/[\\/]/).pop() ?? '';
  if (REPORT_TEXT_RE.test(titleCap) || REPORT_FILE_RE.test(baseName)) return true;
  if (o.companionVideo) return true;
  return false;
}

/**
 * 区分真正的交互设计稿（draft）和清单 / 报告 / 视频索引类普通 HTML 附件（page）：
 * - 显式声明 <meta name="errand-kind" content="report|page|list|draft|..."> 优先；
 * - 标题 / 说明明确写了交互稿、原型、设计稿、方案样稿等 → draft；
 * - 编译自 React/TSX 交互稿（generator=errand-tsx）→ draft；
 * - 标题 / 说明 / 文件名 / <h1> 含清单、报告、索引、汇总、对比表、视频列表等，或正文含 <video>/视频文件链接，或与视频同批交付且未显式标为设计稿 → page。
 */
export function htmlKind(o: { html?: string; title?: string; name?: string; caption?: string; companionVideo?: boolean }): ArtifactDocKind {
  const html = o.html ?? '';
  if (html) {
    const declared = htmlMeta(html, 'errand-kind').trim();
    if (/^(page|doc|report|list|index|attachment|清单|报告|索引|目录|附件|文档)/i.test(declared)) return 'page';
    if (/^(draft|prototype|design|mockup|交互稿|原型|设计稿)/i.test(declared)) return 'draft';
  }
  const hTitle = html ? htmlTitle(html) : '';
  const explicitText = [o.title, o.caption, hTitle].filter(Boolean).join(' ');
  if (EXPLICIT_DRAFT_RE.test(explicitText)) return 'draft';
  const isTsx = !!html && htmlMeta(html, 'generator').trim().toLowerCase() === 'errand-tsx';
  if (isTsx) return 'draft';
  const h1 = html ? (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html.slice(0, 30000))?.[1]?.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() ?? '') : '';
  const metaText = [o.title, o.caption, hTitle, h1].filter(Boolean).join(' ');
  const baseName = (o.name ?? '').split(/[\\/]/).pop() ?? '';
  if (REPORT_TEXT_RE.test(metaText) || REPORT_FILE_RE.test(baseName)) return 'page';
  if (html) {
    if (MEDIA_INDEX_HTML_RE.test(html)) return 'page';
    if (/^index\.html?$/i.test(baseName) && (html.match(MEDIA_NAME_RE)?.length ?? 0) >= 2) return 'page';
    if (o.companionVideo && !htmlMeta(html, 'errand-viewport').trim()) return 'page';
  } else if (o.companionVideo) {
    return 'page';
  }
  return 'draft';
}

/** 标题末尾的形态标注：「事项页·手机」「事项页（电脑端）」「事项页 - 桌面版」… */
const FORM_SUFFIX = /\s*[·・\-—_|/]?\s*[（(]?\s*(手机端?|手机版|移动端|竖屏|电脑端?|电脑版|桌面端?|桌面版|宽屏|pc端?|pc版|desktop|mobile|phone)\s*[)）]?\s*$/i;

/**
 * 稿子是哪种形态、去掉形态标注后的标题（配对用）：标题末尾标了“手机 / 电脑”就按标题，
 * 没标就按最新一版声明的屏幕（errand-viewport）。
 */
export function artifactForm(r: Pick<ArtifactRec, 'title' | 'versions'>): { base: string; form: 'phone' | 'desktop' } {
  const m = FORM_SUFFIX.exec(r.title);
  const base = titleKey(m && m.index > 0 ? r.title.slice(0, m.index) : r.title);
  if (m && m.index > 0) return { base, form: /^(手机|移动|竖屏|mobile|phone)/i.test(m[1]) ? 'phone' : 'desktop' };
  return { base, form: r.versions.at(-1)?.viewport === 'desktop' ? 'desktop' : 'phone' };
}

export class ArtifactStore {
  recs = new Map<string, ArtifactRec>();
  private file: string;
  private dir: string;

  constructor(dataDir: string) {
    const root = path.join(dataDir, 'artifacts');
    this.file = path.join(root, 'index.json');
    this.dir = path.join(root, 'files');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      for (const r of JSON.parse(fs.readFileSync(this.file, 'utf8')) as ArtifactRec[]) if (r?.id && r.acc && Array.isArray(r.versions)) this.recs.set(r.id, r);
    } catch {}
  }

  get(id: string): ArtifactRec | undefined {
    return this.recs.get(id);
  }

  /** 这个事项（不属于事项的：这个会话）里这个标题的稿 */
  find(acc: string, taskId: string | undefined, sessionId: string, title: string): ArtifactRec | undefined {
    const k = titleKey(title);
    for (const r of this.recs.values())
      if (r.acc === acc && (taskId ? r.taskId === taskId : !r.taskId && r.sessionId === sessionId) && titleKey(r.title) === k) return r;
    return undefined;
  }

  /** 入口列表用：这个事项的稿，加上这些会话在归入事项之前交的稿（没有 taskId），新的在前 */
  listFor(acc: string, taskId: string | undefined, sessionIds: string[]): ArtifactRec[] {
    return [...this.recs.values()]
      .filter((r) => r.acc === acc && (r.taskId ? r.taskId === taskId : sessionIds.includes(r.sessionId)))
      .sort((a, b) => (b.versions.at(-1)?.at ?? b.at) - (a.versions.at(-1)?.at ?? a.at));
  }

  /** 这个事项（会话）里的全部稿，新的在前 */
  list(acc: string, taskId: string | undefined, sessionId?: string): ArtifactRec[] {
    return [...this.recs.values()]
      .filter((r) => r.acc === acc && (taskId ? r.taskId === taskId : !r.taskId && r.sessionId === sessionId))
      .sort((a, b) => (b.versions.at(-1)?.at ?? b.at) - (a.versions.at(-1)?.at ?? a.at));
  }

  /**
   * 同一方案的另一种形态：同事项（不属于事项的：同会话）里去掉“·手机 / ·电脑”后标题一样、形态相反的那份稿
   * （「事项页·手机」↔「事项页·电脑」）。预览器里用它一键切手机版 / 电脑版。
   */
  pairOf(r: ArtifactRec): ArtifactRec | undefined {
    const me = artifactForm(r);
    let best: ArtifactRec | undefined;
    for (const x of this.list(r.acc, r.taskId, r.sessionId)) {
      if (x.id === r.id) continue;
      const f = artifactForm(x);
      if (f.base === me.base && f.form !== me.form && !best) best = x; // list 新的在前：取最近的
    }
    return best;
  }

  private filePath(id: string, v: number) {
    return path.join(this.dir, `${path.basename(id)}-v${v}.html`);
  }

  /**
   * 交一版：同事项同标题的稿加一版（内容和最新一版一样就不加，返回那一版）；没有就新建稿（v1）。
   * 版本文件写好了才登记；已有的版本文件永远不改。
   */
  add(o: { acc: string; taskId?: string; sessionId: string; title: string; html: string; caption?: string; name?: string; docKind?: ArtifactDocKind; now?: number }): { rec: ArtifactRec; version: ArtifactVersion; fresh: boolean } {
    const buf = Buffer.from(o.html, 'utf8');
    if (!buf.length) throw new Error('HTML 是空的');
    if (buf.length > ARTIFACT_LIMITS.htmlMax) throw new Error(`HTML 太大（最大 ${ARTIFACT_LIMITS.htmlMax / 1024 / 1024}MB）`);
    const title = o.title.trim().replace(/\s+/g, ' ').slice(0, 80) || '交互稿';
    const docKind = o.docKind ?? htmlKind({ html: o.html, title, name: o.name, caption: o.caption });
    const now = o.now ?? Date.now();
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    let rec = this.find(o.acc, o.taskId, o.sessionId, title);
    const last = rec?.versions.at(-1);
    if (rec && last?.hash === hash) {
      if ((docKind === 'page') !== (rec.docKind === 'page')) {
        if (docKind === 'page') rec.docKind = 'page';
        else delete rec.docKind;
        this.save();
      }
      return { rec, version: last, fresh: false };
    }
    if (rec && rec.versions.length >= ARTIFACT_LIMITS.versionsMax) throw new Error(`「${title}」已经有 ${ARTIFACT_LIMITS.versionsMax} 版了，请换个标题`);
    const isNew = !rec;
    rec ??= { id: crypto.randomBytes(12).toString('base64url'), acc: o.acc, ...(o.taskId ? { taskId: o.taskId } : {}), sessionId: o.sessionId, title, at: now, versions: [] };
    if (docKind === 'page') rec.docKind = 'page';
    else delete rec.docKind;
    const v = (last?.v ?? 0) + 1;
    const file = this.filePath(rec.id, v);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, file);
    const version: ArtifactVersion = {
      v, at: now, size: buf.length, hash, sessionId: o.sessionId,
      ...(o.caption ? { caption: o.caption.slice(0, 200) } : {}),
      ...(o.name ? { name: o.name.slice(0, 300) } : {}),
      ...(htmlViewport(o.html) === 'desktop' ? { viewport: 'desktop' as const } : {}),
    };
    rec.versions.push(version);
    if (isNew) this.recs.set(rec.id, rec);
    this.evict(rec.id);
    this.save();
    return { rec, version, fresh: true };
  }

  private notesPath(id: string, notesId: string) {
    return path.join(this.dir, `${path.basename(id)}-n${path.basename(notesId)}.json`);
  }

  /** 存一批标注意见（版本得是这份稿已有的） */
  addNotes(rec: ArtifactRec, data: Omit<NotesRec, 'id' | 'artifactId' | 'at'>, now = Date.now()): NotesRec {
    for (const v of [data.v, ...data.items.map((it) => it.v ?? data.v), ...(data.overalls ?? []).map((x) => x.v)]) if (!rec.versions.some((x) => x.v === v)) throw new Error(`「${rec.title}」没有 v${v}`);
    if ((rec.notes?.length ?? 0) >= 500) throw new Error('这份稿的意见太多了');
    const n: NotesRec = { id: crypto.randomBytes(9).toString('base64url'), artifactId: rec.id, v: data.v, ...(data.onto ? { onto: data.onto } : {}), at: now, ...(data.overall ? { overall: data.overall } : {}), ...(data.overalls ? { overalls: data.overalls } : {}), items: data.items };
    fs.writeFileSync(this.notesPath(rec.id, n.id), JSON.stringify(n), { mode: 0o600 });
    (rec.notes ??= []).push(n.id);
    this.save();
    return n;
  }

  readNotes(rec: ArtifactRec, notesId: string): NotesRec | null {
    if (!rec.notes?.includes(notesId)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.notesPath(rec.id, notesId), 'utf8')) as NotesRec;
    } catch {
      return null;
    }
  }

  read(rec: ArtifactRec, v: number): Buffer | null {
    if (!rec.versions.some((x) => x.v === v)) return null;
    try {
      return fs.readFileSync(this.filePath(rec.id, v));
    } catch {
      return null;
    }
  }

  /** 总量超了：删最旧的稿（整份删，不删正在交的这份） */
  private evict(keep: string) {
    const size = (r: ArtifactRec) => r.versions.reduce((s, x) => s + x.size, 0);
    let total = [...this.recs.values()].reduce((s, r) => s + size(r), 0);
    if (total <= ARTIFACT_LIMITS.totalMax) return;
    const old = [...this.recs.values()].filter((r) => r.id !== keep).sort((a, b) => (a.versions.at(-1)?.at ?? a.at) - (b.versions.at(-1)?.at ?? b.at));
    for (const r of old) {
      if (total <= ARTIFACT_LIMITS.totalMax) break;
      total -= size(r);
      this.remove(r);
      console.warn(`[artifacts] 总量超了，删掉最旧的稿「${r.title}」`);
    }
  }

  private remove(r: ArtifactRec) {
    for (const x of r.versions) fs.rmSync(this.filePath(r.id, x.v), { force: true });
    for (const n of r.notes ?? []) fs.rmSync(this.notesPath(r.id, n), { force: true });
    this.recs.delete(r.id);
  }

  /** 过期的删掉（closedAt：事项关闭时间；0 = 事项已经不在了；undefined = 还开着） */
  prune(closedAt: (acc: string, taskId: string) => number | undefined, now = Date.now()): number {
    const list = this.expired(closedAt, now);
    for (const r of list) this.remove(r);
    this.sweepOrphans();
    if (list.length) this.save();
    return list.length;
  }

  /** 到期的稿（不删，给 retention.ts 先查引用）。keepAfterCloseMs：事项关闭后留多久 */
  expired(closedAt: (acc: string, taskId: string) => number | undefined, now = Date.now(), keepAfterCloseMs = ARTIFACT_LIMITS.keepAfterCloseMs): ArtifactRec[] {
    const out: ArtifactRec[] = [];
    for (const r of this.recs.values()) {
      const lastAt = r.versions.at(-1)?.at ?? r.at;
      const c = r.taskId ? closedAt(r.acc, r.taskId) : undefined;
      const closed = c === 0 ? lastAt : c;
      if (now - lastAt > ARTIFACT_LIMITS.keepMaxMs || (closed != null && now - closed > keepAfterCloseMs)) out.push(r);
    }
    return out;
  }

  bytesOf(r: ArtifactRec): number {
    return r.versions.reduce((s, x) => s + x.size, 0);
  }

  /** 整份稿删掉（全部版本和标注），返回删掉的字节数 */
  drop(id: string, save = true): number {
    const r = this.recs.get(id);
    if (!r) return 0;
    const bytes = this.bytesOf(r);
    this.remove(r);
    if (save) this.save();
    return bytes;
  }

  /** 没登记的文件（写到一半重启等）删掉 */
  sweepOrphans(dryRun = false): string[] {
    const names = new Set(
      [...this.recs.values()].flatMap((r) => [
        ...r.versions.map((x) => path.basename(this.filePath(r.id, x.v))),
        ...(r.notes ?? []).map((n) => path.basename(this.notesPath(r.id, n))),
      ]),
    );
    const gone: string[] = [];
    try {
      for (const f of fs.readdirSync(this.dir)) {
        if (names.has(f)) continue;
        gone.push(f);
        if (!dryRun) fs.rmSync(path.join(this.dir, f), { force: true });
      }
    } catch {}
    return gone;
  }

  save() {
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...this.recs.values()]), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[artifacts] 保存失败', err);
    }
  }
}

// ---------- 点选标注脚本（发稿子页面时注入） ----------

let bridgeTag: Buffer | null = null;
let guardTag: Buffer | null = null;
const inlineScript = (file: string, lead: string, tail: string) => {
  let js = fs.readFileSync(new URL(`../public/artifact/${file}.js`, import.meta.url), 'utf8').replace(/<\/script/gi, '<\\/script');
  // guard 放在稿子前面，会把稿子的行号往后推：告诉它推了几行，报错时换回稿子原文的行号
  if (file === 'guard') js = js.replace('var SHIFT = 0;', `var SHIFT = ${(js.match(/\n/g) ?? []).length};`);
  return Buffer.from(`${lead}<script data-errand="${file}">${js}</script>${tail}`);
};

const tags = () => ({ bridge: (bridgeTag ??= inlineScript('bridge', '\n', '\n')), guard: (guardTag ??= inlineScript('guard', '', '')) });
let tagsV = '';
/** 注入脚本的版本，放进看稿链接：稿子页面浏览器缓存一天，脚本更新后要换个链接才拿得到新的 */
const scriptsVersion = () => (tagsV ||= crypto.createHash('sha1').update(tags().bridge).update(tags().guard).digest('hex').slice(0, 8));

/** 保底脚本（guard.js）放的位置：<head> 开头；没有就 <html> 后；再没有就 <!doctype> 后；都没有放最前（只在第一个 <script>/<body> 之前找） */
export function guardAt(raw: string): number {
  const lo = raw.toLowerCase();
  const stop = Math.min(...['<script', '<body'].map((t) => lo.indexOf(t)).filter((i) => i >= 0), lo.length);
  const head = lo.slice(0, stop);
  for (const re of [/<head(\s[^>]*)?>/, /<html(\s[^>]*)?>/, /<!doctype[^>]*>/]) {
    const m = re.exec(head);
    if (m) return m.index + m[0].length;
  }
  return 0;
}

/**
 * 稿子页面带上两段 Awen 的脚本（内联，CSP 允许内联脚本），原文其它字节不变：
 * - guard.js 放最前面（稿子自己的脚本之前）：报错告诉预览器、画布负半径保底、动画循环抛错不断、缩略图暂停；
 * - bridge.js（点选标注）放在最后一个 </body> 前，没有就放最后。
 */
export function withBridge(html: Buffer): Buffer {
  const { bridge, guard } = tags();
  const raw = html.toString('latin1'); // 只找位置，按字节切（不管编码）
  const g = guardAt(raw);
  const i = raw.toLowerCase().lastIndexOf('</body>');
  const b = i < g ? raw.length : i;
  return Buffer.concat([html.subarray(0, g), guard, html.subarray(g, b), bridge, html.subarray(b)]);
}

// ---------- 发稿子页面 ----------

const gzCache = new Map<string, Buffer>(); // 最近发过的几版压缩结果（版本只增不改，key 带内容哈希）

/**
 * 发一版稿子页面：浏览器收 gzip 就压缩（稿子里的文字、脚本、base64 都能压掉不少，手机网络慢时明显），
 * 同一版的链接内容永远不变，让浏览器缓存一天。
 */
export function sendArtifactPage(req: http.IncomingMessage, res: http.ServerResponse, buf: Buffer, key: string, csp: string) {
  const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && buf.length > 1024;
  let body = buf;
  if (gz) {
    const k = `${key}:${crypto.createHash('sha1').update(buf).digest('hex')}`;
    body = gzCache.get(k) ?? zlib.gzipSync(buf, { level: 6 });
    gzCache.delete(k);
    gzCache.set(k, body);
    while (gzCache.size > 30) gzCache.delete(gzCache.keys().next().value!);
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // 版本只增不改：同一个链接内容永远不变
    'cache-control': 'private, max-age=86400, immutable',
    vary: 'accept-encoding',
    ...(gz ? { 'content-encoding': 'gzip' } : {}),
    'content-length': body.length,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * 看稿链接打不开（过期、清理了）：iframe 里显示一句人话（以前是一行 JSON），
 * 并告诉外层预览器（它显示“重新加载”）。程序取的（不要 HTML）照旧回 JSON。
 */
export function sendArtifactError(req: http.IncomingMessage, res: http.ServerResponse, status: number, msg: string, csp: string) {
  if (!/text\/html/.test(String(req.headers.accept ?? ''))) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ error: msg }));
  }
  const esc = msg.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>打不开</title>
<body style="margin:0;font:15px/1.6 -apple-system,sans-serif;color:#555;display:flex;align-items:center;justify-content:center;min-height:90vh;text-align:center;padding:24px;box-sizing:border-box">
<div>${esc}</div><script>parent.postMessage({__errand:1,t:'error',kind:'load',msg:${JSON.stringify(msg).replace(/</g, '\\u003c')}},'*')</script>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : html);
}

// ---------- 标注意见（用户在预览器里点选、写意见后“发送”的一批） ----------

export const NOTES_LIMITS = { items: 60, previewMax: 120 * 1024, bodyMax: 3 * 1024 * 1024, textMax: 19_500 };

export interface NoteItem {
  note: string;
  /** 元素的选择器（给 AI 定位用，不给人看） */
  selector: string;
  text?: string;
  kind?: string;
  /** 元素本身的样子：克隆出来、样式写进 style 的 HTML（网页放进无脚本沙箱里画缩略图） */
  preview?: { html: string; w: number; h: number; bg: string };
  /** 标在哪一版（和这一批的 v 不一样时才有：几版的意见合成一批发） */
  v?: number;
  /** 标在旧版上的：在最新一版（NotesRec.onto）里对应到哪里 */
  to?: NoteTo;
}

export interface NotesRec {
  id: string;
  artifactId: string;
  v: number;
  /** 有意见标在旧版上：发出时最新的是哪一版（意见都落到这一版上改） */
  onto?: number;
  at: number;
  overall?: string;
  /** 几版都写了整体意见：分开记各说的是哪一版（overall 是合起来显示用的） */
  overalls?: { v: number; text: string }[];
  items: NoteItem[];
}

const s = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');

/** 网页发来的一批意见：类型、长度检查（不合格的条目丢掉；一条都没有就抛错） */
export function cleanNotes(body: unknown): Omit<NotesRec, 'id' | 'artifactId' | 'at'> {
  const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const v = Number(o.v);
  if (!Number.isInteger(v) || v < 1) throw new Error('版本号不对');
  const items: NoteItem[] = [];
  for (const x of Array.isArray(o.items) ? o.items.slice(0, NOTES_LIMITS.items) : []) {
    const it = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const note = s(it.note, 1000);
    if (!note) continue;
    const p = (it.preview && typeof it.preview === 'object' ? it.preview : null) as Record<string, unknown> | null;
    const w = Math.round(Number(p?.w)), h = Math.round(Number(p?.h));
    const preview =
      p && typeof p.html === 'string' && p.html.length <= NOTES_LIMITS.previewMax && w > 0 && h > 0 && w < 5000 && h < 5000
        ? { html: p.html, w, h, bg: /^rgba?\([\d.,\s%]+\)$/.test(String(p.bg)) ? String(p.bg) : '#fff' }
        : undefined;
    const to = cleanTo(it.to);
    items.push({ note, selector: s(it.selector, 300), ...(s(it.text, 80) ? { text: s(it.text, 80) } : {}), ...(s(it.kind, 10) ? { kind: s(it.kind, 10) } : {}), ...(preview ? { preview } : {}), ...(Number.isInteger(it.v) && Number(it.v) >= 1 && it.v !== v ? { v: Number(it.v) } : {}), ...(to ? { to } : {}) });
  }
  const overalls = (Array.isArray(o.overalls) ? o.overalls.slice(0, ARTIFACT_LIMITS.versionsMax) : [])
    .map((x) => ({ v: Number(x?.v), text: s(x?.text, 1000) })).filter((x) => Number.isInteger(x.v) && x.v >= 1 && x.text);
  const overall = overalls.length ? overalls.map((x) => `对 v${x.v}：${x.text}`).join('；') : s(o.overall, 1000);
  if (!items.length && !overall) throw new Error('没有意见');
  return { v, ...(Number.isInteger(o.onto) ? { onto: Number(o.onto) } : {}), ...(overall ? { overall } : {}), ...(overalls.length ? { overalls } : {}), items };
}

/** 读 JSON 请求体（标注带元素缩略图，比一般接口大） */
export async function readJsonBody(req: AsyncIterable<Buffer>, max = NOTES_LIMITS.bodyMax): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/** 一批意见给 AI 看的文字：版本、每条意见、元素是什么、选择器；标在旧版上的写明落到最新一版的哪里（notesonto.ts） */
export function notesText(rec: ArtifactRec, n: NotesRec, latestLink?: string): string {
  const mixed = new Set(n.items.map((it) => it.v ?? n.v)).size > 1;
  const lines = [`我对交互稿「${rec.title}」${versionsOf(n)} 标了 ${n.items.length} 处意见${n.onto ? `（最新稿是 v${n.onto}，都改在 v${n.onto} 上）` : ''}：`, ...ontoGuide(rec, n, latestLink)];
  n.items.forEach((it, i) => {
    const what = it.text ? `「${it.text.length > 30 ? it.text.slice(0, 30) + '…' : it.text}」${it.kind ?? ''}` : it.kind ?? '元素';
    lines.push(`${i + 1}. ${it.note}`, `   位置：${mixed ? `v${it.v ?? n.v} 的` : ''}${what}（选择器 ${it.selector || '无'}）`);
    const onto = ontoLine(n, i);
    if (onto) lines.push(onto);
  });
  if (n.overall) lines.push(`整体：${n.overall}`);
  const last = rec.versions.at(-1)?.v ?? n.v;
  lines.push(`（按这些意见改稿；你手上已经有比 v${last} 更新的，就在最新的上面改，不要退回去。改好后用同一个标题「${rec.title}」再交，就是新版本 v${last + 1}）`, notesMarker(rec.id, n.id));
  return lines.join('\n');
}

/** 消息里的标记：网页认出来，换成带元素缩略图的意见卡片 */
export const notesMarker = (artifactId: string, notesId: string) => `[[交互稿标注 ${artifactId}/${notesId}]]`;

// ---------- 按这版实现（用户在预览器里选定一版，交给负责 AI 派工人做进项目） ----------

/** 网页发来的“按这版实现”：版本号、补充说明、这一版还没发的标注（可以没有） */
export function cleanImplement(body: unknown): { v: number; extra?: string; notes: { v: number; overall?: string; items: NoteItem[] } | null } {
  const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const v = Number(o.v);
  if (!Number.isInteger(v) || v < 1) throw new Error('版本号不对');
  const extra = s(o.extra, 1000);
  let notes: { v: number; overall?: string; items: NoteItem[] } | null = null;
  try {
    notes = cleanNotes({ v, overall: o.overall, items: o.items });
  } catch {} // 没有标注：只交这一版
  return { v, ...(extra ? { extra } : {}), notes };
}

/** 消息里的标记：网页认出来，换成“按这版实现”的说明卡片（n：一起带上的意见条数） */
export const implMarker = (artifactId: string, v: number, n: number) => `[[交互稿实现 ${artifactId}/${v}/${n}]]`;

/**
 * 交给负责 AI 的文字：哪一版、去哪取这一版的页面、这一版的全部标注意见（之前发过的 + 这次一起带上的）、补充说明，
 * 以及怎么做（派工人做进项目，不是再改稿）。
 */
export function implementText(rec: ArtifactRec, v: number, batches: NotesRec[], o: { link?: string; extra?: string; direct?: boolean }): string {
  const ver = rec.versions.find((x) => x.v === v)!;
  const items = batches.flatMap((n) => n.items);
  const overalls = batches.map((n) => n.overall).filter(Boolean) as string[];
  const lines = [
    `请按交互稿「${rec.title}」v${v} 实现：把这一版做进项目里。`,
    `- 这一版${rec.versions.length > 1 ? `（共 ${rec.versions.length} 版，我选的是 v${v}）` : ''}${ver.caption ? `：${ver.caption}` : ''}`,
  ];
  if (o.link) lines.push(`- 这一版的页面（单文件 HTML，24 小时内有效，可以直接下载对照）：${o.link}`);
  lines.push(`- 交这一版的会话：${ver.sessionId}${ver.name ? `，工作目录里的文件 ${ver.name}（可能已被后来的版本覆盖，以上面的页面为准）` : ''}`);
  if (items.length) {
    lines.push(`这一版的标注意见（${items.length} 条，实现时一并改掉）：`);
    items.forEach((it, i) => {
      const what = it.text ? `「${it.text.length > 30 ? it.text.slice(0, 30) + '…' : it.text}」${it.kind ?? ''}` : it.kind ?? '元素';
      lines.push(`${i + 1}. ${it.note}`, `   位置：${what}（选择器 ${it.selector || '无'}）`);
    });
  }
  for (const x of overalls) lines.push(`整体意见：${x}`);
  if (o.extra) lines.push(`补充：${o.extra}`);
  lines.push('（这一版是要做成的样子：照它的布局、交互和文字实现到项目里，标注意见一并改掉；不用再交新版本的交互稿。做完照常交截图给我看。）', implMarker(rec.id, v, items.length));
  return lines.join('\n');
}

/** 按这版实现的整段话（带这一版的全部标注、看稿链接）：预览器的接口和事项里的定稿按钮（draftgate.ts）都用这个 */
export function implementFor(store: ArtifactStore, secret: string, rec: ArtifactRec, v: number, base: string, direct: boolean, extra?: string) {
  const batches = (rec.notes ?? []).map((id) => store.readNotes(rec, id)).map((n) => n && batchFor(n, v)).filter((n): n is NotesRec => !!n);
  const link = base ? `${base}${artifactUrl(secret, rec, v)}&raw=1` : undefined;
  return { text: implementText(rec, v, batches, { link, extra, direct }), count: batches.reduce((s, n) => s + n.items.length, 0) };
}

// ---------- 看稿链接（签名） ----------

const hmac = (secret: string, s: string) => crypto.createHmac('sha256', secret).update(s).digest('base64url');

export function signArtifact(secret: string, r: Pick<ArtifactRec, 'acc' | 'id'>, v: number, now = Date.now()): string {
  // 至少 24 小时有效；过期时间取整到 6 小时，同一段时间里链接不变（以前精确到毫秒，每次取列表都是新链接，缓存全白费）
  const exp = Math.ceil((now + ARTIFACT_LIMITS.linkMs) / ARTIFACT_LIMITS.linkStepMs) * ARTIFACT_LIMITS.linkStepMs;
  return `${exp}.${hmac(secret, `artifact.${r.acc}.${r.id}.${v}.${exp}`)}`;
}

export function verifyArtifact(secret: string, r: Pick<ArtifactRec, 'acc' | 'id'>, v: number, sig: string, now = Date.now()): boolean {
  const m = /^(\d{10,16})\.([\w-]{20,})$/.exec(String(sig ?? ''));
  if (!m || !(Number(m[1]) > now)) return false;
  const a = Buffer.from(m[2]);
  const b = Buffer.from(hmac(secret, `artifact.${r.acc}.${r.id}.${v}.${m[1]}`));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const artifactUrl = (secret: string, r: Pick<ArtifactRec, 'acc' | 'id'>, v: number, now = Date.now()) =>
  `/api/artifact/${encodeURIComponent(r.id)}/${v}?s=${signArtifact(secret, r, v, now)}`;

/**
 * 网页的交互稿接口（已登录，只能看自己账号的）。处理了返回 true。
 * - GET  /api/artifacts/<id>                 一份稿：标题、各版本（带看稿链接）
 * - GET  /api/artifacts?task=<事项>          这个事项的全部稿（?session=<会话>：会话所属事项的；不属于事项的就是这个会话的）
 * - POST /api/artifacts/<id>/notes           存一批标注意见 → { notes: { id }, text }（text 是发进聊天的消息，网页再按 lead_send / sup_send 发）
 * - GET  /api/artifacts/<id>/notes/<批 id>   一批意见（带元素缩略图），聊天里画意见卡片用
 * - POST /api/artifacts/<id>/implement       按这版实现 → { text, count }（text 网页再按 lead_send / sup_send 发给负责 AI）
 */
export async function handleArtifactApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  acc: string,
  store: ArtifactStore,
  secret: string,
  json: (res: http.ServerResponse, status: number, body: unknown) => void,
  /** 对外地址（PUBLIC_URL）；没配就按请求的 Host 拼 */
  publicUrl = '',
  /** 查事项 / 会话所属的事项（只查这个账号的） */
  taskOf: (q: { taskId?: string; sessionId?: string }) => { id: string; sessionIds: string[]; direct?: boolean } | undefined = () => undefined,
): Promise<boolean> {
  if (!url.pathname.startsWith('/api/artifacts')) return false;
  const parts = url.pathname.split('/').slice(3).map(decodeURIComponent); // [id, 'notes', 批 id]
  // 会话后来才归入事项的稿没存 taskId：按会话现在的事项补上，意见才发得到对的地方
  const view = (r: ArtifactRec) => ({ ...artifactView(secret, r, Date.now(), store), ...(r.taskId ? {} : { taskId: taskOf({ sessionId: r.sessionId })?.id }) });
  if (req.method === 'GET' && !parts[0]) {
    const taskId = url.searchParams.get('task') ?? '';
    const sessionId = url.searchParams.get('session') ?? '';
    if (!taskId && !sessionId) return false;
    const task = taskOf(taskId ? { taskId } : { sessionId });
    const recs = store.listFor(acc, task?.id ?? (taskId || undefined), task?.sessionIds ?? (sessionId ? [sessionId] : []));
    json(res, 200, { artifacts: recs.map(view) });
    return true;
  }
  const rec = store.get(parts[0] ?? '');
  if (!rec || rec.acc !== acc) {
    json(res, 404, { error: '没有这份稿（可能已经清理了）' });
    return true;
  }
  if (req.method === 'GET' && parts.length === 1) json(res, 200, { artifact: view(rec) });
  else if (req.method === 'POST' && parts.length === 2 && parts[1] === 'notes') {
    const data = ontoLatest(rec, cleanNotes(await readJsonBody(req)));
    const base = publicUrl || publicBase(req);
    const link = data.onto && base ? `${base}${artifactUrl(secret, rec, data.onto)}&raw=1` : undefined;
    // 聊天消息最长 2 万字，超了会被截掉结尾（后面几条意见、认卡片的标记）：先量好，太长就让用户分两次发
    if (notesText(rec, { ...data, id: 'x'.repeat(12), artifactId: rec.id, at: 0 }, link).length > NOTES_LIMITS.textMax) throw Object.assign(new Error('意见太多太长，一次发不下，分两次发'), { status: 400 });
    const n = store.addNotes(rec, data);
    json(res, 200, { notes: { id: n.id, v: n.v, onto: n.onto, count: n.items.length }, text: notesText(rec, n, link) });
  } else if (req.method === 'GET' && parts.length === 3 && parts[1] === 'notes') {
    const n = store.readNotes(rec, parts[2]);
    if (n) json(res, 200, { notes: n, title: rec.title });
    else json(res, 404, { error: '这批意见已经清理了' });
  } else if (req.method === 'POST' && parts.length === 2 && parts[1] === 'implement') {
    const o = cleanImplement(await readJsonBody(req));
    if (!rec.versions.some((x) => x.v === o.v)) throw Object.assign(new Error(`「${rec.title}」没有 v${o.v}`), { status: 400 });
    if (o.notes) store.addNotes(rec, o.notes); // 这次一起带上的标注也存成一批（和“发给生成者”的一样）
    const r = implementFor(store, secret, rec, o.v, publicUrl || publicBase(req), !!taskOf(rec.taskId ? { taskId: rec.taskId } : { sessionId: rec.sessionId })?.direct, o.extra);
    json(res, 200, r);
  } else return false;
  return true;
}

/** 没配 PUBLIC_URL 时按请求拼对外地址（反代给的 x-forwarded-proto，没有就看 Host 是不是本机） */
function publicBase(req: http.IncomingMessage): string {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  if (!/^[\w.-]+(:\d+)?$/.test(host)) return '';
  const fwd = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const proto = fwd === 'http' || fwd === 'https' ? fwd : /^(localhost|127\.|\[?::1)/.test(host) ? 'http' : 'https';
  return `${proto}://${host}`;
}

/** 给网页看的一份稿：标题、各版本（带看稿链接） */
export function artifactView(secret: string, r: ArtifactRec, now = Date.now(), store?: ArtifactStore) {
  const pair = store?.pairOf(r);
  return {
    id: r.id,
    title: r.title,
    /** page = 清单 / 报告类普通 HTML 附件（不显示“按这版实现”） */
    ...(r.docKind === 'page' ? { docKind: 'page' as const } : {}),
    /** phone / desktop（标题标注优先，没标按最新一版的声明） */
    form: artifactForm(r).form,
    /** 同一方案的另一种形态（手机 ↔ 电脑），预览器里一键切换 */
    ...(pair ? { pair: { id: pair.id, title: pair.title, form: artifactForm(pair).form } } : {}),
    ...(r.taskId ? { taskId: r.taskId } : {}),
    versions: r.versions.map((x) => ({
      v: x.v,
      at: x.at,
      size: x.size,
      ...(x.caption ? { caption: x.caption } : {}),
      viewport: x.viewport ?? 'phone',
      url: `${artifactUrl(secret, r, x.v, now)}&b=${scriptsVersion()}`,
    })),
  };
}
