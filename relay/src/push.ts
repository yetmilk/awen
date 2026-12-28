import fs from 'node:fs';
import path from 'node:path';
import webpush, { type PushSubscription } from 'web-push';
import { config } from './env';
import { getAccount, legacyAccountId } from './accounts';
import { clearOnDevices, sendToDevices, type PushExtra } from './devicepush'; // [app-push]
import { plainText } from './plaintext';

const keysFile = path.join(config.dataDir, 'vapid.json');
const subsFile = path.join(config.dataDir, 'push-subscriptions.json');

fs.mkdirSync(config.dataDir, { recursive: true });

const keys: { publicKey: string; privateKey: string } = fs.existsSync(keysFile)
  ? JSON.parse(fs.readFileSync(keysFile, 'utf8'))
  : webpush.generateVAPIDKeys();
if (!fs.existsSync(keysFile)) fs.writeFileSync(keysFile, JSON.stringify(keys));

// 苹果的网页推送（iPhone 主屏幕网页版）要求 VAPID 的 sub 是真实可用的联系方式，示例地址会被拒（BadJwtToken）：
// 没设 PUSH_CONTACT 时用这台服务器的公开地址
const vapidSubject =
  process.env.PUSH_CONTACT || !config.publicUrl.startsWith('https://') ? config.pushContact : config.publicUrl;
webpush.setVapidDetails(vapidSubject, keys.publicKey, keys.privateKey);

/** 推送订阅按账号区分 */
interface Sub {
  accountId: string;
  sub: PushSubscription;
}

// 升级前的订阅（没有账号）归管理员
let subs: Sub[] = (fs.existsSync(subsFile) ? (JSON.parse(fs.readFileSync(subsFile, 'utf8')) as any[]) : []).map((s) =>
  s?.accountId ? (s as Sub) : { accountId: legacyAccountId, sub: s as PushSubscription },
);

function saveSubs() {
  fs.writeFileSync(subsFile, JSON.stringify(subs));
}

export const vapidPublicKey = keys.publicKey;

export function addSubscription(accountId: string, sub: PushSubscription) {
  if (!sub?.endpoint) throw new Error('无效的订阅');
  // 同一个推送地址只能由原来的账号更新，别的账号不能把它抢走。
  // 同一个浏览器要换账号收推送：在浏览器里清除本站的通知权限（会生成新的推送地址），或换个浏览器。
  const owner = subs.find((s) => s.sub.endpoint === sub.endpoint);
  if (owner && owner.accountId !== accountId)
    throw Object.assign(new Error('这个浏览器的推送已经绑定到另一个账号；请在浏览器里清除本站的通知权限后重试，或换个浏览器'), {
      status: 409,
    });
  subs = subs.filter((s) => s.sub.endpoint !== sub.endpoint);
  subs.push({ accountId, sub });
  saveSubs();
}

const ntfyEnabled = !!(config.ntfy.url && config.ntfy.token);
console.log(`[push] ntfy 推送：${ntfyEnabled ? `${config.ntfy.url} / ${config.ntfy.topic || '（只用账号自己的主题）'}` : '未配置'}`);

/** 账号的 ntfy 主题；管理员没设时用 .env 的 NTFY_TOPIC */
function ntfyTopic(accountId: string): string {
  const a = getAccount(accountId);
  return a?.ntfyTopic || (a?.role === 'admin' ? config.ntfy.topic : '');
}

