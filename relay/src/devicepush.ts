/**
 * App 原生推送（安卓 App 等）：设备推送令牌 + /push-ws 长连接 + 每台设备的未确认消息队列。
 * 协议见 android-app/README.md 的“推送”一节。
 *
 * - 网页登录后调 POST /api/push/devices 为本机 App 换一个设备推送令牌（只存哈希，按账号隔离）；
 * - App 用令牌连 /push-ws，relay 推 {t:"push"}，App 弹通知后回 {t:"ack"}；
 * - 没 ack 的消息按设备保存（最多 100 条 / 7 天），重连后按顺序补发；
 * - 令牌只认 Authorization: Bearer（查询参数会进代理访问日志；PUSH_WS_QUERY_TOKEN=1 时才兼容 ?token=）；
 * - 握手时令牌缺失 / 无效回 HTTP 401，账号停用回 403；连上后设备被吊销 / 账号停用用关闭码 4403。App 收到这些后不再重连；
 * - 每个 IP 每分钟最多 PUSH_WS_RATE（默认 30）次握手，超过回 429（App 按退避重连）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './env';
import { activeAccount, safeEqual } from './accounts';
import * as apns from './apns'; // [ios-push] iOS App 走苹果 APNs

interface QueuedPush {
  id: string;
  title: string;
  body: string;
  url: string;
  ts: number;
  /** 同一件事的推送用同一个 tag：手机上新的替换旧的（新版 App） */
  tag?: string;
  /** clear：不是推送，是“把 tag 这条从通知栏清掉”（你已经处理过了；只发给支持的新版 App） */
  kind?: 'clear';
  /** 等你处理（ask）还是普通消息（info）：App 按它选通知渠道；旧版 App 不认，照旧 */
  level?: 'ask' | 'info';
  /** 汇总那条展开后列的几行、条数（角标） */
  lines?: string[];
  count?: number;
}

/** 推送的附加信息（App 原生推送用；网页推送、ntfy 不用） */
export interface PushExtra {
  level?: 'ask' | 'info';
  lines?: string[];
  count?: number;
}

/** 一台 App 设备（一次安装 + 一个账号） */
interface Device {
  /** 记录 id（网页上吊销用） */
  id: string;
  accountId: string;
  /** App 安装时生成的随机 UUID */
  deviceId: string;
  platform: string;
  model: string;
  appVersion: string;
  /** 设备推送令牌的 sha256 */
  hash: string;
  createdAt: number;
  lastSeenAt?: number;
  queue: QueuedPush[];
  /** App 在 hello 里声明的能力（clear：能按 tag 清掉通知栏里的推送） */
  features?: string[];
  /** iOS App：APNs 设备令牌（十六进制）和环境（Xcode 装的开发版是 sandbox，TestFlight / App Store 是 production） */
  apnsToken?: string;
  apnsEnv?: apns.ApnsEnv;
  /** iOS：最近一次发给 APNs 失败的原因（成功后清掉） */
  apnsError?: string;
}

const QUEUE_MAX = 100;
const QUEUE_TTL = 7 * 86400_000;
const PING_MS = 25_000;
/** 这么久没收到 App 任何帧（含协议层 ping / pong）就断开 */
const DEAD_MS = 90_000;
/** 每个账号最多登记的设备数（防止被刷爆） */
const MAX_DEVICES = 20;

const file = path.join(config.dataDir, 'push-devices.json');
fs.mkdirSync(config.dataDir, { recursive: true });

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');
const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);

const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
let devices: Device[] = saved.devices ?? [];
/**
 * 你亲手移除 / 关掉 / 退出登录的设备（账号 + 安装标识）：App 自动恢复推送（auto 登记）时不再加回来，
 * 只有你在 App 里亲手再打开才行。只记最近 200 条、90 天。
 */
interface Removed { accountId: string; deviceId: string; at: number; why: string }
const REMOVED_MAX = 200;
const REMOVED_TTL = 90 * 86400_000;
let removed: Removed[] = Array.isArray(saved.removed) ? saved.removed : [];

