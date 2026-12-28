// 工人交的成品图片 / 视频：登记、在 relay 存一份（电脑关机也能看）、按事项保留、签名看图链接。
// - 登记：id（随机）→ 账号、事项、工人、在哪台电脑、电脑上的快照路径；
// - 存副本：图片、视频封面马上存，视频压缩版（≤50MB）在后台取；总共最多 2GB，超了先删最旧的副本（登记还在，电脑在线时现取）；
// - 保留：事项关闭后 30 天连登记一起删（事项一直开着的最多留 180 天）；
// - 看图链接：/api/media/<id>?v=…&s=<过期时间>.<签名>，只对这一个文件、24 小时有效，不带登录令牌。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REPORT_FILES_MAX, REPORT_HTML_MAX } from '../../shared/chatfiles';
import type { DeliverItem } from '../../shared/protocol';

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const DELIVER_LIMITS = {
  /** 视频压缩版最大多少才存副本 */
  videoMax: num('DELIVER_VIDEO_MAX', 50 * 1024 * 1024),
  /** 图片、封面最大 */
  imageMax: 10 * 1024 * 1024,
  /** 副本总大小 */
  totalMax: num('DELIVER_TOTAL_MAX', 2 * 1024 ** 3),
  /** 事项关闭后留多久 */
  keepAfterCloseMs: 30 * 86400_000,
  /** 事项一直没关最多留多久 */
  keepMaxMs: 180 * 86400_000,
  /** 一个事项每小时最多显示几件（只防工人失控刷屏；副本总量另有 totalMax 管着）。超出的会提示并告诉工人，见 deliverlimit.ts */
  perTaskHour: num('DELIVER_PER_TASK_HOUR', 100),
  /** 一次最多几件 */
  perReport: REPORT_FILES_MAX,
  /** 看图链接有效期 */
  linkMs: 24 * 3600_000,
};

/** 一件成品的哪个文件：原图 / 视频压缩版 / 视频封面 */
export type MediaVariant = 'file' | 'poster';

export interface DeliverRec {
  id: string;
  acc: string;
  taskId?: string;
  sessionId: string;
  machineKey: string;
  /** 取文件时用的项目（网页的完整项目 id） */
  projectId: string;
  kind: 'image' | 'video' | 'markdown' | 'file';
  name: string;
  title?: string;
  caption?: string;
  hash?: string;
  size?: number;
  duration?: number;
  width?: number;
  height?: number;
  at: number;
  /** 电脑上的快照：图片 / 视频原件、封面、压缩版 */
  path: string;
  poster?: string;
  play?: string;
  /** relay 存的副本：变体 → 文件名 */
  blobs?: Partial<Record<MediaVariant, { name: string; size: number; mime: string }>>;
  /** 视频压缩版太大，只能从电脑上看 */
  tooBig?: boolean;
  /** 总量超了删过副本：不再自动取（看的时候从电脑上现取） */
  evicted?: boolean;
}

export const MEDIA_MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4' };

export class DeliverStore {
  recs = new Map<string, DeliverRec>();
  private file: string;
  private dir: string;

