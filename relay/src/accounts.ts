import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './env';

/** 一个人的独立空间：自己的电脑、项目、会话和推送通道。 */
export interface Account {
  id: string;
  username: string;
  /** scrypt$<salt>$<hash>（base64url） */
  passHash: string;
  role: 'admin' | 'member';
  disabled?: boolean;
  timezone: string;
  createdAt: number;
  /** 改密码时加一，之前签发的登录令牌全部失效 */
  tokenGen?: number;
  /** ntfy 主题（可选）；管理员不设时用 .env 的 NTFY_TOPIC */
  ntfyTopic?: string;
  /** 新账号还没做第一次使用的配置（秘书模型、合并部署要不要先问）：网页登录后先弹配置页；做完删掉。老账号没有这个字段，不弹 */
  needsSetup?: boolean;
}

/** 一次性邀请链接，只存令牌的哈希 */
interface Invite {
  id: string;
  hash: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  usedAt?: number;
  usedBy?: string;
}

/** 电脑接入令牌：绑定一个账号和一台电脑，只存哈希 */
export interface MachineToken {
  id: string;
  accountId: string;
  machineId: string;
  machineName: string;
  hash: string;
  createdAt: number;
  lastUsedAt?: number;
}

interface Data {
  accounts: Account[];
  invites: Invite[];
  machineTokens: MachineToken[];
  /** 旧版共享令牌（.env 的 RELAY_AGENT_TOKEN）归属的账号，以及是否已停用 */
  /** blocked：断开过的电脑 id，不能再凭共享令牌连回来（共享令牌几台电脑共用，没法单独作废） */
  legacy: { accountId: string; disabled?: boolean; blocked?: string[] };
}

const INVITE_DAYS = 7;
const file = path.join(config.dataDir, 'accounts.json');
fs.mkdirSync(config.dataDir, { recursive: true });

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

export function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** scrypt 放到线程池里算，不卡住事件循环 */
function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 32, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

