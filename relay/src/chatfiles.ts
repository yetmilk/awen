// Awen 往聊天里发电脑上的文件（post_message 的 files）：问有这个文件的电脑（send_files，见 agent/src/sendfiles.ts），登记成成品，
// 消息里只留 id（网页按 /api/media/<id> 的签名链接看、下载，和事项交的成品同一套）。server.ts 只做接线。
import type { DeliverItem, SendFileReq } from '../../shared/protocol';
import { CHAT_FILE_MAX, CHAT_FILES_MAX, officeFile, privateFile } from '../../shared/chatfiles';

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/**
 * 用户这一轮打的字里有没有这个完整路径。前后不能还连着文件名能用的字（/a/key 不算提到 /a/key备份.txt），
 * 后面是空格时要看不出文件名还没完（/a/私密 不算提到“/a/私密 报告.txt”）。用户写 ~/x、这里给的是展开后的也算。
 */
export function namedByUser(typed: string | undefined, p: string): boolean {
  const s = String(typed ?? '');
  if (p.length < 4) return false;
  const home = /^(?:\/Users|\/home)\/[^/]+(\/.+)$/.exec(p)?.[1];
  for (const x of home ? [p, `~${home}`] : [p])
    for (let i = s.indexOf(x); i >= 0; i = s.indexOf(x, i + 1)) {
      const before = s[i - 1] ?? ' ';
      const after = s.slice(i + x.length);
      if (/[\w.~\\/-]/.test(before)) continue;
      if (/["'`“‘「《]/.test(before) ? /^["'`”’」》]/.test(after) : !/^([\p{L}\p{N}_\\/~-]|\.[\p{L}\p{N}])/u.test(after) && !/^ +[^\s/]*\.[A-Za-z0-9]{1,8}(?![\w/])/.test(after)) return true;
    }
  return false;
}

/** post_message 的 files → 发给电脑端的请求 */
export function fileReqs(v: unknown, typed?: string): SendFileReq[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new Error('files 要写成数组');
  if (v.length > CHAT_FILES_MAX) throw new Error(`一条消息最多带 ${CHAT_FILES_MAX} 个文件`);
  return v.map((x) => {
    const p = str(typeof x === 'string' ? x : x?.path, 1000);
    if (!p) throw new Error('files 里每个都要写 path（电脑上的完整路径）');
    const name = str(x?.name, 120);
    const caption = str(x?.caption, 200);
    return { path: p, ...(name ? { name } : {}), ...(caption ? { caption } : {}), ...(namedByUser(typed, p) ? { named: true } : {}) };
  });
}

export interface SendMachine {
  name: string;
  online: boolean;
  /** 电脑端认不认 send_files */
  able: boolean;
  ask: (files: SendFileReq[], ms: number) => Promise<{ items: DeliverItem[]; errors: string[]; missing?: boolean }>;
}

/** 问所有电脑一共最多等多久：比 Awen 工具调用的超时（agent supervisor.ts 的 30 秒）短，免得它以为没发、重发一遍 */
const ASK_MS = 25_000;

/** 挨个问电脑（当前电脑在前）：这台上没有就问下一台；都不行时抛出原因 */
export async function askFiles<M extends SendMachine>(files: SendFileReq[], list: M[], total = ASK_MS): Promise<{ machine: M; items: DeliverItem[] }> {
  let why = '';
  const end = Date.now() + total;
  for (const m of list.filter((x) => x.online && x.able)) {
    const left = end - Date.now();
    if (left < 500) {
      why ||= '等电脑准备文件超时了';
      break;
    }
    let r: Awaited<ReturnType<SendMachine['ask']>>;
    try {
      r = await m.ask(files, left);
    } catch (err) {
      why ||= `「${m.name}」${(err as Error).message}`;
      continue;
    }
    if (!r.errors?.length && r.items?.length === files.length) return { machine: m, items: r.items };
    // 不是“没有这个文件”的原因更有用（不让发、太大）
    const text = `「${m.name}」${(r.errors ?? []).join('；') || '没有给出文件'}`;
    if (!r.missing) throw new Error(`文件没发出去，这条消息也没发：${text}`);
    why ||= text;
  }
  const off = list.filter((x) => !x.online).map((x) => x.name);
  const old = list.filter((x) => x.online && !x.able).map((x) => x.name);
  throw new Error(`文件没发出去，这条消息也没发：${[why, off.length ? `「${off.join('」「')}」不在线` : '', old.length ? `「${old.join('」「')}」的电脑端是旧版，还不能发文件` : ''].filter(Boolean).join('；') || '没有可用的电脑'}`);
}

/** agent 的成品快照目录里的路径（源码版 agent/.local/deliverables/…，安装包版 <agent-home>/local/deliverables/…） */
export const inSnapshotDir = (p: string) =>
  /^([A-Za-z]:[\\/]|\/)/.test(p) && !p.includes('\0') && /[\\/]\.?local[\\/]deliverables[\\/]/.test(p) && !/(^|[\\/])\.\.([\\/]|$)/.test(p);

/** 电脑端给的一个“只能下载”的文件：类型和长度检查（图片、视频走 deliver.ts 的 cleanItem） */
export function cleanFile(x: DeliverItem): DeliverItem | null {
  const p = str(x?.path, 1000);
  const size = Number(x?.size);
  if (x?.kind !== 'file' || !/^([A-Za-z]:[\\/]|\/)/.test(p) || !(size > 0 && size <= CHAT_FILE_MAX)) return null;
  return {
    kind: 'file', name: fileName(x.name) || p.split(/[\\/]/).pop()!, path: p, size,
    ...(str(x.caption, 200) ? { caption: str(x.caption, 200) } : {}),
    ...(/^[0-9a-f]{64}$/.test(str(x.hash, 64)) ? { hash: str(x.hash, 64) } : {}),
  };
}

// 事项的办公文件必须来自成品快照，名称也要符合电脑端的限制。
export function taskFile(x: DeliverItem): DeliverItem {
  if (typeof x.name !== 'string' || privateFile(x.name)) throw new Error('不能交隐藏文件、密钥或配置文件');
  if (!officeFile(x.name)) throw new Error('不支持这种办公文件类型');
  if (!inSnapshotDir(String(x.path ?? ''))) throw new Error('文件不在成品快照目录内');
  const file = cleanFile(x);
  if (!file || !officeFile(file.name)) throw new Error(`文件名无效或大小超限（最大 ${CHAT_FILE_MAX / 1048576}MB）`);
  return file;
}

const fileName = (n: unknown) => str(n, 300).split(/[\\/]/).pop()!.replace(/[\x00-\x1f"]/g, '_');

const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

/** 按扩展名识别可直接点播的音频 MIME */
export function audioMime(name: string): string | undefined {
  const ext = /\.[^./\\]+$/.exec(String(name ?? '').toLowerCase())?.[0];
  return ext ? AUDIO_MIME[ext] : undefined;
}

const dispositionName = (name: string) => {
  const n = fileName(name) || 'file';
  const ascii = n.replace(/[^\x20-\x7e]|[%\\]/g, '_');
  const utf8 = encodeURIComponent(n).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `filename="${ascii}"; filename*=UTF-8''${utf8}`;
};

/** 下载时的响应头：一律当附件下载，不在本站的地址下打开（里面可能是网页、脚本） */
export function downloadHeaders(name: string): Record<string, string> {
  return {
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; ${dispositionName(name)}`,
    'content-security-policy': 'sandbox',
  };
}

/** 聊天里 kind=file 的响应头：音频未指定 download=1 时返回音频 MIME + inline 供网页 <audio> 点播；其余一律当附件下载 */
export function fileHeaders(name: string, forceDownload = false): Record<string, string> {
  const mime = !forceDownload ? audioMime(name) : undefined;
  if (!mime) return downloadHeaders(name);
  return {
    'content-type': mime,
    'content-disposition': `inline; ${dispositionName(name)}`,
    'content-security-policy': 'sandbox',
  };
}

/** 聊天记录里（给 Awen 看的）附的文件 */
export const mediaNote = (list?: DeliverItem[]) => (list?.length ? `（这条附了：${list.map((x) => x.name).join('、')}）` : '');
