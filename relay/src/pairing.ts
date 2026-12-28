// 电脑配对：装好的 Awen 桌面 App / 一行命令安装，不用手抄令牌就能把电脑接到自己的账号。
//
// 三种方式，最后都是给这台电脑生成一个专属令牌（accounts.createMachineToken，按账号隔离、可吊销），绝不发旧版共享令牌：
// 1. 电脑出码、手机确认（App 首次打开默认这个）：
//    POST /api/pair/start   （不用登录）电脑申请 → { code: 6 位数字, secret, expiresAt, url }；url 做成二维码，手机相机扫了直接打开确认页
//    GET  /api/pair/info?code=  （要登录）手机看是哪台电脑在申请（电脑名、系统、IP、时间）
//    POST /api/pair/confirm {code, machineName} （要登录）确认 → 生成令牌，挂在这条申请上
//    POST /api/pair/reject  {code}            （要登录）不是我的电脑
//    POST /api/pair/poll    {secret}          （不用登录）电脑凭 secret 取结果（只能取一次）
//    6 位码只用来让手机找到这条申请；电脑拿令牌靠只有它自己知道的 secret，猜中码也拿不到令牌，而且要账号主人亲手确认。
// 2. 手机出码、电脑兑换（一行命令安装、App 里“输入安装码”）：
//    POST /api/pair/invite  （要登录）→ { code: 10 位安装码, expiresAt }
//    POST /api/pair/redeem  {code, machineName, hostname, machineId?} （不用登录）→ 令牌
//    安装码兑换不需要再确认，所以用 10 位（约 50 比特）随机码 + 一次性 + 10 分钟过期 + 按 IP 限流。
// 3. 账号密码（App 里的备用入口）：POST /api/pair/login {username, password, machineName, hostname, machineId?}，走登录的失败限流。
import crypto from 'node:crypto';
import type http from 'node:http';
import * as accounts from './accounts';
import type { Account } from './accounts';

export const PAIR_TTL_MS = 10 * 60_000;
/** 电脑出码：同一 IP 10 分钟最多申请这么多次 */
const START_LIMIT = 20;
/** 兑换安装码失败：同一 IP 10 分钟最多这么多次 */
const REDEEM_FAIL_LIMIT = 10;
const GUESS_LIMIT = 10;

export interface DeviceInfo {
  hostname: string;
  machineName: string;
  os: string;
  /** 这台电脑以前用过的 machineId（重装后想沿用） */
  machineId?: string;
  /** 这台电脑在各个账号里用过的 machineId（用户名 → id，新版电脑端才报）：换到别的账号不会占了那边另一台同名电脑的 id，换回来还是原来那台 */
  homes?: Record<string, string>;
}

export interface PairResult {
  relayUrl: string;
  agentToken: string;
  machineId: string;
  machineName: string;
  username: string;
}

interface DevicePair {
  code: string;
  secret: string;
  device: DeviceInfo;
  ip: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'rejected';
  result?: PairResult;
}

interface Invite {
  code: string;
  accountId: string;
  expiresAt: number;
  relayUrl: string;
}

const devicePairs = new Map<string, DevicePair>();
const invites = new Map<string, Invite>();
const ipCount = new Map<string, { n: number; until: number }>();

export interface PairDeps {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readBody: (req: http.IncomingMessage) => Promise<any>;
  clientIp: (req: http.IncomingMessage) => string;
  /** 这个账号已有的电脑 id（在线或登记过的），起新 id 时避开 */
  machineIds: (accountId: string) => string[];
  /** 其中已经断开、只剩历史事项的：同一台接回来可以沿用 */
  pastIds?: (accountId: string) => string[];
  /** 换掉了同一台电脑的旧令牌：断开用旧令牌的连接 */
  onReplaced: () => void;
  /** 对外地址（PUBLIC_URL），没配就按请求拼 */
  publicUrl?: string;
  log?: (s: string) => void;
}