let saveTimer: NodeJS.Timeout | null = null;
function save(now = false) {
  const write = () => {
    saveTimer = null;
    const cutoff = Date.now() - REMOVED_TTL;
    removed = removed.filter((r) => r.at > cutoff).slice(-REMOVED_MAX);
    fs.writeFileSync(file + '.tmp', JSON.stringify({ devices, removed }), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };
  if (now) {
    if (saveTimer) clearTimeout(saveTimer);
    return write();
  }
  saveTimer ??= setTimeout(write, 500);
}

/** 设备 id -> 当前连接（一个令牌同一时间只保留最新的一条） */
const conns = new Map<string, WebSocket>();
const lastFrame = new WeakMap<WebSocket, number>();

function kick(ws: WebSocket, code: number, reason: string) {
  ws.close(code, reason);
  setTimeout(() => ws.terminate(), 1000).unref();
}

function sendFrame(ws: WebSocket | undefined, msg: unknown) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function prune(d: Device) {
  const cutoff = Date.now() - QUEUE_TTL;
  d.queue = d.queue.filter((m) => m.ts > cutoff).slice(-QUEUE_MAX);
}

// ---------------- 登记 / 列表 / 吊销 ----------------

/**
 * 为这台设备签发推送令牌。同一账号里同一个 deviceId 再登记时换新令牌（旧令牌立即失效）。
 * body.auto：App 发现推送断了自己恢复（不是你点的）。你亲手移除过这台设备就不恢复（409）。
 */
export function registerDevice(accountId: string, body: any): { id: string; token: string } {
  const deviceId = clip(body?.deviceId, 64);
  if (!/^[\w-]{8,64}$/.test(deviceId)) throw Object.assign(new Error('deviceId 无效'), { status: 400 });
  const auto = body?.auto === true;
  const gone = removed.find((r) => r.accountId === accountId && r.deviceId === deviceId);
  if (auto && gone) throw Object.assign(new Error('这台手机的推送是你关掉的，要在 App 设置里自己打开'), { status: 409 });
  if (gone) removed = removed.filter((r) => r !== gone);
  const token = 'ed_' + crypto.randomBytes(32).toString('base64url');
  const old = devices.find((d) => d.accountId === accountId && d.deviceId === deviceId);
  if (!old && devices.filter((d) => d.accountId === accountId).length >= MAX_DEVICES)
    throw Object.assign(new Error(`最多登记 ${MAX_DEVICES} 台设备，请先在设置里移除不用的`), { status: 400 });
  const platform = clip(body?.platform, 20) || 'android';
  const apnsToken = clip(body?.apnsToken, 200).toLowerCase();
  if (platform === 'ios' && !/^[0-9a-f]{32,200}$/.test(apnsToken))
    throw Object.assign(new Error('没拿到苹果推送令牌（apnsToken），请在 App 里重新打开推送'), { status: 400 });
  const d: Device = {
    id: old?.id ?? crypto.randomUUID(),
    accountId,
    deviceId,
    platform,
    model: clip(body?.model, 60),
    appVersion: clip(body?.appVersion, 20),
    hash: sha256(token),
    createdAt: Date.now(),
    queue: platform === 'ios' ? [] : (old?.queue ?? []),
    ...(platform === 'ios' ? { apnsToken, apnsEnv: body?.apnsEnv === 'sandbox' ? 'sandbox' : 'production' } : {}),
  };
  // [ios-push] 同一个 APNs 令牌只留这一条：换账号登录、重装 App 后，旧账号 / 旧安装的登记作废（不然旧账号的通知还会发到这台手机）
  if (d.apnsToken) {
    const same = devices.filter((x) => x !== old && x.apnsToken === d.apnsToken);
    if (same.length) devices = devices.filter((x) => !same.includes(x));
  }
  devices = devices.filter((x) => x !== old);
  devices.push(d);
  save(true);
  console.log(`[devicepush] ${accountId} ${old ? '换新令牌' : '登记'}：${d.platform} ${d.model}（${d.appVersion}）${auto ? '，App 自动恢复' : ''}`);
  // 旧令牌的连接断开（App 会拿新令牌重连）
  const ws = conns.get(d.id);
  if (ws) {
    conns.delete(d.id);
    kick(ws, 4403, '令牌已更换');
  }
  return { id: d.id, token };
}

export function listDevices(accountId: string) {
  return devices
    .filter((d) => d.accountId === accountId)
    .map((d) => ({
      id: d.id,
      platform: d.platform,
      model: d.model,
      appVersion: d.appVersion,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      online: d.apnsToken ? !!apns.config().apns && !d.apnsError : conns.get(d.id)?.readyState === WebSocket.OPEN,
      queued: d.queue.length,
      ...(d.apnsToken ? { via: 'apns', apnsEnv: d.apnsEnv, problem: apns.config().apns ? d.apnsError || '' : apns.config().problem } : {}),
    }));
}

function drop(list: Device[], why: string, remember: boolean) {
  if (!list.length) return 0;
  devices = devices.filter((d) => !list.includes(d));
  for (const d of list) {
    console.log(`[devicepush] ${d.accountId} 移除设备 ${d.platform} ${d.model}（${d.appVersion}）：${why}`);
    if (remember) {
      removed = removed.filter((r) => !(r.accountId === d.accountId && r.deviceId === d.deviceId));
      removed.push({ accountId: d.accountId, deviceId: d.deviceId, at: Date.now(), why });
    }
  }
  save(true);
  for (const d of list) {
    const ws = conns.get(d.id);
    conns.delete(d.id);
    if (ws) kick(ws, 4403, '设备已移除');
  }
  return list.length;
}

/** 你亲手移除 / 关掉这台设备的推送（why 记进日志） */
export function revokeDevice(accountId: string, id: string, why = '你在设置里移除'): boolean {
  return drop(devices.filter((d) => d.accountId === accountId && d.id === id), why, true) > 0;
}

/** 吊销一个账号的全部设备（改密码、停用账号时）：之后在 App 里登录新密码，推送会自动恢复 */
export function revokeAccountDevices(accountId: string, why = '改密码 / 停用账号'): number {
  return drop(devices.filter((d) => d.accountId === accountId), why, false);
}

/** /api/push/devices* 的路由。返回 false 表示不是这里的接口。 */
export async function handleDeviceApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  accountId: string,
  readBody: (req: http.IncomingMessage) => Promise<any>,
): Promise<boolean> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/push/devices') return json(200, { devices: listDevices(accountId) }), true;
  if (route === 'POST /api/push/devices') return json(200, registerDevice(accountId, await readBody(req))), true;
  if (route === 'POST /api/push/devices/revoke') {
    const { id, why } = await readBody(req);
    const reason = { logout: '你在这台手机上退出登录', off: '你在 App 里关掉推送' }[String(why)] ?? '你在设置里移除';
    if (!revokeDevice(accountId, String(id ?? ''), reason)) return json(404, { error: '设备不存在' }), true;
    return json(200, { ok: true }), true;
  }
  return false;
}

