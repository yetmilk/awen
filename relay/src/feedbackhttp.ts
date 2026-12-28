// 内置一键反馈与管理员反馈池的 HTTP 接口（/api/feedback/*）：
// - POST /api/feedback/draft：起草（含自动打包上下文与可选截图 base64），返回服务端脱敏后的完整预览
// - POST /api/feedback/send：发送草稿，返回编号
// - GET  /api/feedback/list：我发过的反馈（含状态与回告）
// - GET  /api/feedback/image?id=...&n=...：按权限读取截图（仅发送者本人或管理员）
// - GET  /api/feedback/admin：管理员反馈池列表与各状态计数
// - POST /api/feedback/admin/triage：管理员一键转成事项
// - POST /api/feedback/admin/resolve：管理员标记修好并按编号匿名回告原反馈用户

import fs from 'node:fs';
import type http from 'node:http';
import { FEEDBACK } from './feedback';
import type { FeedbackHub } from './feedbackhub';

export interface FeedbackHttpDeps {
  hub: FeedbackHub;
  json: (res: http.ServerResponse, code: number, data: unknown) => void;
}

async function readJson(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function parseDataUrlImages(raw: unknown): { name: string; mime: string; data: Buffer }[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  const out: { name: string; mime: string; data: Buffer }[] = [];
  for (const item of raw.slice(0, FEEDBACK.imagesMax)) {
    const x = (item ?? {}) as Record<string, unknown>;
    const dataUrl = String(x.dataUrl ?? '');
    const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!m) throw new Error('截图格式不正确，只支持 PNG / JPG / WebP / GIF');
    const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (buf.length > FEEDBACK.imageBytesMax) throw new Error('单张截图不能超过 5MB');
    out.push({ name: String(x.name ?? 'shot.png'), mime: m[1].toLowerCase(), data: buf });
  }
  return out;
}

export async function handleFeedbackApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  acc: string,
  deps: FeedbackHttpDeps,
): Promise<boolean> {
  const { hub, json } = deps;
  const p = url.pathname;
  const m = req.method ?? 'GET';

  if (m === 'GET' && p === '/api/feedback/list') {
    json(res, 200, {
      items: hub.store.list(acc).map((r) => hub.view(r)),
      dest: hub.destination(acc),
      perDay: FEEDBACK.perDay,
      sentToday: hub.store.sentToday(acc),
    });
    return true;
  }

  if (m === 'POST' && p === '/api/feedback/draft') {
    const body = await readJson(req, 18 * 1024 * 1024);
    const images = parseDataUrlImages(body.images);
    const src = body.source === 'viewer' ? 'viewer' : body.source === 'user' ? 'user' : 'quick';
    const { rec, dup } = hub.draftFrom(
      acc,
      src,
      body,
      typeof body.client === 'string' ? body.client : undefined,
      images,
      typeof body.draftId === 'string' ? body.draftId : undefined,
    );
    json(res, 200, {
      ...hub.view(rec),
      ...(dup ? { dup: true } : {}),
      dest: hub.destination(acc),
      perDay: FEEDBACK.perDay,
      sentToday: hub.store.sentToday(acc),
    });
    return true;
  }

  if (m === 'POST' && p === '/api/feedback/send') {
    const body = await readJson(req);
    const rec = hub.send(acc, String(body.id ?? ''));
    json(res, 200, hub.view(rec));
    return true;
  }

  if ((m === 'GET' || m === 'HEAD') && p === '/api/feedback/image') {
    const id = url.searchParams.get('id') ?? '';
    const idx = Number(url.searchParams.get('n') ?? '0');
    const info = hub.imageFor(acc, id, Number.isFinite(idx) ? idx : 0);
    if (!fs.existsSync(info.filePath)) {
      json(res, 404, { error: '截图文件不存在' });
      return true;
    }
    res.writeHead(200, {
      'content-type': info.mime,
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    if (m === 'HEAD') res.end();
    else fs.createReadStream(info.filePath).pipe(res);
    return true;
  }

  if (m === 'GET' && p === '/api/feedback/admin') {
    const status = url.searchParams.get('status') ?? 'all';
    json(res, 200, hub.adminList(acc, status));
    return true;
  }

  if (m === 'POST' && p === '/api/feedback/admin/triage') {
    const body = await readJson(req);
    const out = hub.adminTriage(acc, String(body.id ?? ''), typeof body.title === 'string' ? body.title : undefined);
    json(res, 200, out);
    return true;
  }

  if (m === 'POST' && p === '/api/feedback/admin/resolve') {
    const body = await readJson(req);
    const out = hub.adminResolve(acc, String(body.id ?? ''), String(body.replyNote ?? ''));
    json(res, 200, out);
    return true;
  }

  return false;
}
