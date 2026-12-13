// ============ 申请使用（注册方式 A：邀请制 + 申请） ============
// 访客在登录页点“申请使用”，留下称呼、联系方式、用途；管理员在“设置 → 成员”里看到，
// 同意 → 生成一条注册链接（原来的邀请链接，7 天、一次）发给对方，或者直接开通账号（给一个初始密码）；拒绝 → 只标记，不通知对方。
// 原来的“邀请成员”生成链接流程不变。
//
// 不用登录：
//   GET  /api/apply          → { open }            登录页要不要显示“申请使用”
//   POST /api/apply          { name, contact, purpose, website(诱饵，必须空) } → { ok }
// 管理员：
//   GET  /api/admin/applications            → { open, items: 待处理的 + 最近处理过的 }
//   POST /api/admin/applications/approve    { id, mode: 'link' } → { token, expiresAt, items }
//                                           { id, mode: 'direct', username } → { username, password, items }
//   POST /api/admin/applications/reject     { id } → { items }
//   POST /api/admin/applications/settings   { open } → { open }
//
// 防滥用：字段限长；同一 IP 每小时最多 3 条、每天 10 条；同一联系方式还有待处理的就不重复收；
// 待处理总数上限 100（满了先不收，让管理员先处理）；隐藏的诱饵字段被填了就假装成功、不存。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import { config } from './env';
import * as accounts from './accounts';
import type { Account } from './accounts';

export const LIMITS = { name: 40, contact: 80, purpose: 300 };
const PER_IP_HOUR = 3;
const PER_IP_DAY = 10;
const MAX_PENDING = 100;
/** 处理过的申请留多久（管理员能看到“最近处理过的”） */
const KEEP_DONE_MS = 30 * 86400_000;

export interface Application {
  id: string;
  name: string;
  contact: string;
  purpose: string;
  createdAt: number;
  /** IP 的哈希，只用来限频 */
  ipHash: string;
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: number;
  /** 同意的方式：发注册链接 / 直接开通（开通的用户名） */
  via?: 'link' | 'direct';
  username?: string;
}

interface Data {
  /** 登录页显示“申请使用”（管理员能关） */
  open: boolean;
  items: Application[];
}

const file = () => path.join(config.dataDir, 'applications.json');
let data: Data | null = null;

function load(): Data {
  if (data) return data;
  try {
    data = JSON.parse(fs.readFileSync(file(), 'utf8')) as Data;
  } catch {
    data = { open: true, items: [] };
  }
  data.items ??= [];
  if (typeof data.open !== 'boolean') data.open = true;
  return data;
}

function save() {
  const d = load();
  const now = Date.now();
  d.items = d.items.filter((a) => a.status === 'pending' || now - (a.decidedAt ?? a.createdAt) < KEEP_DONE_MS);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(d, null, 1), { mode: 0o600 });
  fs.renameSync(file() + '.tmp', file());
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64url').slice(0, 16);
const err = (status: number, message: string) => Object.assign(new Error(message), { status });

/** 去掉控制字符、合并空白、限长 */
export function cleanField(v: unknown, max: number, multiline = false): string {
  let s = String(v ?? '').replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, ' ');
  s = multiline ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  return s.trim().slice(0, max);
}

export function isOpen(): boolean {
  return load().open;
}

export function setOpen(open: boolean) {
  load().open = !!open;
  save();
}

/** 收一条申请。返回 'ok' | 'ignored'（诱饵被填，假装成功）；不合格抛带 status 的错误 */
export function submit(ip: string, body: Record<string, unknown>, now = Date.now()): 'ok' | 'ignored' {
  const d = load();
  if (!d.open) throw err(403, '现在不接受申请，请直接联系管理员要注册链接');
  if (String(body.website ?? '').trim()) return 'ignored';
  const name = cleanField(body.name, LIMITS.name);
  const contact = cleanField(body.contact, LIMITS.contact);
  const purpose = cleanField(body.purpose, LIMITS.purpose, true);
  if (String(body.name ?? '').trim().length > LIMITS.name) throw err(400, `称呼最多 ${LIMITS.name} 个字`);
  if (String(body.contact ?? '').trim().length > LIMITS.contact) throw err(400, `联系方式最多 ${LIMITS.contact} 个字`);
  if (String(body.purpose ?? '').trim().length > LIMITS.purpose) throw err(400, `用途最多 ${LIMITS.purpose} 个字`);
  if (!name) throw err(400, '请填写怎么称呼你');
  if (contact.length < 3) throw err(400, '请填写联系方式（微信 / 邮箱 / 手机），管理员要靠它把注册链接发给你');
  const ipHash = sha(ip);
  const mine = d.items.filter((a) => a.ipHash === ipHash);
  if (mine.filter((a) => now - a.createdAt < 3600_000).length >= PER_IP_HOUR || mine.filter((a) => now - a.createdAt < 86400_000).length >= PER_IP_DAY) {
    throw err(429, '提交太频繁了，请过一会儿再试');
  }
  if (d.items.some((a) => a.status === 'pending' && a.contact.toLowerCase() === contact.toLowerCase())) {
    throw err(409, '这个联系方式已经提交过申请，还在等管理员处理');
  }
  if (d.items.filter((a) => a.status === 'pending').length >= MAX_PENDING) throw err(503, '申请太多，管理员还没处理完，请过几天再试');
  d.items.push({ id: crypto.randomUUID(), name, contact, purpose, createdAt: now, ipHash, status: 'pending' });
  save();
  return 'ok';
}