// ---------------- 发送 ----------------

const pushFrame = (m: QueuedPush) =>
  m.kind === 'clear'
    ? { t: 'clear', id: m.id, tag: m.tag }
    : {
        t: 'push', id: m.id, title: m.title, body: m.body, url: m.url,
        ...(m.tag ? { tag: m.tag } : {}),
        ...(m.level ? { level: m.level } : {}),
        ...(m.lines?.length ? { lines: m.lines } : {}),
        ...(m.count != null ? { count: m.count } : {}),
      };

function pushExtra(x?: PushExtra): Partial<QueuedPush> {
  if (!x) return {};
  return {
    ...(x.level === 'ask' || x.level === 'info' ? { level: x.level } : {}),
    ...(Array.isArray(x.lines) && x.lines.length ? { lines: x.lines.slice(0, 5).map((l) => clip(String(l), 80)) } : {}),
    ...(Number.isFinite(x.count) ? { count: Math.max(0, Math.floor(x.count!)) } : {}),
  };
}

/** 给账号的所有 App 设备发一条推送：先入队，在线的立即发，ack 后出队。返回结果说明。 */
export function sendToDevices(accountId: string, title: string, body: string, url: string, tag?: string, extra?: PushExtra): string {
  const mine = devices.filter((d) => d.accountId === accountId);
  if (!mine.length) return '没有设备';
  let online = 0;
  for (const d of mine) {
    if (d.apnsToken) {
      // iOS：苹果那边会替离线的手机存着（同一个 collapse-id 只留最新一条），这里不排队
      if (!apns.config().apns) continue; // 服务器没配 APNs：设置页的设备列表会写原因
      online++;
      void sendApns(d, { id: crypto.randomUUID(), title: title || 'Awen', body: body ?? '', url: url ?? '', ...(tag ? { tag } : {}), ...(extra?.level === 'info' ? { level: 'info' as const } : { level: 'ask' as const }) });
      continue;
    }
    const m: QueuedPush = { id: crypto.randomUUID(), title: title || 'Awen', body: body ?? '', url: url ?? '', ts: Date.now(), ...(tag ? { tag } : {}), ...pushExtra(extra) };
    // 同一件事还没送到的旧推送作废（手机离线回来只收到最新的那条）
    if (tag) d.queue = d.queue.filter((x) => x.tag !== tag);
    d.queue.push(m);
    prune(d);
    const ws = conns.get(d.id);
    if (ws?.readyState === WebSocket.OPEN) {
      online++;
      sendFrame(ws, pushFrame(m));
    }
  }
  save();
  return `${online}/${mine.length} 台在线`;
}