function bump(key: string, max: number, now = Date.now()): boolean {
  const c = ipCount.get(key);
  if (c && c.until > now) {
    if (c.n >= max) return false;
    c.n++;
  } else ipCount.set(key, { n: 1, until: now + PAIR_TTL_MS });
  return true;
}

const over = (key: string, max: number, now = Date.now()) => { const c = ipCount.get(key); return !!c && c.until > now && c.n >= max; };

function sweep(now = Date.now()) {
  for (const [k, p] of devicePairs) if (p.expiresAt <= now) devicePairs.delete(k);
  for (const [k, i] of invites) if (i.expiresAt <= now) invites.delete(k);
  for (const [k, c] of ipCount) if (c.until <= now) ipCount.delete(k);
}
setInterval(sweep, 60_000).unref();

/** 6 位数字码（避开已在用的） */
function sixDigits(): string {
  for (;;) {
    const c = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (!devicePairs.has(c)) return c;
  }
}

/** 10 位安装码：去掉容易看错的 0/O/1/I/L */
const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function inviteCode(): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += ALPHA[crypto.randomInt(0, ALPHA.length)];
  return s;
}

export function normalizeCode(code: unknown): string {
  return String(code ?? '').toUpperCase().replace(/[\s-]+/g, '');
}

function cleanHomes(h: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(h && typeof h === 'object' ? h : {}).slice(0, 20).map(([u, id]) => [u.slice(0, 64), accounts.cleanMachineId(id)]).filter(([, id]) => id));
}

function cleanDevice(b: any): DeviceInfo {
  const s = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, '').trim().slice(0, n) : '');
  const hostname = s(b?.hostname, 64) || 'pc';
  return { hostname, machineName: s(b?.machineName, 40) || hostname, os: s(b?.os, 40), machineId: accounts.cleanMachineId(b?.machineId) || undefined, ...(b?.homes && typeof b.homes === 'object' ? { homes: cleanHomes(b.homes) } : {}) };
}

