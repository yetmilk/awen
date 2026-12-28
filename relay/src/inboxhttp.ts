// 收件箱的 HTTP 入口（方案见 docs/proposals/inbox/README.md）：
//  - POST /api/inbox/hook/<接入令牌>（或 Authorization: Bearer <接入令牌>）：外部服务推进来，算“外部”；
//    带 key（外部编号）的在同一个令牌里去重、更新，state 写 done / withdrawn 标处理完、撤回。给接入方看的说明：relay/public/inbox-api.md；
//  - GET /api/inbox/doc：那份说明（不用登录，地址换成这台的）；
//  - POST /api/inbox（登录令牌）：手机分享、电脑快捷收集、网页手动投，算“你本人”；
//  - POST /api/inbox/blob?name=（登录令牌）：大文件先一个个传上来（边收边存盘），再在 /api/inbox 里用 blobs 引用；
//  - GET /api/inbox/file?id=&n=&token=：看原件（<img> 带不了请求头，令牌放在地址里）。
// 请求体：JSON { text, from?, title?, url?, source?, via?, files?: [{ name, mime, data: base64 }], blobs?: [id] }；
// 纯文字（text/plain）；或者直接是一个文件（?name= 文件名，?text= 附一句）。飞书事件订阅：回 challenge，消息事件取出文字。
import { presentation, slides } from './slides';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type http from 'node:http';
import { INBOX, InboxError, clip, safeName, sizeText, type AddInput, type Inbox, type PushInput, type StoredItem } from './inbox';
import type { InboxTokens } from './inboxtokens';
import type { InboxPushResult, InboxVia } from '../../shared/inbox';

