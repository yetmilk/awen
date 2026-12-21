// iOS App 推送（APNs）：npx tsx --test src/apns.test.ts（在 relay 目录下）
// 用本地明文 HTTP/2 假服务器代替苹果的 APNs，核对请求头、JWT 签名、负载，以及 410 / BadDeviceToken / ExpiredProviderToken 的处理。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.RELAY_SECRET ??= 'x'.repeat(40);
process.env.RELAY_PASSWORD ??= 'pw123456';
process.env.IOS_CONFIG = path.join(tmp, 'ios.json');
for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPIC', 'APNS_KEY', 'APNS_KEY_FILE', 'APNS_HOST_PRODUCTION', 'APNS_HOST_SANDBOX', 'IOS_TESTFLIGHT_URL'])
  delete process.env[k];

const apns = await import('./apns');
const devicepush = await import('./devicepush');
const iosapp = await import('./iosapp');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const TOKEN = 'ab'.repeat(32);

interface Seen {
  host: string;
  headers: http2.IncomingHttpHeaders;
  body: any;
}
/** 假 APNs：按 reply(请求) 决定回什么 */
function fakeApns(reply: (s: Seen) => { status: number; reason?: string }) {
  const seen: Seen[] = [];
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      const s: Seen = { host: String(headers[':authority']), headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') };
      seen.push(s);
      const r = reply(s);
      stream.respond({ ':status': r.status, 'content-type': 'application/json' });
      stream.end(r.reason ? JSON.stringify({ reason: r.reason }) : '');
    });
  });
  return new Promise<{ origin: string; seen: Seen[]; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => server.close() }),
    ),
  );
}

function writeConfig(over: Record<string, unknown> = {}, apnsOver: Record<string, unknown> = {}) {
  fs.writeFileSync(
    process.env.IOS_CONFIG!,
    JSON.stringify({ apns: { keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'app.errand.awen', key: pem, ...apnsOver }, ...over }),
  );
}

function verifyJwt(auth: string) {
  const [h, c, sig] = auth.replace(/^bearer /, '').split('.');
  const ok = crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  return { ok, head: JSON.parse(Buffer.from(h, 'base64url').toString()), claims: JSON.parse(Buffer.from(c, 'base64url').toString()) };
}

