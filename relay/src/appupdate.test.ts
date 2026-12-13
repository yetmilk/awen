// 安卓 App 内更新：npx tsx --test src/appupdate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentRelease, issueTicket, publicRelease, ticketFile } from './appupdate';

function makeDir(over: Record<string, unknown> = {}, body = 'fake apk') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-'));
  fs.writeFileSync(path.join(dir, 'errand-android-2.apk'), body);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const meta = { versionCode: 2, versionName: '1.1', file: 'errand-android-2.apk', size: Buffer.byteLength(body), sha256: sha, src: 'x', commit: 'c', ...over };
  fs.writeFileSync(path.join(dir, 'android.json'), JSON.stringify(meta));
  return dir;
}

test('读到完整的安装包信息', () => {
  const r = currentRelease(makeDir());
  assert.equal(r?.versionCode, 2);
  assert.equal(r?.versionName, '1.1');
  assert.deepEqual(Object.keys(publicRelease(r)).sort(), ['available', 'sha256', 'size', 'versionCode', 'versionName']);
});

test('没有目录、大小对不上、文件名不对、校验值不对：当作没有（不给出下载不了的更新）', () => {
  assert.equal(currentRelease(path.join(os.tmpdir(), 'no-such-dir-xyz')), null);
  assert.equal(currentRelease(makeDir({ size: 1 })), null);
  assert.equal(currentRelease(makeDir({ file: '../etc/passwd' })), null);
  assert.equal(currentRelease(makeDir({ sha256: 'abc' })), null);
  assert.equal(currentRelease(makeDir({ versionCode: 0 })), null);
  assert.deepEqual(publicRelease(null), { available: false });
});

test('下载凭证 30 分钟内有效，过期作废；文件名只留安全字符', () => {
  const r = currentRelease(makeDir({ versionName: '1.1 "x"/..' }))!;
  const t0 = 1_800_000_000_000;
  const t = issueTicket(r, t0);
  const id = t.url.split('/')[3];
  assert.match(t.url, /^\/dl\/android\/[\w-]{20,}\/Awen-1\.1x\.\.\.apk$/);
  assert.equal(t.sha256, r.sha256);
  assert.ok(ticketFile(id, t0 + 29 * 60_000));
  assert.equal(ticketFile(id, t0 + 31 * 60_000), null);
  assert.equal(ticketFile(id, t0), null, '过期后删掉了');
  assert.equal(ticketFile('nope'), null);
});