const formatHash = (salt: Buffer, key: Buffer) => `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return formatHash(salt, await scrypt(password, salt));
}

/** 只在启动时用（迁移、DUMMY_HASH） */
function hashPasswordSync(password: string): string {
  const salt = crypto.randomBytes(16);
  return formatHash(salt, crypto.scryptSync(password, salt, 32));
}

// 用户名不存在时也算一次哈希，响应时间不暴露用户名是否存在
const DUMMY_HASH = hashPasswordSync(crypto.randomUUID());

async function checkHash(password: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const got = await scrypt(password, Buffer.from(salt, 'base64url'));
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** 第一次启动（还没有账号文件）：用旧的全局密码创建管理员账号，现有数据都归它 */
function migrate(): Data {
  if (!config.password) {
    console.error('[relay] 还没有账号：请在 .env 里设置 RELAY_PASSWORD，作为管理员账号的初始密码');
    process.exit(1);
  }
  const admin: Account = {
    id: crypto.randomUUID(),
    username: config.adminUsername,
    passHash: hashPasswordSync(config.password),
    role: 'admin',
    timezone: 'Asia/Taipei',
    createdAt: Date.now(),
  };
  console.log(`[relay] 已创建管理员账号「${admin.username}」，密码是 .env 里的 RELAY_PASSWORD`);
  return { accounts: [admin], invites: [], machineTokens: [], legacy: { accountId: admin.id } };
}

const data: Data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : migrate();
data.invites ??= [];
data.machineTokens ??= [];
save();

function save() {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

/** 旧数据（没有账号 id 的会话、电脑、推送订阅）归属的账号 */
export const legacyAccountId = data.legacy.accountId;

export function getAccount(id: string | undefined): Account | undefined {
  return id ? data.accounts.find((a) => a.id === id) : undefined;
}

/** 账号存在且没有停用 */
export function activeAccount(id: string | undefined): Account | undefined {
  const a = getAccount(id);
  return a && !a.disabled ? a : undefined;
}

export function listAccounts(): Account[] {
  return data.accounts;
}

/** 网页能看到的账号信息（不含密码哈希） */
export function publicAccount(a: Account) {
  return {
    id: a.id,
    username: a.username,
    role: a.role,
    timezone: a.timezone,
    ntfyTopic: a.ntfyTopic ?? '',
    needsSetup: a.needsSetup ? true : undefined,
    legacyToken: a.id === data.legacy.accountId && config.agentToken ? { enabled: !data.legacy.disabled } : undefined,
  };
}

// ---------------- 登录 ----------------

// 登录限流：每个 IP 10 分钟内最多失败 5 次（邀请令牌错误也算）；
// 每个用户名 15 分钟内最多失败 10 次（换 IP 也挡得住猜密码）。
interface Limit {
  max: number;
  windowMs: number;
  map: Map<string, { count: number; until: number }>;
}
const ipLimit: Limit = { max: 5, windowMs: 10 * 60_000, map: new Map() };
const userLimit: Limit = { max: 10, windowMs: 15 * 60_000, map: new Map() };

function limited(l: Limit, key: string) {
  const f = l.map.get(key);
  return !!f && f.until > Date.now() && f.count >= l.max;
}

function fail(l: Limit, key: string) {
  const now = Date.now();
  const f = l.map.get(key);
  l.map.set(key, { count: f && f.until > now ? f.count + 1 : 1, until: now + l.windowMs });
}

// 定期清掉过期的记录，防止被大量不同 IP / 用户名撑大
setInterval(() => {
  const now = Date.now();
  for (const l of [ipLimit, userLimit]) for (const [k, f] of l.map) if (f.until <= now) l.map.delete(k);
}, 5 * 60_000).unref();

export async function login(ip: string, username: string, password: string): Promise<Account | 'bad' | 'locked' | 'disabled'> {
  const uname = username.trim().toLowerCase();
  if (limited(ipLimit, ip) || limited(userLimit, uname)) return 'locked';
  const a = data.accounts.find((x) => x.username.toLowerCase() === uname);
  const ok = await checkHash(password, a?.passHash ?? DUMMY_HASH);
  if (!a || !ok) {
    fail(ipLimit, ip);
    fail(userLimit, uname);
    return 'bad';
  }
  ipLimit.map.delete(ip);
  userLimit.map.delete(uname);
  return a.disabled ? 'disabled' : a;
}

function checkUsername(username: string): string {
  const u = username.trim();
  if (!/^[\w.\-一-龥]{2,32}$/.test(u)) throw new Error('用户名 2~32 个字符，只能用字母、数字、汉字、点、横线和下划线');
  if (data.accounts.some((a) => a.username.toLowerCase() === u.toLowerCase())) throw new Error('这个用户名已经有人用了');
  return u;
}

function checkPassword(password: string) {
  if (password.length < 8) throw new Error('密码至少 8 位');
  if (password.length > 200) throw new Error('密码太长');
}

function cleanTimezone(tz: unknown): string | undefined {
  const s = typeof tz === 'string' ? tz.trim() : '';
  if (!s || s.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat('en', { timeZone: s });
    return s;
  } catch {
    return undefined;
  }
}

export async function changePassword(a: Account, oldPassword: string, newPassword: string) {
  if (!(await checkHash(oldPassword, a.passHash))) throw new Error('原密码不对');
  checkPassword(newPassword);
  a.passHash = await hashPassword(newPassword);
  a.tokenGen = (a.tokenGen ?? 0) + 1;
  save();
}

export function updateSettings(a: Account, s: { timezone?: unknown; ntfyTopic?: unknown }) {
  if (s.timezone !== undefined) {
    const tz = cleanTimezone(s.timezone);
    if (!tz) throw new Error('时区无效');
    a.timezone = tz;
  }
  if (s.ntfyTopic !== undefined) {
    const t = String(s.ntfyTopic ?? '').trim();
    if (t && !/^[\w-]{1,64}$/.test(t)) throw new Error('ntfy 主题只能用字母、数字、横线和下划线');
    // 全局主题是管理员手机在订阅的，别人不能借用
    if (t && a.role !== 'admin' && t === config.ntfy.topic) throw new Error('这个主题不能用，请换一个');
    a.ntfyTopic = t || undefined;
  }
  save();
}

/** 第一次使用的配置做完了（见 onboard.ts）：以后不再弹 */
export function finishSetup(a: Account) {
  if (!a.needsSetup) return;
  delete a.needsSetup;
  save();
}

// ---------------- 邀请 ----------------

export function createInvite(admin: Account): { token: string; expiresAt: number } {
  const token = randomToken();
  const now = Date.now();
  // 顺手清掉过期和用过的
  data.invites = data.invites.filter((i) => !i.usedAt && i.expiresAt > now);
  const inv: Invite = { id: crypto.randomUUID(), hash: sha256(token), createdBy: admin.id, createdAt: now, expiresAt: now + INVITE_DAYS * 86400_000 };
  data.invites.push(inv);
  save();
  return { token, expiresAt: inv.expiresAt };
}

function findInvite(token: string): Invite | undefined {
  const h = sha256(String(token ?? ''));
  return data.invites.find((i) => safeEqual(i.hash, h) && !i.usedAt && i.expiresAt > Date.now());
}

export function inviteValid(token: string): { expiresAt: number } | null {
  const i = findInvite(token);
  return i ? { expiresAt: i.expiresAt } : null;
}

export async function signup(ip: string, token: string, username: string, password: string, timezone: unknown): Promise<Account> {
  if (limited(ipLimit, ip)) throw Object.assign(new Error('失败次数过多，请 10 分钟后再试'), { status: 429 });
  const inv = findInvite(token);
  if (!inv) {
    fail(ipLimit, ip);
    throw Object.assign(new Error('邀请链接无效或已过期'), { status: 400 });
  }
  checkUsername(username);
  checkPassword(password);
  const passHash = await hashPassword(password);
  // 算哈希期间可能有人用掉了同一个邀请或用户名，重新检查
  if (inv.usedAt) throw Object.assign(new Error('邀请链接无效或已过期'), { status: 400 });
  const u = checkUsername(username);
  const a: Account = {
    id: crypto.randomUUID(),
    username: u,
    passHash,
    role: 'member',
    timezone: cleanTimezone(timezone) ?? 'Asia/Taipei',
    createdAt: Date.now(),
    needsSetup: true,
  };
  data.accounts.push(a);
  inv.usedAt = Date.now();
  inv.usedBy = a.id;
  save();
  return a;
}

/** 管理员直接开通账号（处理“申请使用”时用，见 applications.ts）：生成一个初始密码，只返回这一次 */
export async function createMemberDirect(username: string, timezone?: unknown): Promise<{ account: Account; password: string }> {
  checkUsername(username);
  // 去掉容易看错的字符，方便口头 / 微信转告
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const password = Array.from(crypto.randomBytes(12), (b) => abc[b % abc.length]).join('');
  const passHash = await hashPassword(password);
  const u = checkUsername(username); // 算哈希期间可能有人注册了同名
  const a: Account = {
    id: crypto.randomUUID(),
    username: u,
    passHash,
    role: 'member',
    timezone: cleanTimezone(timezone) ?? 'Asia/Taipei',
    createdAt: Date.now(),
    needsSetup: true,
  };
  data.accounts.push(a);
  save();
  return { account: a, password };
}

export function setDisabled(id: string, disabled: boolean): Account {
  const a = getAccount(id);
  if (!a) throw new Error('账号不存在');
  if (a.role === 'admin') throw new Error('不能停用管理员账号');
  a.disabled = disabled || undefined;
  save();
  return a;
}

// ---------------- 电脑令牌 ----------------

/** 电脑 id 的写法和 agent 一致：小写字母、数字、点、横线 */
export function cleanMachineId(id: unknown): string {
  return String(id ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function listMachineTokens(accountId: string): Omit<MachineToken, 'hash'>[] {
  return data.machineTokens.filter((t) => t.accountId === accountId).map(({ hash, ...t }) => t);
}

/** 生成电脑令牌。同一台电脑已有令牌时替换掉（返回被替换的令牌 id，调用方负责断开它）。 */
export function createMachineToken(
  accountId: string,
  machineId: string,
  machineName: string,
): { token: string; record: MachineToken; replaced?: string } {
  if (!machineId) throw new Error('电脑 ID 只能用小写字母、数字、点和横线');
  const token = 'et_' + randomToken();
  const old = data.machineTokens.find((t) => t.accountId === accountId && t.machineId === machineId);
  data.machineTokens = data.machineTokens.filter((t) => t !== old);
  const record: MachineToken = {
    id: crypto.randomUUID(),
    accountId,
    machineId,
    machineName: machineName.trim().slice(0, 40) || machineId,
    hash: sha256(token),
    createdAt: Date.now(),
  };
  data.machineTokens.push(record);
  save();
  return { token, record, replaced: old?.id };
}

export function revokeMachineToken(accountId: string, id: string): MachineToken | null {
  const t = data.machineTokens.find((x) => x.id === id && x.accountId === accountId);
  if (!t) return null;
  data.machineTokens = data.machineTokens.filter((x) => x !== t);
  save();
  return t;
}

/** 这个账号里这台电脑有没有专属令牌 */
export function hasMachineToken(accountId: string, machineId: string): boolean {
  return data.machineTokens.some((t) => t.accountId === accountId && t.machineId === machineId);
}

/** 断开了的电脑：以后要用专属令牌（重新接上时会给）才能连 */
export function blockLegacyMachine(accountId: string, machineId: string) {
  if (!config.agentToken || accountId !== data.legacy.accountId || data.legacy.blocked?.includes(machineId)) return;
  data.legacy.blocked = [...(data.legacy.blocked ?? []), machineId];
  save();
}
export const legacyMachineBlocked = (machineId: string) => !!data.legacy.blocked?.includes(machineId);

export function setLegacyDisabled(disabled: boolean) {
  data.legacy.disabled = disabled || undefined;
  save();
}

export interface AgentIdentity {
  accountId: string;
  /** 电脑令牌的 id；旧版共享令牌没有 */
  tokenId?: string;
  /** 电脑令牌绑定的电脑；旧版共享令牌接受 hello 里自报的 */
  machineId?: string;
  machineName?: string;
}

/** 校验 agent 的令牌，返回它属于哪个账号、哪台电脑 */
export function verifyAgentToken(token: string | null | undefined): AgentIdentity | null {
  if (!token) return null;
  if (config.agentToken && !data.legacy.disabled && safeEqual(token, config.agentToken)) {
    return activeAccount(data.legacy.accountId) ? { accountId: data.legacy.accountId } : null;
  }
  const h = sha256(token);
  const t = data.machineTokens.find((x) => safeEqual(x.hash, h));
  if (!t || !activeAccount(t.accountId)) return null;
  t.lastUsedAt = Date.now();
  save();
  return { accountId: t.accountId, tokenId: t.id, machineId: t.machineId, machineName: t.machineName };
}

/** 令牌是否还有效（吊销、账号停用后连接要断开） */
export function agentTokenValid(id: AgentIdentity): boolean {
  if (!activeAccount(id.accountId)) return false;
  if (!id.tokenId) return !data.legacy.disabled && id.accountId === data.legacy.accountId;
  return data.machineTokens.some((t) => t.id === id.tokenId);
}