/** 对外地址（https://host） */
export function publicBase(req: http.IncomingMessage, publicUrl = ''): string {
  if (publicUrl) return publicUrl;
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  if (!/^[\w.-]+(:\d+)?$/.test(host)) return '';
  const fwd = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
  const proto = fwd === 'http' || fwd === 'https' ? fwd : /^(localhost|127\.|\[?::1)/.test(host) ? 'http' : 'https';
  return `${proto}://${host}`;
}

export const wsUrl = (base: string) => base.replace(/^http/, 'ws') + '/ws';

/** 给这台电脑起 machineId：想沿用的旧 id 是本账号令牌登记过的就沿用（换令牌），否则按电脑名起一个不冲突的 */
export function pickMachineId(accountId: string, device: DeviceInfo, taken: string[], past: string[] = []): string {
  if (device.homes) {
    const home = device.homes[accounts.activeAccount(accountId)?.username ?? ''];
    if (home) return home;
  } else if (device.machineId && (accounts.hasMachineToken(accountId, device.machineId) || past.includes(device.machineId))) return device.machineId; // 旧版 App 不报 homes
  const base = (device.homes && device.machineId) || accounts.cleanMachineId(device.hostname.replace(/\.local$/i, '')) || 'pc';
  const used = new Set(taken);
  if (!used.has(base) && !accounts.hasMachineToken(accountId, base)) return base;
  for (let i = 2; ; i++) {
    const id = `${base.slice(0, 36)}-${i}`;
    if (!used.has(id) && !accounts.hasMachineToken(accountId, id)) return id;
  }
}

function issue(a: Account, device: DeviceInfo, machineName: string, relayUrl: string, d: PairDeps): PairResult {
  const machineId = pickMachineId(a.id, device, d.machineIds(a.id), d.pastIds?.(a.id));
  const name = machineName.trim().slice(0, 40) || device.machineName;
  const { token, replaced } = accounts.createMachineToken(a.id, machineId, name);
  if (replaced) d.onReplaced();
  d.log?.(`[pair] ${a.username} 添加了电脑 ${name}（${machineId}）`);
  return { relayUrl, agentToken: token, machineId, machineName: name, username: a.username };
}

/** 服务器替一台刚断开的电脑出配对码（unbind.ts）：不用它自己再来申请；secret 只交给那台电脑 */
export function mintPair(device: DeviceInfo, base: string) {
  const now = Date.now();
  const p: DevicePair = { code: sixDigits(), secret: crypto.randomBytes(24).toString('base64url'), device, ip: '', createdAt: now, expiresAt: now + PAIR_TTL_MS, status: 'pending' };
  devicePairs.set(p.code, p);
  return {
    pair: { code: p.code, secret: p.secret, expiresAt: p.expiresAt, url: `${base}/#pair=${p.code}` },
    setHomes: (h: unknown) => { p.device.homes = cleanHomes(h); },
    cancel: () => { devicePairs.delete(p.code); },
  };
}

/** 不用登录的配对接口；处理了返回 true */
export async function handlePairPublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: PairDeps): Promise<boolean> {
  if (req.method !== 'POST' || !url.pathname.startsWith('/api/pair/')) return false;
  const ip = d.clientIp(req);
  const base = publicBase(req, d.publicUrl);
  switch (url.pathname) {
    case '/api/pair/start': {
      if (!bump(`start:${ip}`, START_LIMIT)) return d.json(res, 429, { error: '申请太频繁，过几分钟再试' }), true;
      const device = cleanDevice(await d.readBody(req));
      const now = Date.now();
      const p: DevicePair = { code: sixDigits(), secret: crypto.randomBytes(24).toString('base64url'), device, ip, createdAt: now, expiresAt: now + PAIR_TTL_MS, status: 'pending' };
      devicePairs.set(p.code, p);
      d.json(res, 200, { code: p.code, secret: p.secret, expiresAt: p.expiresAt, url: `${base}/#pair=${p.code}` });
      return true;
    }
    case '/api/pair/poll': {
      const { secret } = await d.readBody(req);
      const p = [...devicePairs.values()].find((x) => typeof secret === 'string' && secret.length > 10 && accounts.safeEqual(x.secret, secret));
      if (!p || p.expiresAt <= Date.now()) return d.json(res, 200, { status: 'expired' }), true;
      if (p.status === 'pending') return d.json(res, 200, { status: 'pending', expiresAt: p.expiresAt }), true;
      devicePairs.delete(p.code);
      d.json(res, 200, p.status === 'approved' ? { status: 'approved', ...p.result } : { status: 'rejected' });
      return true;
    }
    case '/api/pair/redeem': {
      const b = await d.readBody(req);
      const code = normalizeCode(b?.code);
      const inv = invites.get(code);
      if (!inv || inv.expiresAt <= Date.now()) {
        if (!bump(`redeem:${ip}`, REDEEM_FAIL_LIMIT)) return d.json(res, 429, { error: '失败次数过多，过 10 分钟再试' }), true;
        return d.json(res, 404, { error: '安装码不对或已过期（10 分钟内有效、只能用一次），在手机上重新生成' }), true;
      }
      const a = accounts.activeAccount(inv.accountId);
      invites.delete(code);
      if (!a) return d.json(res, 403, { error: '账号已停用' }), true;
      const device = cleanDevice(b);
      d.json(res, 200, { status: 'approved', ...issue(a, device, device.machineName, inv.relayUrl || wsUrl(base), d) });
      return true;
    }
    case '/api/pair/login': {
      const b = await d.readBody(req);
      const r = await accounts.login(ip, String(b?.username ?? ''), String(b?.password ?? ''));
      if (r === 'locked') return d.json(res, 429, { error: '失败次数过多，请 10 分钟后再试' }), true;
      if (r === 'bad') return d.json(res, 401, { error: '用户名或密码错误' }), true;
      if (r === 'disabled') return d.json(res, 403, { error: '这个账号已停用' }), true;
      const device = cleanDevice(b);
      d.json(res, 200, { status: 'approved', ...issue(r, device, device.machineName, wsUrl(base), d) });
      return true;
    }
    // 电脑端 App 第 1 步“我有邀请链接”：凭邀请注册（同 /api/signup 的邀请校验、失败限流、用户名密码规则），顺手把这台电脑接上
    case '/api/pair/signup': {
      const b = await d.readBody(req);
      let a: Account;
      try {
        a = await accounts.signup(ip, String(b?.invite ?? ''), String(b?.username ?? ''), String(b?.password ?? ''), b?.timezone);
      } catch (err) {
        // 用户名重复、密码太短这类校验错误没带状态码：按 400 回给电脑端显示
        return d.json(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message }), true;
      }
      d.log?.(`[relay] 新成员：${a.username}（在电脑端注册）`);
      const device = cleanDevice(b);
      d.json(res, 200, { status: 'approved', ...issue(a, device, device.machineName, wsUrl(base), d) });
      return true;
    }
  }
  return false;
}