  constructor(dataDir: string) {
    const root = path.join(dataDir, 'deliverables');
    this.file = path.join(root, 'index.json');
    this.dir = path.join(root, 'files');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      for (const r of JSON.parse(fs.readFileSync(this.file, 'utf8')) as DeliverRec[]) if (r?.id && r.acc) this.recs.set(r.id, r);
    } catch {}
  }

  get(id: string): DeliverRec | undefined {
    return this.recs.get(String(id));
  }

  /** 这个事项里已经有同样内容的（重复交的不再显示） */
  dupe(acc: string, taskId: string | undefined, sessionId: string, hash: string | undefined): DeliverRec | undefined {
    if (!hash) return undefined;
    for (const r of this.recs.values()) if (r.acc === acc && r.hash === hash && (taskId ? r.taskId === taskId : r.sessionId === sessionId)) return r;
    return undefined;
  }

  /** 这个事项（不属于事项的：这个会话）最近一小时交了几件 */
  recentCount(acc: string, taskId: string | undefined, sessionId: string, now = Date.now()): number {
    let n = 0;
    for (const r of this.recs.values()) if (r.acc === acc && (taskId ? r.taskId === taskId : r.sessionId === sessionId) && now - r.at < 3600_000) n++;
    return n;
  }

  /** 这个事项从某个时间起交的，先交的在前 */
  since(acc: string, taskId: string, at: number): DeliverRec[] {
    return [...this.recs.values()].filter((r) => r.acc === acc && r.taskId === taskId && r.at >= at).sort((a, b) => a.at - b.at);
  }

  /** 最近一小时里最早那件再过多久（毫秒）满一小时：额度空出一件 */
  nextSlotIn(acc: string, taskId: string | undefined, sessionId: string, now = Date.now()): number {
    let first = now;
    for (const r of this.recs.values()) if (r.acc === acc && (taskId ? r.taskId === taskId : r.sessionId === sessionId) && now - r.at < 3600_000 && r.at < first) first = r.at;
    return Math.max(0, first + 3600_000 - now);
  }

  add(r: Omit<DeliverRec, 'id'>): DeliverRec {
    const rec: DeliverRec = { ...r, id: crypto.randomBytes(12).toString('base64url') };
    this.recs.set(rec.id, rec);
    this.save();
    return rec;
  }

  blobPath(name: string): string {
    return path.join(this.dir, path.basename(name));
  }

  /** 存副本；超过总量删最旧的副本 */
  writeBlob(id: string, v: MediaVariant, buf: Buffer, mime: string) {
    const r = this.recs.get(id);
    if (!r) return;
    const name = `${id}-${v}`;
    fs.writeFileSync(this.blobPath(name), buf, { mode: 0o600 });
    r.blobs = { ...r.blobs, [v]: { name, size: buf.length, mime } };
    this.trim();
    this.save();
  }

  readBlob(r: DeliverRec, v: MediaVariant): { file: string; size: number; mime: string } | null {
    const b = r.blobs?.[v];
    if (!b) return null;
    const file = this.blobPath(b.name);
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) {
      delete r.blobs![v];
      return null;
    }
    return { file, size: st.size, mime: b.mime };
  }

  totalSize(): number {
    let t = 0;
    for (const r of this.recs.values()) for (const b of Object.values(r.blobs ?? {})) t += b?.size ?? 0;
    return t;
  }

  /** 副本总量超了：先删最旧的视频副本，再删最旧的图片（登记留着，电脑在线时现取） */
  trim(max = DELIVER_LIMITS.totalMax) {
    let total = this.totalSize();
    if (total <= max) return;
    const list = [...this.recs.values()].sort((a, b) => a.at - b.at);
    for (const pass of ['file-video', 'any'] as const) {
      for (const r of list) {
        for (const v of Object.keys(r.blobs ?? {}) as MediaVariant[]) {
          if (total <= max) return;
          if (pass === 'file-video' && !(r.kind === 'video' && v === 'file')) continue;
          const b = r.blobs![v]!;
          fs.rmSync(this.blobPath(b.name), { force: true });
          total -= b.size;
          delete r.blobs![v];
          r.evicted = true;
        }
      }
    }
  }

  /** 过期清理：closedAt(acc, taskId) 是事项关闭时间（没关是 undefined；事项没了是 0） */
  prune(closedAt: (acc: string, taskId: string) => number | undefined, now = Date.now()): number {
    const list = this.expired(closedAt, now);
    for (const r of list) this.drop(r.id, false);
    this.sweepOrphans();
    if (list.length) this.save();
    return list.length;
  }

  /** 到期的（不删，给 retention.ts 先查引用）。keepAfterCloseMs：事项关闭后留多久 */
  expired(closedAt: (acc: string, taskId: string) => number | undefined, now = Date.now(), keepAfterCloseMs = DELIVER_LIMITS.keepAfterCloseMs): DeliverRec[] {
    const out: DeliverRec[] = [];
    for (const r of this.recs.values()) {
      const c = r.taskId ? closedAt(r.acc, r.taskId) : undefined;
      const closed = c === 0 ? r.at : c;
      if (now - r.at > DELIVER_LIMITS.keepMaxMs || (closed != null && now - closed > keepAfterCloseMs)) out.push(r);
    }
    return out;
  }

  /** 这件在 relay 上占的字节（副本） */
  bytesOf(r: DeliverRec): number {
    return Object.values(r.blobs ?? {}).reduce((s, b) => s + (b?.size ?? 0), 0);
  }

  /** 连登记带副本删掉一件，返回删掉的字节数 */
  drop(id: string, save = true): number {
    const r = this.recs.get(id);
    if (!r) return 0;
    const bytes = this.bytesOf(r);
    for (const b of Object.values(r.blobs ?? {})) if (b) fs.rmSync(this.blobPath(b.name), { force: true });
    this.recs.delete(id);
    if (save) this.save();
    return bytes;
  }

  /** 没登记的副本（写到一半重启等）删掉 */
  sweepOrphans(dryRun = false): string[] {
    const names = new Set([...this.recs.values()].flatMap((r) => Object.values(r.blobs ?? {}).map((b) => b?.name)));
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
      fs.writeFileSync(tmp, JSON.stringify([...this.recs.values()]));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[deliver] 保存失败', (err as Error).message);
    }
  }
}

