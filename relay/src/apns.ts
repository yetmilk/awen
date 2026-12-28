/**
 * iOS App 推送：经苹果 APNs（HTTP/2 + .p8 密钥签的 JWT）发通知。安卓 App 走自建 WebSocket（devicepush.ts），iOS 进后台后 App 不能常驻，只能走 APNs。
 *
 * 配置（任选一种，环境变量优先）：
 * - 文件 <部署根目录>/ios/ios.json（deploy.sh 从本机 ~/.config/errand/ios.json 带上去，见 ios-app/README.md），或 IOS_CONFIG 指的文件：
 *   { "apns": { "keyId": "ABC123DEFG", "teamId": "5B7L55JZ9N", "topic": "app.errand.awen", "key": "-----BEGIN PRIVATE KEY-----\n…" 或 "keyFile": "AuthKey_….p8" },
 *     "testflightUrl": "https://testflight.apple.com/join/xxxx" }
 * - 环境变量 APNS_KEY_ID、APNS_TEAM_ID、APNS_TOPIC、APNS_KEY_FILE（.p8 路径）或 APNS_KEY（PEM 内容）、IOS_TESTFLIGHT_URL。
 * 测试用：APNS_HOST_PRODUCTION / APNS_HOST_SANDBOX（或 apns.hosts）换成本地假服务器（可以是 http:// 明文 HTTP/2）。
 *
 * 推送：POST /3/device/<设备令牌>，apns-push-type: alert，apns-collapse-id = tag（同一件事新的替换旧的），
 * 负载 { aps: { alert: { title, body }, sound（info 档不带）, interruption-level, thread-id }, url, tag, id, level }。App 点开通知后打开 url（必须同源，App 自己核对）。
 * 410 / BadDeviceToken / DeviceTokenNotForTopic / Unregistered：这台设备的令牌作废（调用方移除设备）；ExpiredProviderToken：换 JWT 重试一次。
 */
import fs from 'node:fs';
import path from 'node:path';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface ApnsSettings {
  keyId: string;
  teamId: string;
  topic: string;
  /** PEM 格式的 .p8 私钥内容 */
  key: string;
  hosts: { production: string; sandbox: string };
}

export interface IosConfig {
  apns: ApnsSettings | null;
  testflightUrl: string;
  /** apns 没配好时的原因（给设置页、日志看） */
  problem: string;
}

export type ApnsEnv = 'production' | 'sandbox';

export interface ApnsMessage {
  id: string;
  title: string;
  body: string;
  url: string;
  tag?: string;
  /** 档位（unreadpush.ts）：ask 等你处理 → 响铃横幅；info 普通消息 → 不响铃、静默进通知中心（对应安卓 errand_info 渠道）。不写按 ask */
  level?: 'ask' | 'info';
}

export interface ApnsResult {
  ok: boolean;
  status: number;
  reason: string;
  /** 设备令牌作废了：调用方应移除这台设备 */
  invalidToken: boolean;
}

const DEFAULT_HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const TOKEN_TTL_MS = 50 * 60_000; // 苹果要求 20～60 分钟内换一次
const REQUEST_TIMEOUT_MS = 15_000;
// DeviceTokenNotForTopic 不算：多半是服务器上 topic（Bundle ID）配错了，删设备会把所有 iPhone 的登记都清掉
const INVALID_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'ExpiredToken']);