/** 要登录的配对接口（手机这边）；处理了返回 true */
export async function handlePairApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, a: Account, d: PairDeps): Promise<boolean> {
  if (!url.pathname.startsWith('/api/pair/')) return false;
  const route = `${req.method} ${url.pathname}`;
  const base = publicBase(req, d.publicUrl);
  // 6 位数能被试出来：同一个账号 / 同一个 IP 试错太多次就先不让试了（对的也不认）
  const keys = [[`guess:${a.id}`, GUESS_LIMIT], [`guess-ip:${d.clientIp(req)}`, GUESS_LIMIT * 3]] as const;
  const find = (code: unknown) => {
    if (keys.some(([k, max]) => over(k, max))) throw Object.assign(new Error('试错太多次了，过 10 分钟再试'), { status: 429 });
    const p = devicePairs.get(normalizeCode(code));
    if (p && p.expiresAt > Date.now() && p.status === 'pending') return p;
    for (const [k, max] of keys) bump(k, max);
    return undefined;
  };
  if (route === 'GET /api/pair/info') {
    const p = find(url.searchParams.get('code'));
    if (!p) return d.json(res, 404, { error: '配对码不对或已过期：看电脑上显示的码，或让电脑换一个' }), true;
    d.json(res, 200, { code: p.code, hostname: p.device.hostname, machineName: p.device.machineName, os: p.device.os, ip: p.ip, createdAt: p.createdAt, expiresAt: p.expiresAt });
    return true;
  }
  if (route === 'POST /api/pair/confirm') {
    const b = await d.readBody(req);
    const p = find(b?.code);
    if (!p) return d.json(res, 404, { error: '配对码不对或已过期' }), true;
    p.result = issue(a, p.device, String(b?.machineName ?? '') || p.device.machineName, wsUrl(base), d);
    p.status = 'approved';
    d.json(res, 200, { ok: true, machineId: p.result.machineId, machineName: p.result.machineName });
    return true;
  }
  if (route === 'POST /api/pair/reject') {
    const p = find((await d.readBody(req))?.code);
    if (p) p.status = 'rejected';
    d.json(res, 200, { ok: true });
    return true;
  }
  if (route === 'POST /api/pair/invite') {
    sweep();
    const mine = [...invites.values()].filter((i) => i.accountId === a.id);
    if (mine.length >= 10) return d.json(res, 429, { error: '没用的安装码太多了，过 10 分钟再生成' }), true;
    let code = inviteCode();
    while (invites.has(code)) code = inviteCode();
    const inv: Invite = { code, accountId: a.id, expiresAt: Date.now() + PAIR_TTL_MS, relayUrl: wsUrl(base) };
    invites.set(code, inv);
    d.json(res, 200, {
      code,
      expiresAt: inv.expiresAt,
      mac: `curl -fsSL ${base}/i/${code}.sh | bash`,
      win: `irm ${base}/i/${code}.ps1 | iex`,
    });
    return true;
  }
  return false;
}

/** 测试用：清空 */
export function _resetPairing() {
  devicePairs.clear();
  invites.clear();
  ipCount.clear();
}