/** 存进事件里的样子：只有 id 和显示用的信息（不带电脑上的路径） */
export function viewItem(r: DeliverRec): DeliverItem {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    ...(r.title ? { title: r.title } : {}),
    ...(r.caption ? { caption: r.caption } : {}),
    ...(r.size ? { size: r.size } : {}),
    ...(r.duration ? { duration: r.duration } : {}),
    ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
  };
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const posNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const strs = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x && x.length < 1000).slice(0, n) : []);

/** agent 发来的一件：类型和长度检查（路径只能是绝对路径，agent 那边还会按白名单再查） */
export function cleanItem(x: unknown): DeliverItem | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  // 交互稿（单文件 HTML）：内容直接带来，没有电脑上的路径（存法见 artifacts.ts）
  if (o.kind === 'html') {
    if (typeof o.html !== 'string' || !o.html.length || Buffer.byteLength(o.html) > (o.src ? 2 * 1024 * 1024 : REPORT_HTML_MAX)) return null;
    return {
      kind: 'html',
      name: str(o.name, 300) || 'index.html',
      ...(str(o.title, 80) ? { title: str(o.title, 80) } : {}),
      ...(str(o.caption, 200) ? { caption: str(o.caption, 200) } : {}),
      html: o.html,
      // React 源码（.tsx / .jsx）：relay 收稿时先编译成 HTML（见 tsxcompile.ts）
      ...(o.src === 'tsx' || o.src === 'jsx' ? { src: o.src } : {}),
    };
  }
  if (o.kind === 'markdown') {
    if (typeof o.text !== 'string' || !o.text.length || o.text.length > 2 * 1024 * 1024) return null;
    return {
      kind: 'markdown',
      name: str(o.name, 300) || 'document.md',
      ...(str(o.title, 80) ? { title: str(o.title, 80) } : {}),
      ...(str(o.caption, 200) ? { caption: str(o.caption, 200) } : {}),
      ...(/^[0-9a-f]{64}$/.test(str(o.hash, 64)) ? { hash: str(o.hash, 64) } : {}),
      ...(posNum(o.size) ? { size: posNum(o.size) } : {}),
      text: o.text,
    };
  }
  const kind = o.kind === 'image' || o.kind === 'video' ? o.kind : null;
  const p = str(o.path, 1000);
  if (!kind || !p || !/^([A-Za-z]:[\\/]|\/)/.test(p)) return null;
  const abs = (v: unknown) => {
    const s = str(v, 1000);
    return s && /^([A-Za-z]:[\\/]|\/)/.test(s) ? s : undefined;
  };
  return {
    kind,
    name: str(o.name, 300) || p.split(/[\\/]/).pop()!,
    ...(str(o.caption, 200) ? { caption: str(o.caption, 200) } : {}),
    ...(/^[0-9a-f]{64}$/.test(str(o.hash, 64)) ? { hash: str(o.hash, 64) } : {}),
    ...(posNum(o.size) ? { size: posNum(o.size) } : {}),
    path: p,
    ...(kind === 'video' && abs(o.poster) ? { poster: abs(o.poster) } : {}),
    ...(kind === 'image' && abs(o.still) ? { still: abs(o.still) } : {}),
    ...(kind === 'video' && abs(o.play) ? { play: abs(o.play) } : {}),
    ...(posNum(o.duration) ? { duration: Math.round(posNum(o.duration)! * 10) / 10 } : {}),
    ...(posNum(o.width) && posNum(o.height) ? { width: Math.round(posNum(o.width)!), height: Math.round(posNum(o.height)!) } : {}),
    ...(kind === 'video' ? { frames: strs(o.frames, 200), modelFrames: strs(o.modelFrames, 60) } : {}),
    ...(kind === 'video' && abs(o.timeline) ? { timeline: abs(o.timeline) } : {}),
    ...(kind === 'video' && str(o.transcript, 20) ? { transcript: str(o.transcript, 20) } : {}),
  };
}

