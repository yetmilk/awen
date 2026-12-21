// 收件箱的 HTTP 入口（方案见 docs/proposals/inbox/README.md）：
//  - POST /api/inbox/hook/<接入令牌>（或 Authorization: Bearer <接入令牌>）：外部服务推进来，算“外部”；
//  - POST /api/inbox（登录令牌）：手机分享、电脑快捷收集、网页手动投，算“你本人”；
//  - POST /api/inbox/blob?name=（登录令牌）：大文件先一个个传上来（边收边存盘），再在 /api/inbox 里用 blobs 引用；
//  - GET /api/inbox/file?id=&n=&token=：看原件（<img> 带不了请求头，令牌放在地址里）。
// 请求体：JSON { text, from?, title?, url?, source?, via?, files?: [{ name, mime, data: base64 }], blobs?: [id] }；
// 纯文字（text/plain）；或者直接是一个文件（?name= 文件名，?text= 附一句）。飞书事件订阅：回 challenge，消息事件取出文字。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { INBOX, safeName, type AddInput, type Inbox, type StoredItem } from './inbox';
import type { InboxTokens } from './inboxtokens';
import type { InboxVia } from '../../shared/inbox';

export interface InboxHttpDeps {
  inbox: Inbox;
  tokens: InboxTokens;
  /** 登录令牌 → 账号 id */
  session: (token: string | null) => string | undefined;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** 账号时区的日期（限流按天） */
  day: (acc: string) => string;
  /** 收下了：广播、看要不要叫 Awen */
  added: (acc: string, item: StoredItem) => void;
  /** 账号还能用（停用的不收） */
  active: (acc: string) => boolean;
  /** 临时文件放哪（默认系统临时目录） */
  tmpDir?: string;
}

const bearer = (req: http.IncomingMessage) => {
  const h = String(req.headers.authorization ?? '');
  return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : null;
};

/** 暂存的大文件：blob id → 文件（10 分钟内要用掉） */
const blobs = new Map<string, { acc: string; file: string; name: string; mime: string; at: number }>();
function sweepBlobs(now = Date.now()) {
  for (const [id, b] of blobs) if (now - b.at > 30 * 60_000) { try { fs.rmSync(b.file, { force: true }); } catch {} blobs.delete(id); }
}

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

/** 收请求体：超过 max 就断开；toFile 给了就边收边存盘 */
async function body(req: http.IncomingMessage, max: number, toFile?: string): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  const out = toFile ? fs.createWriteStream(toFile) : undefined;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max) throw new HttpError(413, `太大了（最大 ${Math.round(max / 1024 / 1024)}MB）`);
      if (out) { if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r())); }
      else chunks.push(chunk as Buffer);
    }
  } catch (err) {
    out?.destroy();
    if (toFile) try { fs.rmSync(toFile, { force: true }); } catch {}
    throw err;
  }
  if (out) await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
  return Buffer.concat(chunks);
}

/** 飞书事件：消息里的文字 */
function feishuText(j: any): { text: string; from?: string } | undefined {
  const ev = j?.event;
  if (!ev?.message) return undefined;
  let text = '';
  try {
    const c = JSON.parse(ev.message.content ?? '{}');
    text = typeof c.text === 'string' ? c.text : JSON.stringify(c).slice(0, 4000);
  } catch { text = String(ev.message.content ?? ''); }
  const from = ev.sender?.sender_id?.user_id ?? ev.sender?.sender_id?.open_id;
  return { text, ...(from ? { from: String(from) } : {}) };
}

const VIAS: InboxVia[] = ['share', 'hotkey', 'manual'];

/** 把请求变成要收的一条 */
async function parse(req: http.IncomingMessage, url: URL, acc: string, self: boolean, deps: InboxHttpDeps): Promise<AddInput | { challenge: string }> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const maxFile = self ? INBOX.selfFileMax : INBOX.fileMax;
  const base = { via: (self ? (VIAS.includes(url.searchParams.get('via') as InboxVia) ? url.searchParams.get('via') : 'manual') : 'hook') as InboxVia, trust: self ? 'self' as const : 'external' as const };
  const q = (k: string) => url.searchParams.get(k) ?? undefined;
  if (type === 'application/json' || type === '') {
    const raw = await body(req, Math.ceil(maxFile * 1.4) + 64 * 1024);
    let j: any;
    try { j = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw new HttpError(400, '请求体不是 JSON'); }
    if (!self && typeof j.challenge === 'string' && (j.type === 'url_verification' || !j.text)) return { challenge: j.challenge };
    const fs1 = !self ? feishuText(j) : undefined;
    const files = Array.isArray(j.files) ? j.files.slice(0, INBOX.filesMax + 1).map((f: any) => ({ name: String(f?.name ?? 'file'), mime: String(f?.mime ?? ''), data: Buffer.from(String(f?.data ?? ''), 'base64') })) : [];
    const staged = self && Array.isArray(j.blobs) ? j.blobs.map((id: unknown) => {
      const b = blobs.get(String(id));
      if (!b || b.acc !== acc) throw new HttpError(400, '文件找不到了（超过 30 分钟没用），重新传一次');
      blobs.delete(String(id));
      return { name: b.name, mime: b.mime, tmp: b.file };
    }) : [];
    return {
      ...base,
      ...(self && VIAS.includes(j.via) ? { via: j.via } : {}),
      text: fs1?.text ?? (typeof j.text === 'string' ? j.text : ''),
      from: fs1?.from ?? (typeof j.from === 'string' ? j.from : undefined),
      title: typeof j.title === 'string' ? j.title : undefined,
      url: typeof j.url === 'string' ? j.url : undefined,
      ...(self && typeof j.source === 'string' ? { source: j.source } : {}),
      files: [...files, ...staged],
    };
  }
  if (type === 'text/plain') {
    const raw = await body(req, INBOX.textMax * 4);
    return { ...base, text: raw.toString('utf8'), from: q('from'), title: q('title'), ...(self && q('source') ? { source: q('source') } : {}) };
  }
  // 直接是一个文件
  const tmp = path.join(deps.tmpDir ?? os.tmpdir(), `inbox-${crypto.randomBytes(8).toString('hex')}`);
  await body(req, maxFile, tmp);
  return { ...base, text: q('text') ?? '', from: q('from'), title: q('title'), ...(self && q('source') ? { source: q('source') } : {}), files: [{ name: safeName(q('name') ?? String(req.headers['x-filename'] ?? 'file')), mime: type, tmp }] };
}

