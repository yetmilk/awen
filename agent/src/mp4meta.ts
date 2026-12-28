// 无 ffmpeg 时的轻量视频兼容辅助（零外部依赖）：
// - 嗅探浏览器原生可直播的 MP4 / M4V（ftyp box）与 WebM（EBML 头），识别坏文件或非直播格式；
// - 对 MP4/M4V 按 box 偏移只读解析 moov -> mvhd（时长）与 trak/tkhd（宽高），不把整段大视频读进内存。
import fs from 'node:fs';

export type DirectVideoMime = 'video/mp4' | 'video/webm';

const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MAX_TOP_BOXES = 512;

/** 识别文件头是否为浏览器可直接播放的 MP4 / M4V 或 WebM */
export function sniffDirectVideo(file: string): DirectVideoMime | undefined {
  const head = Buffer.alloc(16);
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return undefined;
  }
  try {
    const n = fs.readSync(fd, head, 0, 16, 0);
    if (n >= 12 && head.toString('latin1', 4, 8) === 'ftyp') {
      const brand = head.toString('latin1', 8, 12);
      // 排除明显的纯音频/图片 ISO BMFF 品牌（如 M4A / HEIC / AVIF）
      if (/^(?:M4A |heic|heix|mif1|msf1|avif|avis)$/i.test(brand)) return undefined;
      return 'video/mp4';
    }
    if (n >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
      return /\.webm$/i.test(file) ? 'video/webm' : undefined;
    }
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

function readBoxHeader(buf: Buffer, offset: number, end: number): { type: string; start: number; size: number; headerSize: number } | undefined {
  if (offset + 8 > end) return undefined;
  let size = buf.readUInt32BE(offset);
  const type = buf.toString('latin1', offset + 4, offset + 8);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > end) return undefined;
    const big = buf.readBigUInt64BE(offset + 8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    size = Number(big);
    headerSize = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < headerSize || offset + size > end) return undefined;
  return { type, start: offset, size, headerSize };
}

function parseMvhd(buf: Buffer, start: number, end: number): number | undefined {
  if (start + 20 > end) return undefined;
  const ver = buf[start];
  if (ver === 0) {
    if (start + 20 > end) return undefined;
    const timescale = buf.readUInt32BE(start + 12);
    const duration = buf.readUInt32BE(start + 16);
    if (timescale > 0 && duration > 0) return Math.round((duration / timescale) * 10) / 10;
  } else if (ver === 1) {
    if (start + 32 > end) return undefined;
    const timescale = buf.readUInt32BE(start + 20);
    const duration = Number(buf.readBigUInt64BE(start + 24));
    if (timescale > 0 && duration > 0 && Number.isFinite(duration)) return Math.round((duration / timescale) * 10) / 10;
  }
  return undefined;
}

function parseTkhd(buf: Buffer, start: number, end: number): { width: number; height: number } | undefined {
  if (start + 84 > end) return undefined;
  const ver = buf[start];
  const off = ver === 1 ? start + 88 : start + 76;
  if (off + 8 > end) return undefined;
  // 16.16 定点数
  const width = Math.round(buf.readUInt32BE(off) / 65536);
  const height = Math.round(buf.readUInt32BE(off + 4) / 65536);
  if (width > 0 && height > 0) return { width, height };
  return undefined;
}

/** 从 MP4 缓冲的 moov 块提取时长与视频轨宽高（纯解析，失败返回空对象） */
export function parseMoov(moov: Buffer): { duration?: number; width?: number; height?: number } {
  let duration: number | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let pos = 0;
  while (pos + 8 <= moov.length) {
    const box = readBoxHeader(moov, pos, moov.length);
    if (!box) break;
    const bodyStart = box.start + box.headerSize;
    const bodyEnd = box.start + box.size;
    if (box.type === 'mvhd' && duration === undefined) {
      duration = parseMvhd(moov, bodyStart, bodyEnd);
    } else if (box.type === 'trak' && (!width || !height)) {
      let tpos = bodyStart;
      while (tpos + 8 <= bodyEnd) {
        const sub = readBoxHeader(moov, tpos, bodyEnd);
        if (!sub) break;
        if (sub.type === 'tkhd') {
          const dim = parseTkhd(moov, sub.start + sub.headerSize, sub.start + sub.size);
          if (dim) {
            width = dim.width;
            height = dim.height;
          }
          break;
        }
        tpos += sub.size;
      }
    }
    pos += box.size;
  }
  return {
    ...(duration && duration > 0 ? { duration } : {}),
    ...(width && height ? { width, height } : {}),
  };
}

/** 流式定位并读取 MP4 文件的 moov atom，返回可选的时长与宽高（不抛错） */
export function probeMp4Meta(file: string): { duration?: number; width?: number; height?: number } {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return {};
  }
  try {
    const fileSize = fs.fstatSync(fd).size;
    const hdr = Buffer.alloc(16);
    let offset = 0;
    for (let i = 0; i < MAX_TOP_BOXES && offset + 8 <= fileSize; i++) {
      const n = fs.readSync(fd, hdr, 0, Math.min(16, fileSize - offset), offset);
      if (n < 8) break;
      let size = hdr.readUInt32BE(0);
      const type = hdr.toString('latin1', 4, 8);
      let headerSize = 8;
      if (size === 1) {
        if (n < 16) break;
        const big = hdr.readBigUInt64BE(8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
        size = Number(big);
        headerSize = 16;
      } else if (size === 0) {
        size = fileSize - offset;
      }
      if (size < headerSize || offset + size > fileSize) break;
      if (type === 'moov') {
        const bodyLen = size - headerSize;
        if (bodyLen <= 0 || bodyLen > MAX_MOOV_BYTES) return {};
        const buf = Buffer.alloc(bodyLen);
        const got = fs.readSync(fd, buf, 0, bodyLen, offset + headerSize);
        if (got < bodyLen) return {};
        return parseMoov(buf);
      }
      offset += size;
    }
    return {};
  } catch {
    return {};
  } finally {
    fs.closeSync(fd);
  }
}