export function configFile() {
  return process.env.IOS_CONFIG
    ? path.resolve(process.env.IOS_CONFIG)
    : path.resolve(fileURLToPath(new URL('../..', import.meta.url)), 'ios', 'ios.json');
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 读配置：环境变量优先，其次 ios.json。文件不存在 / 不完整时 apns 为 null，problem 写原因 */
export function readConfig(file = configFile(), env: NodeJS.ProcessEnv = process.env): IosConfig {
  let j: any = {};
  let fileProblem = '';
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.warn(`[apns] ${file} 读不了：${err.message}`);
      fileProblem = '服务器上的 iPhone App 配置（ios.json）读不了或格式不对';
    }
  }
  const a = j.apns ?? {};
  const keyId = str(env.APNS_KEY_ID) || str(a.keyId);
  const teamId = str(env.APNS_TEAM_ID) || str(a.teamId);
  const topic = str(env.APNS_TOPIC) || str(a.topic) || 'app.errand.awen';
  let key = str(env.APNS_KEY) || str(a.key);
  const keyFile = str(env.APNS_KEY_FILE) || str(a.keyFile);
  if (!key && keyFile) {
    try {
      key = fs.readFileSync(path.resolve(path.dirname(file), keyFile), 'utf8').trim();
    } catch (err: any) {
      console.warn(`[apns] 密钥文件 ${keyFile} 读不了：${err.message}`);
      fileProblem ||= 'APNs 密钥文件读不了';
    }
  }
  const hosts = {
    production: (str(env.APNS_HOST_PRODUCTION) || str(a.hosts?.production) || DEFAULT_HOSTS.production).replace(/\/+$/, ''),
    sandbox: (str(env.APNS_HOST_SANDBOX) || str(a.hosts?.sandbox) || DEFAULT_HOSTS.sandbox).replace(/\/+$/, ''),
  };
  const testflightUrl = str(env.IOS_TESTFLIGHT_URL) || str(j.testflightUrl);
  const missing = [!keyId && 'keyId', !teamId && 'teamId', !key && 'key'].filter(Boolean);
  let problem = fileProblem;
  let apns: ApnsSettings | null = null;
  if (!problem && missing.length) problem = keyId || teamId || key ? `APNs 配置不完整，缺 ${missing.join('、')}` : '服务器还没配苹果推送（APNs）密钥';
  if (!problem) {
    try {
      const k = crypto.createPrivateKey(key);
      if (k.asymmetricKeyType !== 'ec') throw new Error('不是 EC 密钥');
      apns = { keyId, teamId, topic, key, hosts };
    } catch (err: any) {
      console.warn(`[apns] 密钥格式不对：${err.message}`);
      problem = 'APNs 密钥格式不对（要 .p8 文件的内容）';
    }
  }
  return { apns, testflightUrl: /^https:\/\//.test(testflightUrl) ? testflightUrl : '', problem };
}

