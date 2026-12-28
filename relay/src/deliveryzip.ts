import { REPORT_FILES_MAX, officeFile } from '../../shared/chatfiles';
import fs from 'node:fs';
import { zipSync } from 'fflate';
import type { ArtifactStore } from './artifacts';
import type { DeliverStore } from './deliver';

// 只收本账号已登记的成品。不接受路径，不向电脑发起任意读文件请求。
export function deliveryZip(acc: string, items: unknown, media: DeliverStore, art: ArtifactStore) {
  if (!Array.isArray(items) || !items.length || items.length > REPORT_FILES_MAX) throw Error(`一次可下载 1 至 ${REPORT_FILES_MAX} 件成品`);
  const files: Record<string, Uint8Array> = {};
  let left = 64 * 1024 * 1024;
  for (const x of items) {
    const id = String(x?.id ?? '');
    const r = media.get(id);
    const a = art.get(id);
    let data: Buffer | null = null;
    let name = '',
      ext = '';
    if (r?.acc === acc) {
      const blob = media.readBlob(r, 'file');
      if (blob) {
        if (blob.size > left) throw Error('打包超过 64 MB，请逐件下载');
        data = fs.readFileSync(blob.file);
        name = r.name;
        ext = r.kind === 'markdown' ? 'md' : r.kind === 'video' ? 'mp4' : blob.mime.split('/')[1]?.split(';')[0] || 'bin';
        if (!/^(md|mp4|jpeg|jpg|png|webp|gif|avif)$/i.test(ext)) ext = 'bin';
        if (r.kind === 'file' && officeFile(name)) ext = name.split('.').pop()!;
      }
    } else if (a?.acc === acc && Number.isSafeInteger(x.version)) {
      data = art.read(a, x.version);
      name = a.title + '-v' + x.version;
      ext = 'html';
    }
    if (!data) throw Error('该成品未就绪或已过期，请刷新后重试');
    left -= data.length;
    if (left < 0) throw Error('打包超过 64 MB，请逐件下载');
    const safe = name
      .split(/[\\/]/)
      .at(-1)!
      .replace(/\.[a-z0-9]{1,6}$/i, '')
      .replace(/[^\p{L}\p{N} _-]/gu, '_')
      .slice(0, 80);
    files[Object.keys(files).length + 1 + '-' + (safe || '成品') + '.' + ext] = data;
  }
  return zipSync(files, { level: 0 });
}