// ---------- 签名链接 ----------

function hmac(secret: string, s: string) {
  return crypto.createHmac('sha256', secret).update(s).digest('base64url');
}

/** 一个文件的看图签名：<过期时间>.<签名>（绑定账号、id、变体） */
export function signMedia(secret: string, r: Pick<DeliverRec, 'acc' | 'id'>, v: MediaVariant, now = Date.now()): string {
  const exp = now + DELIVER_LIMITS.linkMs;
  return `${exp}.${hmac(secret, `media.${r.acc}.${r.id}.${v}.${exp}`)}`;
}

export function verifyMedia(secret: string, r: Pick<DeliverRec, 'acc' | 'id'>, v: MediaVariant, sig: string, now = Date.now()): boolean {
  const m = /^(\d{10,16})\.([\w-]{20,})$/.exec(String(sig ?? ''));
  if (!m || !(Number(m[1]) > now)) return false;
  const want = hmac(secret, `media.${r.acc}.${r.id}.${v}.${m[1]}`);
  const a = Buffer.from(m[2]);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function mediaUrl(secret: string, r: Pick<DeliverRec, 'acc' | 'id'>, v: MediaVariant, now = Date.now()): string {
  return `/api/media/${encodeURIComponent(r.id)}?v=${v}&s=${signMedia(secret, r, v, now)}`;
}

// ---------- 发文件（支持 Range） ----------

/** 发 relay 上存的副本：支持 Range（视频拖进度条要），HEAD 只发头 */
export function serveBlob(req: http.IncomingMessage, res: http.ServerResponse, b: { file: string; size: number; mime: string }, extra: http.OutgoingHttpHeaders = {}) {
  const size = b.size;
  const headers: http.OutgoingHttpHeaders = {
    'content-type': b.mime,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-disposition': 'inline',
    ...extra,
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '').trim());
  let start = 0;
  let end = size - 1;
  if (m && (m[1] !== '' || m[2] !== '')) {
    if (m[1] === '') start = Math.max(0, size - Number(m[2]));
    else {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
    }
    if (start >= size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      return res.end();
    }
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
    headers['content-length'] = end - start + 1;
    res.writeHead(206, headers);
  } else {
    headers['content-length'] = size;
    res.writeHead(200, headers);
  }
  if (req.method === 'HEAD' || size === 0) return res.end();
  const s = fs.createReadStream(b.file, { start, end });
  s.on('error', () => res.destroy());
  s.pipe(res);
}