/**
 * 你处理过了（回答 / 确认 / 事项关闭）：手机通知栏里 tag 这条推送清掉。还没送到的直接作废；
 * 支持的新版 App 发一条 clear（离线的连上后补发）；旧版 App 不认 clear，不发（那条留在通知栏里，点开就是已经处理过的页面）
 */
export function clearOnDevices(accountId: string, tag: string): void {
  if (!tag) return;
  let changed = false;
  for (const d of devices.filter((x) => x.accountId === accountId)) {
    const n = d.queue.length;
    d.queue = d.queue.filter((x) => x.tag !== tag);
    if (d.queue.length !== n) changed = true;
    if (!d.features?.includes('clear')) continue;
    const m: QueuedPush = { id: crypto.randomUUID(), title: '', body: '', url: '', ts: Date.now(), tag, kind: 'clear' };
    d.queue.push(m);
    prune(d);
    changed = true;
    const ws = conns.get(d.id);
    if (ws?.readyState === WebSocket.OPEN) sendFrame(ws, pushFrame(m));
  }
  if (changed) save();
}

/** [ios-push] 发给一台 iOS 设备。令牌作废就移除设备；环境不对（开发版令牌发到正式环境）换另一个环境再试一次 */
export async function sendApns(d: Device, m: apns.ApnsMessage): Promise<apns.ApnsResult> {
  const env = d.apnsEnv ?? 'production';
  let r = await apns.send(d.apnsToken!, env, m);
  if (!r.ok && r.status === 400 && r.reason === 'BadDeviceToken') {
    const other: apns.ApnsEnv = env === 'production' ? 'sandbox' : 'production';
    const r2 = await apns.send(d.apnsToken!, other, m);
    if (r2.ok || r2.reason !== 'BadDeviceToken') {
      if (r2.ok) d.apnsEnv = other;
      r = r2;
    }
  }
  if (!devices.includes(d)) return r;
  if (r.ok) {
    d.lastSeenAt = Date.now();
    delete d.apnsError;
    save();
  } else if (r.invalidToken) {
    console.warn(`[apns] 设备 ${d.id}（${d.model}）令牌作废（${r.status} ${r.reason}），移除`);
    drop([d], 'APNs 说令牌作废', false);
  } else {
    d.apnsError = r.reason || `APNs 返回 ${r.status}`;
    console.warn(`[apns] 发给 ${d.id}（${d.model}）失败：${d.apnsError}`);
    save();
  }
  return r;
}

// ---------------- /push-ws ----------------

const pushWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const ALLOW_QUERY_TOKEN = process.env.PUSH_WS_QUERY_TOKEN === '1';
const RATE_MAX = Number(process.env.PUSH_WS_RATE) || 30;
const RATE_WINDOW = 60_000;
const rate = new Map<string, { count: number; until: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [ip, r] of rate) if (r.until <= now) rate.delete(ip);
}, 5 * 60_000).unref();

/** 客户端 IP：只有来自本机（Caddy 反代）时才相信 X-Forwarded-For（和 server.ts 的 clientIp 一致） */
function clientIp(req: http.IncomingMessage) {
  const remote = req.socket.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const fwd = req.headers['x-forwarded-for'];
  return (loopback && typeof fwd === 'string' ? fwd.split(',')[0].trim() : '') || remote;
}

/** 这个 IP 这一分钟的握手次数是否超限（超限前顺便计数） */
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const r = rate.get(ip);
  if (!r || r.until <= now) {
    rate.set(ip, { count: 1, until: now + RATE_WINDOW });
    return false;
  }
  return ++r.count > RATE_MAX;
}

function reject(socket: Duplex, status: number, text: string) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/** 握手被拒（令牌不认识）记一笔：同一个 IP 10 分钟最多记一次（查“手机怎么收不到推送了”用） */
const rejectedLogged = new Map<string, number>();
function logRejected(req: http.IncomingMessage) {
  const ip = clientIp(req);
  const now = Date.now();
  if (now - (rejectedLogged.get(ip) ?? 0) < 10 * 60_000) return;
  if (rejectedLogged.size > 1000) rejectedLogged.clear();
  rejectedLogged.set(ip, now);
  console.warn(`[devicepush] /push-ws 令牌不认识，回 401（${String(req.headers['user-agent'] ?? '').slice(0, 40)}，${ip}）：App 会停掉推送，等网页重新登记`);
}

