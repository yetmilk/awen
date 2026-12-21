// 用户上传的附件登记：路径（在哪台电脑上）→ 来源、类型，图片顺便在 relay 存一份。
// 用途：
// - 秘书 / 负责 AI 一轮里要看用户发的图片：relay 从这里（或上传的那台电脑）取字节，随 sup_run 发给跑这一轮的电脑；
// - 负责 AI 派活给别的电脑上的工人：把附件复制到那台电脑，消息里的路径换成那边的（copies 记着，不重复复制）。
// 只认登记过的路径（用户通过 Awen 上传的），别的路径不会去读。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface UploadRec {
  acc: string;
  /** 电脑上的完整路径（用户消息里写的就是它） */
  path: string;
  /** 在哪台电脑上（machine.key）和上传时用的项目（网页的完整项目 id：<电脑 id>/<项目 id>） */
  machineKey: string;
  projectId: string;
  kind: 'image' | 'video' | 'frame' | 'file';
  at: number;
  size?: number;
  /** relay 存的副本（data/uploads/files 下的文件名） */
  blob?: string;
  /** 这个文件复制到别的电脑后的路径：machineKey → 路径 */
  copies?: Record<string, string>;
  /** 视频的关键帧（旧版：复制视频时按顺序对上新的关键帧；有 timeline 时是存下的所有帧，复制时连同时间线整组复制） */
  frames?: string[];
  /** 视频的时间线.md（和帧在同一个文件夹） */
  timeline?: string;
  /** 给秘书 / 负责 AI 直接看的帧（frames 的一部分） */
  modelFrames?: string[];
  /** 视频时长（秒）、旁白转文字的状态：收完就回的上传，发消息时按它补全附件行（见 server.ts fillVideoLines） */
  duration?: number;
  transcript?: string;
}

const KEEP_MS = 30 * 24 * 3600_000;
/** 一段视频最多登记 120 张帧 + 时间线，留够几十段视频 */
const MAX_RECS = 10000;
/** relay 存副本的总大小上限 */
const BLOB_TOTAL_MAX = 500 * 1024 * 1024;

export class UploadStore {
  private recs = new Map<string, UploadRec>();
  private file: string;
  private blobDir: string;

  constructor(dataDir: string) {
    const dir = path.join(dataDir, 'uploads');
    this.file = path.join(dir, 'index.json');
    this.blobDir = path.join(dir, 'files');
    fs.mkdirSync(this.blobDir, { recursive: true });
    try {
      for (const r of JSON.parse(fs.readFileSync(this.file, 'utf8')) as UploadRec[]) if (r?.acc && r.path) this.recs.set(key(r.acc, r.path), r);
    } catch {}
    this.prune();
  }

  get(acc: string, p: string): UploadRec | undefined {
    return this.recs.get(key(acc, p));
  }

  /** 登记一个新上传的文件（同一路径以前登记过的，副本和复制记录都作废：可能是另一个文件了）。save=false：一批登记完再 flush */
  add(r: UploadRec, save = true) {
    const old = this.recs.get(key(r.acc, r.path));
    if (old?.blob) fs.rmSync(path.join(this.blobDir, old.blob), { force: true });
    this.recs.set(key(r.acc, r.path), { ...r, blob: undefined, copies: undefined });
    if (!save) return;
    this.prune();
    this.save();
  }

  /** 时间线.md 属于哪个视频（没有就是 undefined） */
  videoOfTimeline(acc: string, p: string): UploadRec | undefined {
    for (const r of this.recs.values()) if (r.acc === acc && r.timeline === p) return r;
    return undefined;
  }

  /** 这段文字里提到的、这个账号登记过的路径（路径后面不能紧跟着文件名里的字符，免得 x.jpg 匹配到 x.jpg.bak） */
  mentioned(acc: string, text: string): UploadRec[] {
    const out: UploadRec[] = [];
    for (const r of this.recs.values()) if (r.acc === acc && mentions(text, r.path)) out.push(r);
    return out.sort((a, b) => b.path.length - a.path.length);
  }

  setCopy(acc: string, p: string, machineKey: string, copy: string) {
    const r = this.get(acc, p);
    if (!r) return;
    r.copies = { ...r.copies, [machineKey]: copy };
    this.save();
  }

  /** relay 存的副本（没有就是 null） */
  readBlob(r: UploadRec): Buffer | null {
    if (!r.blob) return null;
    try {
      return fs.readFileSync(path.join(this.blobDir, r.blob));
    } catch {
      return null;
    }
  }

  writeBlob(acc: string, p: string, buf: Buffer) {
    const r = this.get(acc, p);
    if (!r) return;
    const name = crypto.createHash('sha256').update(`${acc}\0${p}`).digest('hex').slice(0, 32);
    try {
      fs.writeFileSync(path.join(this.blobDir, name), buf);
      r.blob = name;
      r.size ??= buf.length;
      this.save();
      this.pruneBlobs();
    } catch (err) {
      console.warn('[uploads] 存副本失败', (err as Error).message);
    }
  }