/** 通过 ntfy 推送。用 JSON 方式发布，标题里的中文和表情不会有编码问题。 */
async function sendNtfy(accountId: string, title: string, body: string, url: string, ask = false): Promise<string> {
  const topic = ntfyTopic(accountId);
  if (!ntfyEnabled || !topic) return '未配置';
  try {
    const res = await fetch(config.ntfy.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.ntfy.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        topic,
        title,
        message: body || ' ',
        ...(ask ? { priority: 4 } : {}),
        ...(config.publicUrl ? { click: config.publicUrl + url } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return '已发送';
    const msg = `失败 ${res.status} ${(await res.text()).slice(0, 200)}`;
    console.warn('[push] ntfy', msg);
    return msg;
  } catch (err) {
    console.warn('[push] ntfy 发送失败', err);
    return `失败 ${(err as Error).message}`;
  }
}

async function sendWebPush(accountId: string, title: string, body: string, url: string, tag?: string): Promise<string> {
  const mine = subs.filter((s) => s.accountId === accountId).map((s) => s.sub);
  if (!mine.length) return '没有订阅';
  const payload = JSON.stringify({ title, body, url, ...(tag ? { tag } : {}) });
  const dead: string[] = [];
  const fails: string[] = [];
  let ok = 0;
  await Promise.all(
    mine.map(async (s) => {
      try {
        await webpush.sendNotification(s, payload, { TTL: 3600 });
        ok++;
      } catch (err: any) {
        if (err?.statusCode === 404 || err?.statusCode === 410) dead.push(s.endpoint);
        else fails.push(`${err?.statusCode ?? ''} ${String(err?.body ?? err?.message ?? '').slice(0, 80)}`.trim()),
          console.warn('[push] 网页推送失败', err?.statusCode ?? err, String(err?.body ?? '').slice(0, 200), String(s.endpoint).slice(0, 40));
      }
    }),
  );
  if (dead.length) {
    subs = subs.filter((s) => !dead.includes(s.sub.endpoint));
    saveSubs();
  }
  return `${ok}/${mine.length} 个设备已发送${fails.length ? `（失败：${[...new Set(fails)].join('；')}）` : ''}`;
}

/**
 * 推送过、还在手机通知栏里的事（"账号\ntag" → 推送时间）。存盘：relay 重启（部署）之后，处理完的事也能让手机清掉。
 * 3 天以上的忘掉（App 那边按 tag 清，清一条不存在的也没关系）
 */
const pushedFile = path.join(config.dataDir, 'pushed-tags.json');
const PUSHED_TTL = 3 * 86400_000;
const pushed = new Map<string, number>(
  (() => {
    try {
      return Object.entries(JSON.parse(fs.readFileSync(pushedFile, 'utf8')) as Record<string, number>);
    } catch {
      return [];
    }
  })(),
);
let pushedTimer: NodeJS.Timeout | null = null;
function savePushed() {
  pushedTimer ??= setTimeout(() => {
    pushedTimer = null;
    try {
      fs.writeFileSync(pushedFile, JSON.stringify(Object.fromEntries(pushed)));
    } catch (err) {
      console.warn('[push] pushed-tags 写盘失败', err);
    }
  }, 500);
}
function markPushed(accountId: string, tag: string) {
  const now = Date.now();
  for (const [k, at] of pushed) if (now - at > PUSHED_TTL) pushed.delete(k);
  pushed.set(`${accountId}\n${tag}`, now);
  savePushed();
}

/** 推送过、可能还在通知栏里的事（给 server.ts 兜底检查：哪些已经不等你了） */
export function pushedTags(): { accountId: string; tag: string }[] {
  return [...pushed.keys()].map((k) => {
    const i = k.indexOf('\n');
    return { accountId: k.slice(0, i), tag: k.slice(i + 1) };
  });
}

/**
 * 你处理过了：手机上 tag 这条推送清掉（新版 App；网页推送由打开的网页自己清，见 app.js）。
 * 只对推送过的 tag 发；返回是否发了
 */
export function clearNotify(accountId: string, tag: string): boolean {
  if (!pushed.delete(`${accountId}\n${tag}`)) return false;
  savePushed();
  clearOnDevices(accountId, tag);
  return true;
}

/**
 * 给一个账号同时发网页推送、ntfy 和 App 原生推送，返回各渠道的结果。url 是站内路径，如 /#/s/<id>。
 * tag：同一件事的推送用同一个 tag，手机上新的替换旧的（网页推送、新版 App；旧版 App 忽略它，照旧一条条显示）
 */
export async function notify(accountId: string, title: string, body: string, url: string, tag?: string, extra?: PushExtra) {
  // 通知栏只能显示纯文字：Markdown 符号在这个总出口去掉（plaintext.ts）
  title = plainText(title);
  body = plainText(body);
  if (extra?.lines) extra = { ...extra, lines: extra.lines.map(plainText) };
  if (tag) markPushed(accountId, tag);
  const app = sendToDevices(accountId, title, body, url, tag, extra); // [app-push]
  const [webPush, ntfy] = await Promise.all([
    sendWebPush(accountId, title, body, url, tag),
    sendNtfy(accountId, title, body, url, extra?.level === 'ask'),
  ]);
  return { webPush, ntfy, app };
}
