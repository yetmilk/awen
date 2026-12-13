// 用户消息里的附件（relay 和 agent 共用；网页端 app.js 的 withAttachments 写、userAttachments 读同样的格式）。
// 网页把上传结果写在消息末尾：
//   📎 附件：
//   - 图片 `电脑上的路径`
//   - 视频 `路径`（时长 12 秒；关键帧：`帧1`、`帧2`）            ← 旧版电脑端（均匀截 8 张）
//   - 视频 `路径`（时长 12 秒；时间线：`…-frames/时间线.md`；…） ← 新版：帧和时间线在同一个文件夹，relay 按登记找帧
//   - 文件 `路径`

export const ATT_MARK = '\n\n📎 附件：';

export interface Attachment {
  kind: 'image' | 'video' | 'file';
  path: string;
  /** 视频的关键帧（图片）：旧格式写在这一行里的 */
  frames: string[];
  /** 视频的时间线.md（新格式） */
  timeline?: string;
  /** 原样的这一行 */
  line: string;
}

const KIND: Record<string, Attachment['kind']> = { 图片: 'image', 视频: 'video', 文件: 'file' };

/** 找出一段文字里的附件行（可以有好几段附件：秘书一轮里用户发了几条消息） */
export function parseAttachments(text: string): Attachment[] {
  const out: Attachment[] = [];
  for (const m of String(text ?? '').matchAll(/^- (图片|视频|文件) `([^`\n]+)`(.*)$/gm)) {
    const rest = m[1] === '视频' ? [...m[3].matchAll(/`([^`\n]+)`/g)].map((x) => x[1]) : [];
    const timeline = rest.find((p) => /\.md$/i.test(p));
    out.push({ kind: KIND[m[1]], path: m[2], frames: rest.filter((p) => p !== timeline), ...(timeline ? { timeline } : {}), line: m[0] });
  }
  return out;
}

/** 一轮里给秘书 / 负责 AI 直接看的视频帧最多几张（几段视频平分） */
export const VIDEO_MODEL_FRAMES = 40;
export const TIMELINE_NAME = '时间线.md';

/** 01:05.3 */
export function clock(t: number): string {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}

/** 视频帧的文件名带时间：f007-01m05.3s.jpg */
export function frameName(k: number, t: number): string {
  const m = Math.floor(t / 60);
  return `f${String(k).padStart(3, '0')}-${String(m).padStart(2, '0')}m${(t - m * 60).toFixed(1).padStart(4, '0')}s.jpg`;
}

/** 从帧文件名读出时间（秒），读不出是 undefined */
export function frameTime(file: string): number | undefined {
  const m = /f\d{3}-(\d+)m([\d.]+)s\.jpg$/.exec(file);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}

/** 从 list 里均匀挑 n 个（保持顺序） */
export function spread<T>(list: T[], n: number): T[] {
  if (list.length <= n) return [...list];
  return Array.from({ length: n }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / n)]);
}

/** 视频附件那一行（网页 app.js 的 withAttachments 也按这个写） */
export function videoLine(r: { path: string; duration?: number; frames?: string[]; timeline?: string; transcript?: string }): string {
  const sec = r.duration ? `时长 ${r.duration} 秒` : '';
  if (r.timeline) {
    const talk: Record<string, string> = { done: '旁白已转文字', pending: '旁白正在转文字', none: '没有说话声', no_audio: '没有声音', unavailable: '没转文字', failed: '转文字失败' };
    const extra = [sec, `时间线：\`${r.timeline}\``, `${r.frames?.length ?? 0} 张帧`, talk[r.transcript ?? ''] ?? ''].filter(Boolean).join('；');
    return `- 视频 \`${r.path}\`（${extra}）`;
  }
  const extra = [sec, r.frames?.length ? `关键帧：${r.frames.map((f) => `\`${f}\``).join('、')}` : '没有截到关键帧'].filter(Boolean).join('；');
  return `- 视频 \`${r.path}\`（${extra}）`;
}

/** 一段文字里所有附件，重新拼成一个附件块（没有附件时是空字符串） */
export function attachmentBlock(text: string): string {
  const seen = new Set<string>();
  const lines = parseAttachments(text)
    .filter((a) => !seen.has(a.path) && seen.add(a.path))
    .map((a) => a.line);
  return lines.length ? `${ATT_MARK}\n${lines.join('\n')}` : '';
}

/**
 * 要直接给模型看的图片路径：图片本身，视频取几张关键帧（均匀挑，最多 perVideo 张）。去重，最多 max 张。
 */
export function imagePaths(atts: Attachment[], max = 6, perVideo = 3): string[] {
  const out: string[] = [];
  const add = (p: string) => {
    if (out.length < max && !out.includes(p)) out.push(p);
  };
  for (const a of atts) if (a.kind === 'image') add(a.path);
  for (const a of atts) {
    if (a.kind !== 'video' || !a.frames.length) continue;
    const n = Math.min(perVideo, a.frames.length);
    for (let i = 0; i < n; i++) add(a.frames[Math.floor(((i + 0.5) * a.frames.length) / n)]);
  }
  return out;
}

/** 模型能直接看的图片格式（Claude API 支持的） */
export const MODEL_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ModelImageType = (typeof MODEL_IMAGE_TYPES)[number];

/** 一张图最多多大（Claude API 单张 5MB，留余量） */
export const MODEL_IMAGE_MAX = 3.5 * 1024 * 1024;
/** 一轮所有图片加起来最多多大（base64 后还要放进一条 WebSocket 消息，relay 上限 16MB） */
export const MODEL_IMAGES_TOTAL_MAX = 9 * 1024 * 1024;

/** 按文件头认图片格式（扩展名可能不对：有的手机把 JPEG 存成 .png）；认不出就是 undefined */
export function sniffImage(buf: Buffer): ModelImageType | undefined {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return undefined;
}

/** block 里有、text 里还没提到的附件行，拼成附件块（全都提到了就是空字符串） */
export function missingAttachments(block: string, text: string): string {
  const lines = parseAttachments(block)
    .filter((a) => !text.includes(a.path))
    .map((a) => a.line);
  return lines.length ? `${ATT_MARK}\n${lines.join('\n')}` : '';
}

/** 截短一段带附件的文字：只截正文，附件块留着 */
export function clipKeepingAttachments(text: string, max: number, clip: (s: string, n: number) => string): string {
  const block = attachmentBlock(text);
  if (!block) return clip(text, max);
  // 几条消息连在一起时每条后面都可能有附件：正文去掉所有附件行和标记，附件合成一块放最后
  const body = text
    .split(ATT_MARK)
    .join('\n')
    .split('\n')
    .filter((l) => !parseAttachments(l).length)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clip(body, Math.max(200, max - block.length)) + block;
}