// 配置按文件修改时间缓存：deploy.sh 换了 ios.json 不用重启 relay
let cached: { at: string; cfg: IosConfig } | null = null;
export function config(): IosConfig {
  const file = configFile();
  let stamp = 'none';
  try {
    const st = fs.statSync(file);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {}
  const envStamp = ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPIC', 'APNS_KEY', 'APNS_KEY_FILE', 'APNS_HOST_PRODUCTION', 'APNS_HOST_SANDBOX', 'IOS_TESTFLIGHT_URL']
    .map((k) => process.env[k] ?? '')
    .join('\n');
  const at = `${file}\n${stamp}\n${envStamp}`;
  if (cached?.at !== at) cached = { at, cfg: readConfig(file) };
  return cached.cfg;
}

// ---------------- JWT ----------------

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** ES256 签的提供方令牌（kid = keyId，iss = teamId） */
export function providerToken(s: Pick<ApnsSettings, 'keyId' | 'teamId' | 'key'>, now = Date.now()): string {
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: s.keyId }));
  const claims = b64url(JSON.stringify({ iss: s.teamId, iat: Math.floor(now / 1000) }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: s.key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${claims}.${b64url(sig)}`;
}

let jwtCache: { id: string; token: string; at: number } | null = null;
/** rejected：苹果说过期了的那个令牌。只有它还是当前缓存的才换（好几条同时被拒时只换一次，换太勤苹果会回 TooManyProviderTokenUpdates） */
function jwt(s: ApnsSettings, rejected?: string): string {
  const id = `${s.keyId}\n${s.teamId}\n${crypto.createHash('sha256').update(s.key).digest('hex')}`;
  const now = Date.now();
  const stale = !jwtCache || jwtCache.id !== id || now - jwtCache.at > TOKEN_TTL_MS || (rejected !== undefined && jwtCache.token === rejected);
  if (stale) jwtCache = { id, token: providerToken(s, now), at: now };
  return jwtCache!.token;
}

/** 按 UTF-8 字节截断（apns-collapse-id 限 64 字节） */
export function clipBytes(s: string, max: number): string {
  if (Buffer.byteLength(s) <= max) return s;
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out;
}

// ---------------- HTTP/2 连接（每个地址一条，复用） ----------------

const sessions = new Map<string, http2.ClientHttp2Session>();
function session(origin: string): http2.ClientHttp2Session {
  const old = sessions.get(origin);
  if (old && !old.closed && !old.destroyed) return old;
  const s = http2.connect(origin);
  const forget = () => sessions.get(origin) === s && sessions.delete(origin);
  s.on('error', forget);
  s.on('goaway', forget);
  s.on('close', forget);
  // 空闲 10 分钟断开（苹果建议长连接；这里只是别让空连接一直挂着）
  s.setTimeout(10 * 60_000, () => s.close());
  s.unref();
  sessions.set(origin, s);
  return s;
}

/** 关掉所有连接（测试用） */
export function closeAll() {
  for (const s of sessions.values()) s.destroy();
  sessions.clear();
}

/** 负载：标题 / 正文太长时截断，整体不超过 4KB */
export function payload(m: ApnsMessage): string {
  const clipTo = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const body = {
    aps: {
      alert: { title: clipTo(m.title || 'Awen', 120), body: clipTo(m.body ?? '', 1000) },
      // info 不带 sound、interruption-level 设 passive（iOS 15+：不响、不亮屏，只进通知中心）；已装的 App 不用改就生效
      ...(m.level === 'info' ? { 'interruption-level': 'passive' } : { sound: 'default', 'interruption-level': 'active' }),
      ...(m.tag ? { 'thread-id': clipBytes(m.tag, 64) } : {}),
    },
    id: m.id,
    url: m.url ?? '',
    ...(m.tag ? { tag: m.tag } : {}),
    ...(m.level ? { level: m.level } : {}),
  };
  let s = JSON.stringify(body);
  while (Buffer.byteLength(s) > 4000 && body.aps.alert.body.length > 10) {
    body.aps.alert.body = clipTo(body.aps.alert.body, Math.floor(body.aps.alert.body.length * 0.7));
    s = JSON.stringify(body);
  }
  return s;
}

function post(s: ApnsSettings, env: ApnsEnv, deviceToken: string, m: ApnsMessage, auth: string): Promise<{ status: number; reason: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (status: number, reason: string) => {
      if (done) return;
      done = true;
      resolve({ status, reason });
    };
    let req: http2.ClientHttp2Stream;
    try {
      req = session(s.hosts[env]).request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${auth}`,
        'apns-topic': s.topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + 7 * 86400),
        ...(/^[0-9a-f-]{36}$/i.test(m.id) ? { 'apns-id': m.id } : {}),
        ...(m.tag ? { 'apns-collapse-id': clipBytes(m.tag, 64) } : {}),
        'content-type': 'application/json',
      });
    } catch (err: any) {
      return finish(0, `连不上 APNs：${err.message}`);
    }
    let status = 0;
    const chunks: Buffer[] = [];
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.close(http2.constants.NGHTTP2_CANCEL);
      finish(0, 'APNs 超时');
    });
    req.on('response', (h) => (status = Number(h[':status']) || 0));
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let reason = '';
      try {
        reason = chunks.length ? String(JSON.parse(Buffer.concat(chunks).toString('utf8')).reason ?? '') : '';
      } catch {}
      finish(status, reason);
    });
    req.on('error', (err) => finish(0, `APNs 请求失败：${err.message}`));
    req.on('close', () => finish(status, status ? '' : 'APNs 连接断开')); // 流被重置 / 连接被关，没有 end 也没有 error
    req.end(payload(m));
  });
}

/** 发一条推送。没配 APNs 时直接返回 ok=false（不抛错） */
export async function send(deviceToken: string, env: ApnsEnv, m: ApnsMessage, cfg: IosConfig = config()): Promise<ApnsResult> {
  const s = cfg.apns;
  if (!s) return { ok: false, status: 0, reason: cfg.problem, invalidToken: false };
  if (!/^[0-9a-f]{32,200}$/i.test(deviceToken)) return { ok: false, status: 0, reason: '设备令牌格式不对', invalidToken: true };
  const auth = jwt(s);
  let r = await post(s, env, deviceToken, m, auth);
  if (r.status === 403 && r.reason === 'ExpiredProviderToken') r = await post(s, env, deviceToken, m, jwt(s, auth));
  const invalidToken = r.status === 410 || (r.status === 400 && INVALID_REASONS.has(r.reason));
  return { ok: r.status === 200, status: r.status, reason: r.reason, invalidToken };
}
