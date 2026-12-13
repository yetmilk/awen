// 申请使用（applications.ts）：npx tsx --test src/applications.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-test-'));
process.env.DATA_DIR = dir;
process.env.RELAY_PASSWORD ??= 'pw123456';
process.env.RELAY_SECRET ??= 'x'.repeat(40);
const ap = await import('./applications');
const accounts = await import('./accounts');
const admin = accounts.listAccounts().find((a) => a.role === 'admin')!;

const ok = (ip: string, contact: string, extra: Record<string, unknown> = {}) => ap.submit(ip, { name: '小周', contact, purpose: '改官网', ...extra });
const status = (fn: () => unknown) => {
  try { fn(); } catch (e) { return (e as { status?: number }).status; }
  return 0;
};

test('收申请、去掉控制字符、截断', () => {
  assert.equal(ap.submit('1.1.1.1', { name: ' 小\u0007周 ', contact: '微信  zhou_dev', purpose: '第一行\n\n\n\n第二行' }), 'ok');
  const it = ap.adminList().items.at(-1)!;
  assert.equal(it.name, '小 周');
  assert.equal(it.contact, '微信 zhou_dev');
  assert.equal(it.purpose, '第一行\n\n第二行');
  assert.ok(!('ipHash' in it), '管理员列表里不带 IP 哈希');
});

test('字段必填和长度上限', () => {
  assert.equal(status(() => ap.submit('2.2.2.2', { name: '', contact: 'a@b.c' })), 400);
  assert.equal(status(() => ap.submit('2.2.2.2', { name: '甲', contact: '' })), 400);
  assert.equal(status(() => ap.submit('2.2.2.2', { name: 'x'.repeat(41), contact: 'a@b.c' })), 400);
  assert.equal(status(() => ap.submit('2.2.2.2', { name: '甲', contact: 'x'.repeat(81) })), 400);
  assert.equal(status(() => ap.submit('2.2.2.2', { name: '甲', contact: 'a@b.c', purpose: 'x'.repeat(301) })), 400);
});

test('诱饵字段被填：假装成功、不存', () => {
  const n = ap.adminList().items.length;
  assert.equal(ok('3.3.3.3', 'bot@x.com', { website: 'http://spam' }), 'ignored');
  assert.equal(ap.adminList().items.length, n);
});

test('同一联系方式还在等就不重复收', () => {
  assert.equal(ok('4.4.4.4', 'Same@x.com'), 'ok');
  assert.equal(status(() => ok('4.4.4.5', 'same@x.com')), 409);
});

test('同一 IP 每小时最多 3 条', () => {
  for (let i = 0; i < 3; i++) assert.equal(ok('5.5.5.5', `u${i}@x.com`), 'ok');
  assert.equal(status(() => ok('5.5.5.5', 'u9@x.com')), 429);
  // 一小时后可以再交
  assert.equal(ap.submit('5.5.5.5', { name: '甲', contact: 'later@x.com' }, Date.now() + 3601_000), 'ok');
});

test('同意：发注册链接，链接能注册；不能重复处理', async () => {
  ok('6.6.6.6', 'link@x.com');
  const id = ap.adminList().items.find((a) => a.contact === 'link@x.com')!.id;
  const r = (await ap.approve(admin, id, 'link', '')) as { token: string; expiresAt: number };
  assert.ok(r.token && r.expiresAt > Date.now());
  assert.ok(accounts.inviteValid(r.token), '生成的是原来的邀请链接');
  const a = await accounts.signup('6.6.6.6', r.token, 'linkuser', 'pw-12345678', 'Asia/Shanghai');
  assert.equal(a.role, 'member');
  const it = ap.adminList().items.find((x) => x.id === id)!;
  assert.equal(it.status, 'approved');
  assert.equal(it.via, 'link');
  await assert.rejects(ap.approve(admin, id, 'link', ''), (e: { status?: number }) => e.status === 409);
});

test('同意：直接开通，给初始密码能登录', async () => {
  ok('7.7.7.7', 'direct@x.com');
  const id = ap.adminList().items.find((a) => a.contact === 'direct@x.com')!.id;
  await assert.rejects(ap.approve(admin, id, 'direct', 'x'), /用户名/);
  assert.equal(ap.adminList().items.find((x) => x.id === id)!.status, 'pending', '用户名不合格时申请还在');
  const r = (await ap.approve(admin, id, 'direct', 'zhou')) as { username: string; password: string };
  assert.equal(r.username, 'zhou');
  assert.ok(r.password.length >= 12);
  const login = await accounts.login('7.7.7.7', 'zhou', r.password);
  assert.ok(typeof login === 'object' && login.username === 'zhou' && login.needsSetup);
  assert.equal(ap.adminList().items.find((x) => x.id === id)!.username, 'zhou');
});

test('拒绝；关掉申请后不收', () => {
  ok('8.8.8.8', 'rej@x.com');
  const id = ap.adminList().items.find((a) => a.contact === 'rej@x.com')!.id;
  ap.reject(id);
  assert.equal(ap.adminList().items.find((x) => x.id === id)!.status, 'rejected');
  assert.equal(status(() => ap.reject(id)), 409);
  ap.setOpen(false);
  assert.equal(ap.isOpen(), false);
  assert.equal(status(() => ok('9.9.9.9', 'closed@x.com')), 403);
  ap.setOpen(true);
});

test('存盘后重新读还在', () => {
  const n = ap.adminList().items.length;
  ap._reset();
  assert.equal(ap.adminList().items.length, n);
  assert.equal(ap.isOpen(), true);
});