/** 管理员看到的列表：待处理的（旧的在前）+ 最近处理过的 20 条（新的在前） */
export function adminList() {
  const d = load();
  const pub = ({ ipHash, ...a }: Application) => a;
  const pending = d.items.filter((a) => a.status === 'pending').sort((a, b) => a.createdAt - b.createdAt);
  const done = d.items.filter((a) => a.status !== 'pending').sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0)).slice(0, 20);
  return { open: d.open, items: [...pending, ...done].map(pub) };
}

function pendingById(id: unknown): Application {
  const a = load().items.find((x) => x.id === String(id ?? ''));
  if (!a) throw err(404, '申请不存在（可能已经清理）');
  if (a.status !== 'pending') throw err(409, a.status === 'approved' ? '这条申请已经同意过了' : '这条申请已经拒绝了');
  return a;
}

export function reject(id: unknown) {
  const a = pendingById(id);
  a.status = 'rejected';
  a.decidedAt = Date.now();
  save();
}

export async function approve(admin: Account, id: unknown, mode: unknown, username: unknown) {
  const a = pendingById(id);
  if (mode === 'direct') {
    const r = await accounts.createMemberDirect(String(username ?? ''));
    if (a.status !== 'pending') throw err(409, '这条申请已经处理过了'); // 算密码哈希期间被别人处理了
    Object.assign(a, { status: 'approved', decidedAt: Date.now(), via: 'direct', username: r.account.username });
    save();
    return { username: r.account.username, password: r.password };
  }
  const inv = accounts.createInvite(admin);
  Object.assign(a, { status: 'approved', decidedAt: Date.now(), via: 'link' });
  save();
  return inv;
}

export function pendingCount(): number {
  return load().items.filter((a) => a.status === 'pending').length;
}

export interface ApplyDeps {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readBody: (req: http.IncomingMessage) => Promise<any>;
  clientIp: (req: http.IncomingMessage) => string;
  /** 有新申请：通知管理员（推送） */
  notifyAdmins: (title: string, body: string) => void;
}

/** 不用登录的两个接口；处理了返回 true */
export async function handleApplyPublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: ApplyDeps): Promise<boolean> {
  if (url.pathname !== '/api/apply') return false;
  if (req.method === 'GET') return d.json(res, 200, { open: isOpen() }), true;
  if (req.method !== 'POST') return false;
  const body = (await d.readBody(req)) ?? {};
  const r = submit(d.clientIp(req), body);
  if (r === 'ok') {
    const n = pendingCount();
    d.notifyAdmins('有人申请使用 Awen', `${cleanField(body.name, LIMITS.name)}（${cleanField(body.contact, LIMITS.contact)}）${n > 1 ? `，共 ${n} 条待处理` : ''}`);
  }
  d.json(res, 200, { ok: true });
  return true;
}

/** 管理员接口（调用方已确认是管理员）；处理了返回 true */
export async function handleApplyAdmin(req: http.IncomingMessage, res: http.ServerResponse, url: URL, admin: Account, d: ApplyDeps): Promise<boolean> {
  if (!url.pathname.startsWith('/api/admin/applications')) return false;
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/admin/applications') return d.json(res, 200, adminList()), true;
  if (route === 'POST /api/admin/applications/approve') {
    const b = (await d.readBody(req)) ?? {};
    const r = await approve(admin, b.id, b.mode, b.username);
    return d.json(res, 200, { ...r, ...adminList() }), true;
  }
  if (route === 'POST /api/admin/applications/reject') {
    reject(((await d.readBody(req)) ?? {}).id);
    return d.json(res, 200, adminList()), true;
  }
  if (route === 'POST /api/admin/applications/settings') {
    setOpen(!!((await d.readBody(req)) ?? {}).open);
    return d.json(res, 200, adminList()), true;
  }
  return false;
}

/** 测试用：换数据目录后重新读 */
export function _reset() {
  data = null;
}