function take(acc: string, input: AddInput, deps: InboxHttpDeps): StoredItem {
  try {
    const item = deps.inbox.add(acc, input, Date.now());
    deps.added(acc, item);
    return item;
  } catch (err) {
    for (const f of input.files ?? []) if (f.tmp) try { fs.rmSync(f.tmp, { force: true }); } catch {}
    throw err instanceof HttpError ? err : new HttpError(400, (err as Error).message);
  }
}

/** 不用登录令牌的那几个（外部推送、看原件）；处理了返回 true */
export async function handleInboxPublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: InboxHttpDeps): Promise<boolean> {
  const p = url.pathname;
  try {
    if (p === '/api/inbox/file' && (req.method === 'GET' || req.method === 'HEAD')) {
      const acc = deps.session(bearer(req) ?? url.searchParams.get('token'));
      if (!acc) return deps.json(res, 401, { error: '未登录' }), true;
      const x = deps.inbox.get(acc, url.searchParams.get('id') ?? '');
      const f = x?.files[Number(url.searchParams.get('n'))];
      const file = f && deps.inbox.filePath(acc, f);
      if (!f || !file || !fs.existsSync(file)) return deps.json(res, 404, { error: '没有这个文件' }), true;
      const inline = /^(image|video|audio)\//.test(f.mime) || f.mime === 'application/pdf' || /^text\/plain/.test(f.mime);
      const headers: http.OutgoingHttpHeaders = {
        'content-type': /^text\/html|svg/i.test(f.mime) ? 'application/octet-stream' : f.mime, // 网页、svg 不在本站打开（防脚本）
        'content-length': String(f.size),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=86400',
        'content-disposition': `${inline && url.searchParams.get('dl') !== '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      };
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end(), true;
      fs.createReadStream(file).pipe(res);
      return true;
    }
    if (req.method === 'POST' && (p === '/api/inbox/hook' || p.startsWith('/api/inbox/hook/'))) {
      const tok = deps.tokens.verify(p.startsWith('/api/inbox/hook/') ? decodeURIComponent(p.slice('/api/inbox/hook/'.length)) : bearer(req));
      if (!tok || !deps.active(tok.acc)) return deps.json(res, 401, { error: '接入令牌无效或已吊销' }), true;
      const limited = deps.tokens.hit(tok.id, Date.now(), deps.day(tok.acc));
      if (limited) return deps.json(res, 429, { error: limited }), true;
      const input = await parse(req, url, tok.acc, false, deps);
      if ('challenge' in input) return deps.json(res, 200, { challenge: input.challenge }), true;
      const item = take(tok.acc, { ...input, source: tok.name, tokenId: tok.id }, deps);
      deps.json(res, 200, { ok: true, id: item.id });
      return true;
    }
  } catch (err) {
    if (res.headersSent) return res.destroy(), true;
    deps.json(res, err instanceof HttpError ? err.status : 400, { error: (err as Error).message });
    return true;
  }
  return false;
}

/** 登录后的那几个；处理了返回 true */
export async function handleInboxApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string, deps: InboxHttpDeps): Promise<boolean> {
  const route = `${req.method} ${url.pathname}`;
  try {
    if (route === 'POST /api/inbox/blob') {
      sweepBlobs();
      const name = safeName(url.searchParams.get('name') ?? 'file');
      const tmp = path.join(deps.tmpDir ?? os.tmpdir(), `inbox-${crypto.randomBytes(8).toString('hex')}`);
      await body(req, INBOX.selfFileMax, tmp);
      const id = crypto.randomBytes(9).toString('base64url');
      blobs.set(id, { acc, file: tmp, name, mime: String(req.headers['content-type'] ?? '').split(';')[0].trim() || 'application/octet-stream', at: Date.now() });
      deps.json(res, 200, { blob: id });
      return true;
    }
    if (route === 'POST /api/inbox') {
      const input = await parse(req, url, acc, true, deps);
      if ('challenge' in input) throw new HttpError(400, '不支持');
      const item = take(acc, input, deps);
      deps.json(res, 200, { ok: true, id: item.id });
      return true;
    }
  } catch (err) {
    if (res.headersSent) return res.destroy(), true;
    deps.json(res, err instanceof HttpError ? err.status : 400, { error: (err as Error).message });
    return true;
  }
  return false;
}