/** 令牌对应的设备（账号停用时返回 'disabled'） */
function findByToken(token: string | null): Device | 'disabled' | null {
  if (!token) return null;
  const h = sha256(token);
  const d = devices.find((x) => safeEqual(x.hash, h));
  if (!d) return null;
  return activeAccount(d.accountId) ? d : 'disabled';
}

/** server.ts 的 upgrade 里遇到 /push-ws 时调用。令牌放在 Authorization: Bearer。 */
export function handlePushUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
  if (rateLimited(clientIp(req))) return reject(socket, 429, 'Too Many Requests');
  const h = req.headers.authorization;
  const token = (h?.startsWith('Bearer ') ? h.slice(7) : null) ?? (ALLOW_QUERY_TOKEN ? url.searchParams.get('token') : null);
  const found = findByToken(token);
  // 握手前就拒绝：App 把握手阶段的 401 / 403 当作令牌无效，不再重连
  if (!found) {
    logRejected(req);
    return reject(socket, 401, 'Unauthorized');
  }
  if (found === 'disabled') return reject(socket, 403, 'Forbidden');
  pushWss.handleUpgrade(req, socket, head, (ws) => attach(ws, found));
}

function attach(ws: WebSocket, d: Device) {
  // 握手期间设备可能刚被吊销、账号刚被停用：补发队列前再查一次
  if (!devices.includes(d) || !activeAccount(d.accountId)) return kick(ws, 4403, '设备已失效');
  const prev = conns.get(d.id);
  conns.set(d.id, ws);
  if (prev) kick(prev, 4000, '同一设备有了新连接');
  lastFrame.set(ws, Date.now());
  d.lastSeenAt = Date.now();
  save();
  const current = () => conns.get(d.id) === ws && devices.includes(d) && !!activeAccount(d.accountId);
  ws.on('ping', () => lastFrame.set(ws, Date.now()));
  ws.on('pong', () => lastFrame.set(ws, Date.now()));
  ws.on('message', (data, isBinary) => {
    lastFrame.set(ws, Date.now());
    if (isBinary || !current()) return;
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg?.t === 'ack') {
      const n = d.queue.length;
      d.queue = d.queue.filter((m) => m.id !== String(msg.id));
      if (d.queue.length !== n) save();
    } else if (msg?.t === 'ping') sendFrame(ws, { t: 'pong', ts: msg.ts });
    else if (msg?.t === 'test') sendTest(d, ws);
    else if (msg?.t === 'hello') {
      if (msg.appVersion) d.appVersion = clip(msg.appVersion, 20);
      if (Array.isArray(msg.features)) d.features = msg.features.map((x: unknown) => clip(x, 20)).slice(0, 20);
      save();
    }
    // pong 和不认识的类型：忽略
  });
  ws.on('close', () => {
    if (conns.get(d.id) === ws) {
      conns.delete(d.id);
      d.lastSeenAt = Date.now();
      save();
    }
  });
  // 补发没确认的消息
  prune(d);
  for (const m of d.queue) sendFrame(ws, pushFrame(m));
}

/** App 设置页“发一条测试通知”：只发给这台设备，走“等你处理”那一档（10 秒内只发一次） */
const lastTest = new Map<string, number>();
function sendTest(d: Device, ws: WebSocket) {
  const now = Date.now();
  if (now - (lastTest.get(d.id) ?? 0) < 10_000) return;
  lastTest.set(d.id, now);
  const m: QueuedPush = {
    id: crypto.randomUUID(), title: '测试：能看到这条就说明设好了', body: '要你拍板的事会像这样响铃、弹横幅、锁屏上也能看到。',
    url: '', ts: now, tag: 'test', level: 'ask',
  };
  d.queue = d.queue.filter((x) => x.tag !== 'test');
  d.queue.push(m);
  prune(d);
  save();
  sendFrame(ws, pushFrame(m));
}

// 应用层心跳：每 25 秒一个 ping 帧；顺便检查设备和账号是否还有效、连接是否已死
setInterval(() => {
  const now = Date.now();
  for (const [id, ws] of conns) {
    const d = devices.find((x) => x.id === id);
    if (!d || !activeAccount(d.accountId)) {
      conns.delete(id);
      kick(ws, 4403, '设备已失效');
      continue;
    }
    if (now - (lastFrame.get(ws) ?? 0) > DEAD_MS) {
      conns.delete(id);
      ws.terminate();
      continue;
    }
    sendFrame(ws, { t: 'ping', ts: now });
  }
}, Number(process.env.PUSH_PING_MS) || PING_MS).unref();
