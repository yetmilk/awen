// iOS 推送档位：npx tsx --test src/apns-level.test.ts（在 relay 目录下）
// ask（待你处理、待办到点）响铃；info（Awen 普通聊天消息）不带 sound、passive 静默进通知中心。经 devicepush → 假 APNs 端到端核对负载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apnslv-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.RELAY_SECRET ??= 'x'.repeat(40);
process.env.RELAY_PASSWORD ??= 'pw123456';
process.env.IOS_CONFIG = path.join(tmp, 'ios.json');
for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPIC', 'APNS_KEY', 'APNS_KEY_FILE', 'APNS_HOST_PRODUCTION', 'APNS_HOST_SANDBOX', 'IOS_TESTFLIGHT_URL'])
  delete process.env[k];

const apns = await import('./apns');
const devicepush = await import('./devicepush');

const pem = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const TOKEN = 'ef'.repeat(32);

test('负载：ask 响铃（sound default + active）；info 不响（无 sound + passive）；不写档位按 ask', () => {
  const ask = JSON.parse(apns.payload({ id: 'i', title: '待你处理', body: 'b', url: '/#/needs', tag: 'ua:1', level: 'ask' }));
  assert.equal(ask.aps.sound, 'default');
  assert.equal(ask.aps['interruption-level'], 'active');
  assert.equal(ask.level, 'ask');
  const info = JSON.parse(apns.payload({ id: 'i', title: '3 条未读消息', body: 'b', url: '/#/sup', tag: 'unread', level: 'info' }));
  assert.equal('sound' in info.aps, false);
  assert.equal(info.aps['interruption-level'], 'passive');
  assert.equal(info.level, 'info');
  assert.equal(info.aps.alert.title, '3 条未读消息');
  const def = JSON.parse(apns.payload({ id: 'i', title: 't', body: 'b', url: '' }));
  assert.equal(def.aps.sound, 'default');
});

test('devicepush → APNs：档位传到负载里（info 静音、ask 响铃、没给档位的测试通知响铃）', async () => {
  const seen: any[] = [];
  const server = http2.createServer();
  server.on('stream', (stream) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      stream.respond({ ':status': 200 });
      stream.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fs.writeFileSync(process.env.IOS_CONFIG!, JSON.stringify({ apns: { keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'app.errand.awen', key: pem, hosts: { production: origin, sandbox: origin } } }));
  devicepush.registerDevice('accL', { deviceId: 'ios-device-lv01', platform: 'ios', model: 'iPhone', appVersion: '1.0', apnsToken: TOKEN });
  devicepush.sendToDevices('accL', 'Awen', '聊天消息', '/#/sup', 'unread', { level: 'info', count: 2 });
  await new Promise((r) => setTimeout(r, 200));
  devicepush.sendToDevices('accL', '待你处理', '要你授权', '/#/needs', 'ua:1', { level: 'ask' });
  await new Promise((r) => setTimeout(r, 200));
  devicepush.sendToDevices('accL', 'Awen', '这是一条测试通知', '/');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(seen.length, 3);
  assert.equal('sound' in seen[0].aps, false, 'info 不响铃');
  assert.equal(seen[0].aps['interruption-level'], 'passive');
  assert.equal(seen[1].aps.sound, 'default', 'ask 响铃');
  assert.equal(seen[1].aps['interruption-level'], 'active');
  assert.equal(seen[2].aps.sound, 'default', '测试通知照旧响铃');
  server.close();
  apns.closeAll();
});