export interface InboxHttpDeps {
  inbox: Inbox;
  tokens: InboxTokens;
  /** 登录令牌 → 账号 id */
  session: (token: string | null) => string | undefined;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  /** 账号时区的日期（限流按天） */
  day: (acc: string) => string;
  /** 离账号时区的明天还有几秒（429 的 Retry-After） */
  dayLeft: (acc: string) => number;
  /** 外部推一条（inboxhub.ts） */
  push: (acc: string, input: PushInput) => { item: StoredItem; result: InboxPushResult };
  /** 对外的地址（接入说明里用；没配就用请求里的） */
  baseUrl: string;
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

/** 纯文字的请求体上限（超过 INBOX.textMax 字的部分会截掉并告诉调用方） */
const PLAIN_MAX = 1024 * 1024;
const DOC = fileURLToPath(new URL('../public/inbox-api.md', import.meta.url));

/** 不收了：剩下的读几秒丢掉（马上断开对方就看不到报错），还没传完就断 */
function drain(req: http.IncomingMessage) {
  const t = setTimeout(() => req.destroy(), 5000);
  t.unref();
  for (const e of ['end', 'close']) req.once(e, () => clearTimeout(t));
  req.resume();
}

/** 收请求体：超过 max 就不收了；toFile 给了就边收边存盘 */
async function body(req: http.IncomingMessage, max: number, toFile?: string): Promise<Buffer> {
  const over = () => new InboxError(413, 'too_large', `太大了（整个请求最大 ${sizeText(max)}）`);
  if (Number(req.headers['content-length']) > max) { drain(req); throw over(); }
  let size = 0;
  const chunks: Buffer[] = [];
  const out = toFile ? fs.createWriteStream(toFile) : undefined;
  try {
    // 默认提前退出会把连接断掉，对方就看不到 413；剩下的交给 drain
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > max) throw over();
      if (out) { if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r())); }
      else chunks.push(chunk as Buffer);
    }
  } catch (err) {
    out?.destroy();
    if (!req.destroyed) drain(req);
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

/** 文字字段：数字也收；没写 / null 是没传（更新时保持不变） */
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
/** 外部编号：太长不能截（截了会和别的撞上） */
function keyOf(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  if (!s) throw new InboxError(400, 'bad_key', 'key 要是文字或数字，不能是空的');
  if (s.length > INBOX.keyMax) throw new InboxError(400, 'bad_key', `key 太长：最多 ${INBOX.keyMax} 字，你发了 ${s.length} 字`);
  return s;
}
function stateOf(v: unknown): PushInput['state'] {
  if (v == null || v === '') return undefined;
  if (v !== 'open' && v !== 'done' && v !== 'withdrawn') throw new InboxError(400, 'bad_state', 'state 只能是 open / done / withdrawn');
  return v;
}
function base64(f: any, warnings: string[]): Buffer {
  const s = String(f?.data ?? '');
  const name = safeName(String(f?.name ?? 'file'));
  if (/[^A-Za-z0-9+/=_\s-]/.test(s)) throw new InboxError(400, 'bad_file', `文件 ${name} 的 data 不是 base64（不要带 data:...;base64, 前缀）`);
  const buf = Buffer.from(s, 'base64');
  if (!buf.length) warnings.push(`文件 ${name} 是空的，没收`);
  return buf;
}

const VIAS: InboxVia[] = ['share', 'hotkey', 'manual'];

/** 把请求变成要收的一条 */
async function parse(req: http.IncomingMessage, url: URL, acc: string, self: boolean, deps: InboxHttpDeps): Promise<(PushInput & { warnings: string[] }) | { challenge: string }> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const maxFile = self ? INBOX.selfFileMax : INBOX.fileMax;
  const base = { via: (self ? (VIAS.includes(url.searchParams.get('via') as InboxVia) ? url.searchParams.get('via') : 'manual') : 'hook') as InboxVia, trust: self ? 'self' as const : 'external' as const };
  const q = (k: string) => url.searchParams.get(k) ?? undefined;
  const warnings: string[] = [];
  const ext = (j: any, content: boolean): Pick<PushInput, 'key' | 'state'> => {
    if (self) return {};
    const key = keyOf(j.key ?? q('key')), state = j.state ?? q('state');
    // 以前不带 key 的，state 是对方自己的字段：照旧收成新的一条，只提醒一句
    if (!key && content && state != null && state !== '' && state !== 'open') { warnings.push('没带 key，state 不起作用，当新的一条收了'); return {}; }
    return { key, state: stateOf(state) };
  };
  if (type === 'application/json' || type === '') {
    const raw = await body(req, Math.ceil(maxFile * 1.4) + 64 * 1024);
    let j: any;
    try { j = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw new InboxError(400, 'bad_json', '请求体不是 JSON'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new InboxError(400, 'bad_json', '请求体要是一个 JSON 对象');
    if (!self && typeof j.challenge === 'string' && (j.type === 'url_verification' || !j.text)) return { challenge: j.challenge };
    const fs1 = !self ? feishuText(j) : undefined;
    if (!fs1) for (const k of ['text', 'title', 'from', 'url']) if (j[k] && typeof j[k] === 'object') warnings.push(`${k} 要是文字，这次没收`);
    const files = Array.isArray(j.files) ? j.files.slice(0, INBOX.filesMax + 1).map((f: any) => ({ name: String(f?.name ?? 'file'), mime: String(f?.mime ?? ''), data: base64(f, warnings) })) : undefined;
    const staged = self && Array.isArray(j.blobs) ? j.blobs.map((id: unknown) => {
      const b = blobs.get(String(id));
      if (!b || b.acc !== acc) throw new InboxError(400, 'not_found', '文件找不到了（超过 30 分钟没用），重新传一次');
      blobs.delete(String(id));
      return { name: b.name, mime: b.mime, tmp: b.file };
    }) : [];
    return {
      ...base,
      ...(self && VIAS.includes(j.via) ? { via: j.via } : {}),
      ...ext(j, !!(fs1?.text || str(j.text)?.trim() || str(j.url)?.trim() || files?.some((f: { data: Buffer }) => f.data.length))),
      warnings,
      text: fs1?.text ?? str(j.text),
      from: fs1?.from ?? str(j.from),
      title: str(j.title),
      url: str(j.url),
      ...(self && typeof j.source === 'string' ? { source: j.source } : {}),
      files: files || staged.length ? [...(files ?? []), ...staged] : undefined,
    };
  }
  if (type === 'text/plain') {
    const raw = await body(req, PLAIN_MAX);
    return { ...base, ...ext({}, raw.length > 0), warnings, text: raw.length ? raw.toString('utf8') : undefined, url: q('url'), from: q('from'), title: q('title'), ...(self && q('source') ? { source: q('source') } : {}) };
  }
  // 直接是一个文件
  const tmp = path.join(deps.tmpDir ?? os.tmpdir(), `inbox-${crypto.randomBytes(8).toString('hex')}`);
  const more = ext({}, req.headers['content-length'] !== '0'); // 编号、状态写错的先报，不白收文件
  if (req.headers['content-length'] !== '0' && /^(multipart\/|application\/x-www-form-urlencoded)/.test(type)) warnings.push(`Content-Type 是 ${type}，整个请求体按一个文件收了；要传文字用 application/json 或 text/plain`);
  await body(req, maxFile, tmp);
  return { ...base, ...more, warnings, text: q('text'), url: q('url'), from: q('from'), title: q('title'), ...(self && q('source') ? { source: q('source') } : {}), files: [{ name: safeName(q('name') ?? String(req.headers['x-filename'] ?? 'file')), mime: type, tmp }] };
}

function take(acc: string, input: AddInput, deps: InboxHttpDeps): StoredItem {
  try {
    const item = deps.inbox.add(acc, input, Date.now());
    deps.added(acc, item);
    return item;
  } catch (err) {
    for (const f of input.files ?? []) if (f.tmp) try { fs.rmSync(f.tmp, { force: true }); } catch {}
    throw err;
  }
}

/** 报错：能认的带 code；认不出的是我们这边的问题，500（对方可以重试），原因只进日志 */
function fail(res: http.ServerResponse, err: unknown, deps: InboxHttpDeps) {
  if (res.headersSent) return void res.destroy();
  if (err instanceof InboxError) return deps.json(res, err.status, { error: err.message, code: err.code });
  console.warn('[inbox] 收件箱接口出错', err);
  deps.json(res, 500, { error: '服务器出错了，过一会儿再试', code: 'server_error' });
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
      if (presentation(f.name) && url.searchParams.get('slides') === '1') {
        await slides(res, f.name, file);
        return true;
      }
      const isMd = /^text\/markdown/i.test(f.mime) || /\.(md|markdown)$/i.test(f.name);
      const inline = /^(image|video|audio)\//.test(f.mime) || f.mime === 'application/pdf' || /^text\/plain/.test(f.mime) || isMd;
      const headers: http.OutgoingHttpHeaders = {
        'content-type': /^text\/html|svg/i.test(f.mime) ? 'application/octet-stream' : isMd ? 'text/markdown; charset=utf-8' : f.mime, // 网页、svg 不在本站打开（防脚本）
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
    const base = deps.baseUrl.replace(/\/+$/, '') || `${/^https/.test(String(req.headers['x-forwarded-proto'] ?? '')) ? 'https' : 'http'}://${String(req.headers.host ?? '').replace(/[^\w.:[\]-]/g, '')}`;
    if (p === '/api/inbox/doc' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(DOC, 'utf8').replaceAll('{{BASE}}', base));
      return true;
    }
    if (p === '/api/inbox/hook' || p.startsWith('/api/inbox/hook/')) {
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST');
        return deps.json(res, 405, { error: `这个地址只收 POST，接入说明：${base}/api/inbox/doc`, code: 'method_not_allowed' }), true;
      }
      let given: string | null;
      try { given = p.startsWith('/api/inbox/hook/') ? decodeURIComponent(p.slice('/api/inbox/hook/'.length)) : bearer(req); } catch { given = null; }
      const tok = deps.tokens.verify(given);
      if (!tok || !deps.active(tok.acc)) return deps.json(res, 401, { error: '接入令牌无效或已吊销', code: 'bad_token' }), true;
      const limited = deps.tokens.hit(tok.id, Date.now(), deps.day(tok.acc), deps.dayLeft(tok.acc));
      if (limited) {
        res.setHeader('retry-after', String(limited.retryAfter));
        return deps.json(res, 429, { error: `${limited.error}，${limited.retryAfter} 秒后再试`, code: limited.code, retryAfter: limited.retryAfter }), true;
      }
      const input = await parse(req, url, tok.acc, false, deps);
      if ('challenge' in input) return deps.json(res, 200, { challenge: input.challenge }), true;
      const { warnings, ...rest } = input;
      const still = deps.tokens.verify(given); // 传大文件的工夫里可能被吊销、改成只留底
      const cut = clip(rest);
      let r: ReturnType<InboxHttpDeps['push']>;
      try {
        if (!still) throw new InboxError(401, 'bad_token', '接入令牌无效或已吊销');
        r = deps.push(tok.acc, { ...cut.input, source: tok.name, tokenId: tok.id, quiet: still.quiet });
      } finally {
        // 收下的已经挪走了；没变化、被拒的在这清掉
        for (const f of rest.files ?? []) if (f.tmp) try { fs.rmSync(f.tmp, { force: true }); } catch {}
      }
      if (r.result === 'duplicate') deps.tokens.refund(tok.id);
      const warn = [...cut.warnings, ...warnings];
      deps.json(res, 200, { ok: true, id: r.item.id, result: r.result, ...(cut.truncated.length ? { truncated: cut.truncated } : {}), ...(warn.length ? { warnings: warn } : {}) });
      return true;
    }
  } catch (err) {
    return fail(res, err, deps), true;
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
      if ('challenge' in input) throw new InboxError(400, 'unsupported', '不支持');
      const { warnings: _w, ...rest } = input;
      const item = take(acc, rest, deps);
      deps.json(res, 200, { ok: true, id: item.id });
      return true;
    }
  } catch (err) {
    return fail(res, err, deps), true;
  }
  return false;
}