  /** 登记太多时删最早的（按时间的过期清理在 retention.ts：要先查有没有还在办的事项用到） */
  private prune() {
    if (this.recs.size <= MAX_RECS) return;
    const list = [...this.recs.entries()].sort((a, b) => a[1].at - b[1].at);
    let extra = list.length - MAX_RECS;
    for (const [k, r] of list) {
      if (extra-- <= 0) break;
      this.recs.delete(k);
      if (r.blob) fs.rmSync(path.join(this.blobDir, r.blob), { force: true });
    }
  }

  /**
   * 上传超过 keepMs 的（不删，给 retention.ts 先查引用）。视频的帧、时间线跟着视频走，不单独列出
   * （视频登记已经没了的帧 / 时间线单独列）
   */
  expired(now = Date.now(), keepMs = KEEP_MS): UploadRec[] {
    const owned = new Set<string>();
    for (const r of this.recs.values()) {
      for (const f of r.frames ?? []) owned.add(key(r.acc, f));
      if (r.timeline) owned.add(key(r.acc, r.timeline));
    }
    return [...this.recs.values()].filter((r) => now - r.at > keepMs && !owned.has(key(r.acc, r.path)));
  }

  /** 这个附件（视频连同帧、时间线）在 relay 上占的字节 */
  bytesOf(r: UploadRec): number {
    return this.group(r).reduce((s, x) => s + (x.blob ? fileSize(path.join(this.blobDir, x.blob)) : 0), 0);
  }

  private group(r: UploadRec): UploadRec[] {
    const out = [r];
    for (const p of [...(r.frames ?? []), ...(r.timeline ? [r.timeline] : [])]) {
      const x = this.get(r.acc, p);
      if (x) out.push(x);
    }
    return out;
  }

  /** relay 副本目录里没登记的文件（写到一半重启等）删掉 */
  sweepOrphans(dryRun = false): string[] {
    const names = new Set([...this.recs.values()].map((r) => r.blob).filter(Boolean));
    const gone: string[] = [];
    try {
      for (const f of fs.readdirSync(this.blobDir)) {
        if (names.has(f)) continue;
        gone.push(f);
        if (!dryRun) fs.rmSync(path.join(this.blobDir, f), { force: true });
      }
    } catch {}
    return gone;
  }

  /** 删掉登记和 relay 存的副本（视频连同帧、时间线），返回删掉的字节数 */
  drop(acc: string, p: string, save = true): number {
    const r = this.get(acc, p);
    if (!r) return 0;
    let bytes = 0;
    for (const x of this.group(r)) {
      if (x.blob) {
        const f = path.join(this.blobDir, x.blob);
        bytes += fileSize(f);
        fs.rmSync(f, { force: true });
      }
      this.recs.delete(key(x.acc, x.path));
    }
    if (save) this.flush();
    return bytes;
  }

  /** 副本太多时删最早的（登记还在：需要时再从电脑上取） */
  private pruneBlobs() {
    const withBlob = [...this.recs.values()].filter((r) => r.blob).sort((a, b) => b.at - a.at);
    let total = 0;
    for (const r of withBlob) {
      total += r.size ?? 0;
      if (total <= BLOB_TOTAL_MAX) continue;
      fs.rmSync(path.join(this.blobDir, r.blob!), { force: true });
      r.blob = undefined;
    }
  }

  /** 马上写盘（文件不大；relay 重启 / 部署前刚登记的也不丢） */
  private save() {
    this.flush();
  }

  flush() {
    this.prune();
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...this.recs.values()]));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn('[uploads] 保存失败', (err as Error).message);
    }
  }
}

const key = (acc: string, p: string) => `${acc}\0${p}`;
const fileSize = (f: string) => fs.statSync(f, { throwIfNoEntry: false })?.size ?? 0;

/** text 里出现了完整的 p（后面不是文件名里的字符） */
export function mentions(text: string, p: string): boolean {
  for (let i = text.indexOf(p); i >= 0; i = text.indexOf(p, i + 1)) if (!continues(text, i + p.length)) return true;
  return false;
}

/** 位置 j 上还是文件名的一部分（字母数字、- / \，或者后面跟着字母数字的点）：前面那段只是更长路径的一截 */
function continues(text: string, j: number): boolean {
  const c = text[j] ?? '';
  return /[\w\-\\/]/.test(c) || (c === '.' && /\w/.test(text[j + 1] ?? ''));
}

/** 把文字里的路径换掉（长的先换，见 mentioned） */
export function replacePaths(text: string, map: [string, string][]): string {
  let out = text;
  for (const [from, to] of [...map].sort((a, b) => b[0].length - a[0].length)) {
    let res = '';
    let at = 0;
    for (let i = out.indexOf(from); i >= 0; i = out.indexOf(from, i + from.length)) {
      if (continues(out, i + from.length)) continue; // 只是更长路径的一截
      res += out.slice(at, i) + to;
      at = i + from.length;
    }
    out = res + out.slice(at);
  }
  return out;
}