after(async () => {
  apns.closeAll();
  await new Promise((r) => setTimeout(r, 700)); // 等 devicepush 的延迟保存写完再删目录
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('配置：没有文件时说“还没配”，缺字段时说缺什么，密钥不对时说格式不对；TestFlight 链接只认 https', () => {
  const file = path.join(tmp, 'nope.json');
  assert.equal(apns.readConfig(file, {}).apns, null);
  assert.match(apns.readConfig(file, {}).problem, /还没配/);
  assert.match(apns.readConfig(file, { APNS_KEY_ID: 'K' }).problem, /缺 teamId、key/);
  assert.match(apns.readConfig(file, { APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T', APNS_KEY: 'not a key' }).problem, /格式不对/);
  const ok = apns.readConfig(file, { APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T', APNS_KEY: pem, IOS_TESTFLIGHT_URL: 'http://x' });
  assert.equal(ok.apns?.topic, 'app.errand.awen');
  assert.equal(ok.apns?.hosts.production, 'https://api.push.apple.com');
  assert.equal(ok.testflightUrl, '');
  // 文件里写 keyFile（相对 ios.json 所在目录）
  fs.writeFileSync(path.join(tmp, 'AuthKey_K.p8'), pem);
  const f2 = path.join(tmp, 'kf.json');
  fs.writeFileSync(f2, JSON.stringify({ apns: { keyId: 'K', teamId: 'T', keyFile: 'AuthKey_K.p8' }, testflightUrl: 'https://testflight.apple.com/join/abc' }));
  const c2 = apns.readConfig(f2, {});
  assert.ok(c2.apns);
  assert.equal(c2.testflightUrl, 'https://testflight.apple.com/join/abc');
  // 环境变量优先
  assert.equal(apns.readConfig(f2, { APNS_TOPIC: 'x.y' }).apns?.topic, 'x.y');
});

test('JWT：ES256、kid = keyId、iss = teamId，签名能用公钥验过', () => {
  const t = apns.providerToken({ keyId: 'KEY1234567', teamId: 'TEAM123456', key: pem }, 1_800_000_000_000);
  const v = verifyJwt(t);
  assert.equal(v.ok, true);
  assert.deepEqual(v.head, { alg: 'ES256', kid: 'KEY1234567' });
  assert.deepEqual(v.claims, { iss: 'TEAM123456', iat: 1_800_000_000 });
});

test('负载：标题正文太长会截断，整体不超过 4KB；tag 进 thread-id 和自定义字段', () => {
  const p = JSON.parse(apns.payload({ id: 'i', title: 'T'.repeat(500), body: '长'.repeat(5000), url: '/#/t/1', tag: 't:1' }));
  assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 4096);
  assert.equal(p.aps.alert.title.length, 120);
  assert.equal(p.aps['thread-id'], 't:1');
  assert.equal(p.tag, 't:1');
  assert.equal(p.url, '/#/t/1');
  assert.equal(p.aps.sound, 'default');
});

test('发送：请求头、路径、JWT、负载都对；成功返回 ok', async () => {
  const srv = await fakeApns(() => ({ status: 200 }));
  writeConfig({}, { hosts: { production: srv.origin, sandbox: srv.origin } });
  const id = crypto.randomUUID();
  const r = await apns.send(TOKEN, 'production', { id, title: '帮「首页」做个决定', body: '可选：A / B', url: '/#/t/9', tag: 't:9' });
  assert.deepEqual(r, { ok: true, status: 200, reason: '', invalidToken: false });
  const s = srv.seen[0];
  assert.equal(s.headers[':method'], 'POST');
  assert.equal(s.headers[':path'], `/3/device/${TOKEN}`);
  assert.equal(s.headers['apns-topic'], 'app.errand.awen');
  assert.equal(s.headers['apns-push-type'], 'alert');
  assert.equal(s.headers['apns-priority'], '10');
  assert.equal(s.headers['apns-id'], id);
  assert.equal(s.headers['apns-collapse-id'], 't:9');
  assert.ok(verifyJwt(String(s.headers.authorization)).ok);
  assert.equal(s.body.aps.alert.title, '帮「首页」做个决定');
  assert.equal(s.body.url, '/#/t/9');
  srv.close();
  apns.closeAll();
});

test('发送：410 / BadDeviceToken 算令牌作废；ExpiredProviderToken 换 JWT 重试一次；500 不算作废', async () => {
  let n = 0;
  const auths: string[] = [];
  const srv = await fakeApns((s) => {
    const tok = String(s.headers[':path']).split('/').pop();
    auths.push(String(s.headers.authorization));
    if (tok === '01'.repeat(32)) return { status: 410, reason: 'Unregistered' };
    if (tok === '02'.repeat(32)) return { status: 400, reason: 'BadDeviceToken' };
    if (tok === '03'.repeat(32)) return n++ === 0 ? { status: 403, reason: 'ExpiredProviderToken' } : { status: 200 };
    return { status: 500, reason: 'InternalServerError' };
  });
  writeConfig({}, { hosts: { production: srv.origin, sandbox: srv.origin } });
  const m = { id: crypto.randomUUID(), title: 't', body: 'b', url: '' };
  assert.equal((await apns.send('01'.repeat(32), 'production', m)).invalidToken, true);
  assert.equal((await apns.send('02'.repeat(32), 'production', m)).invalidToken, true);
  const before = auths.length;
  const r3 = await apns.send('03'.repeat(32), 'production', m);
  assert.equal(r3.ok, true);
  assert.equal(auths.length - before, 2, '403 ExpiredProviderToken 后重试了一次');
  const r4 = await apns.send('04'.repeat(32), 'production', m);
  assert.deepEqual([r4.ok, r4.invalidToken, r4.reason], [false, false, 'InternalServerError']);
  assert.equal((await apns.send('xyz', 'production', m)).invalidToken, true, '格式不对的令牌直接算作废，不发');
  srv.close();
  apns.closeAll();
});

test('没配 APNs：send 不抛错，返回原因', async () => {
  fs.rmSync(process.env.IOS_CONFIG!, { force: true });
  const r = await apns.send(TOKEN, 'production', { id: 'x', title: 't', body: '', url: '' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /还没配/);
});

test('设备登记：iOS 必须带 apnsToken；推送经 APNs 发出、不进队列；设备列表标明走 APNs', async () => {
  const srv = await fakeApns(() => ({ status: 200 }));
  writeConfig({}, { hosts: { production: srv.origin, sandbox: srv.origin } });
  assert.throws(() => devicepush.registerDevice('acc1', { deviceId: 'ios-device-0001', platform: 'ios' }), /apnsToken/);
  const reg = devicepush.registerDevice('acc1', { deviceId: 'ios-device-0001', platform: 'ios', model: 'iPhone (iPhone17,1)', appVersion: '1.0', apnsToken: TOKEN.toUpperCase(), apnsEnv: 'sandbox' });
  assert.match(reg.token, /^ed_/);
  assert.equal(devicepush.sendToDevices('acc1', '标题', '正文', '/#/t/1', 't:1'), '1/1 台在线');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(srv.seen.length, 1);
  assert.equal(srv.seen[0].headers[':path'], `/3/device/${TOKEN}`, '令牌转成小写');
  const [d] = devicepush.listDevices('acc1');
  assert.equal(d.via, 'apns');
  assert.equal(d.apnsEnv, 'sandbox');
  assert.equal(d.queued, 0);
  assert.equal(d.online, true);
  assert.ok(d.lastSeenAt);
  srv.close();
  apns.closeAll();
});

test('APNs 说令牌作废（410）：设备移除；开发版令牌发到正式环境（BadDeviceToken）：换 sandbox 重发成功并记住', async () => {
  const prod = await fakeApns((s) => (String(s.headers[':path']).endsWith('cd'.repeat(32)) ? { status: 400, reason: 'BadDeviceToken' } : { status: 410, reason: 'Unregistered' }));
  const sandbox = await fakeApns(() => ({ status: 200 }));
  writeConfig({}, { hosts: { production: prod.origin, sandbox: sandbox.origin } });
  devicepush.registerDevice('acc2', { deviceId: 'ios-device-0002', platform: 'ios', apnsToken: 'ef'.repeat(32), apnsEnv: 'production' });
  devicepush.sendToDevices('acc2', 't', 'b', '');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(devicepush.listDevices('acc2').length, 0, '410 后设备被移除');

  devicepush.registerDevice('acc3', { deviceId: 'ios-device-0003', platform: 'ios', apnsToken: 'cd'.repeat(32), apnsEnv: 'production' });
  devicepush.sendToDevices('acc3', 't', 'b', '');
  await new Promise((r) => setTimeout(r, 300));
  const [d] = devicepush.listDevices('acc3');
  assert.equal(d.apnsEnv, 'sandbox');
  assert.equal(sandbox.seen.length, 1);
  prod.close();
  sandbox.close();
  apns.closeAll();
});

test('同一个 APNs 令牌换账号登记：旧账号的登记作废（旧账号的通知不再发到这台手机）', () => {
  const tok = '9a'.repeat(32);
  devicepush.registerDevice('accA', { deviceId: 'ios-device-a001', platform: 'ios', apnsToken: tok });
  devicepush.registerDevice('accB', { deviceId: 'ios-device-b001', platform: 'ios', apnsToken: tok });
  assert.equal(devicepush.listDevices('accA').length, 0);
  assert.equal(devicepush.listDevices('accB').length, 1);
});

test('topic 配错（DeviceTokenNotForTopic）：不删设备，设备列表写原因', async () => {
  const srv = await fakeApns(() => ({ status: 400, reason: 'DeviceTokenNotForTopic' }));
  writeConfig({}, { hosts: { production: srv.origin, sandbox: srv.origin } });
  devicepush.registerDevice('accT', { deviceId: 'ios-device-t001', platform: 'ios', apnsToken: '7b'.repeat(32) });
  devicepush.sendToDevices('accT', 't', 'b', '');
  await new Promise((r) => setTimeout(r, 300));
  const list = devicepush.listDevices('accT');
  assert.equal(list.length, 1);
  assert.equal(list[0].problem, 'DeviceTokenNotForTopic');
  srv.close();
  apns.closeAll();
});

test('collapse-id 按字节截到 64', () => {
  assert.equal(Buffer.byteLength(apns.clipBytes('事'.repeat(40), 64)), 63);
  assert.equal(apns.clipBytes('t:abc', 64), 't:abc');
});

test('服务器没配 APNs：iOS 设备显示原因，不算在线', () => {
  fs.rmSync(process.env.IOS_CONFIG!, { force: true });
  devicepush.registerDevice('acc4', { deviceId: 'ios-device-0004', platform: 'ios', apnsToken: TOKEN });
  assert.equal(devicepush.sendToDevices('acc4', 't', 'b', ''), '0/1 台在线');
  const [d] = devicepush.listDevices('acc4');
  assert.equal(d.online, false);
  assert.match(String(d.problem), /还没配/);
});

/** 假的 req / res，只够 iosapp 的路由用 */
function call(handler: (req: any, res: any, url: URL) => boolean, pathname: string, ua = '') {
  const out: { status?: number; headers?: Record<string, string>; body?: string } = {};
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status;
      out.headers = headers;
    },
    end(b?: string) {
      out.body = b;
    },
  };
  const handled = handler({ method: 'GET', headers: { 'user-agent': ua } }, res, new URL(pathname, 'https://x.test'));
  return { handled, ...out };
}

test('下载引导：/ios 配了 TestFlight 就跳过去，没配给说明页；iPhone 上点 /apk 跳 /ios，安卓不跳', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15) ErrandAndroid/1.0';
  fs.rmSync(process.env.IOS_CONFIG!, { force: true });
  const page = call(iosapp.handlePublic, '/ios', IPHONE);
  assert.equal(page.status, 200);
  assert.match(String(page.body), /添加到主屏幕/);
  assert.doesNotMatch(String(page.body), /TestFlight/, '没配 TestFlight 时不提 App 版');
  writeConfig({ testflightUrl: 'https://testflight.apple.com/join/AbCd1234' });
  const guide = call(iosapp.handlePublic, '/ios', IPHONE);
  assert.ok(guide.status === 200 && /添加到主屏幕/.test(String(guide.body)) && /TestFlight 里安装 App 版/.test(String(guide.body)), '配了 TestFlight：说明页照样是主屏幕网页版，另给 App 版入口');
  const go = call(iosapp.handlePublic, '/ios?app=1', IPHONE);
  assert.deepEqual([go.status, go.headers?.location], [302, 'https://testflight.apple.com/join/AbCd1234']);
  assert.equal(call(iosapp.handlePublic, '/apk', IPHONE).headers?.location, '/ios');
  assert.equal(call(iosapp.handlePublic, '/apk', ANDROID).handled, false);
  assert.equal(call(iosapp.handlePublic, '/other', IPHONE).handled, false);
  const api = call(iosapp.handleApi, '/api/app/ios');
  assert.deepEqual(JSON.parse(String(api.body)), { testflightUrl: 'https://testflight.apple.com/join/AbCd1234', apns: true, problem: '' });
});
