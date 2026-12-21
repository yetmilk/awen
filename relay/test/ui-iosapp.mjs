// iPhone App（ios-app）：接口 + 真浏览器（本机 Chrome，无头，模拟 App 注入的 window.ErrandIOS）+ 本地假 APNs。截图写到 out/ios-*.png
// 用法（在仓库根目录）：node relay/test/ui-iosapp.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
// 测：/ios 配了 TestFlight 就跳过去；iPhone 上点 /apk 跳 /ios；/api/app/ios 要登录；
//     App 里“设置 → 通知 → App 推送”打开：把苹果推送令牌登记到 relay，设备列表写“经苹果推送”；“发一条试试”经 APNs 发出（假 APNs 收到，令牌、topic、JWT 对）；
//     版本页写“这台 iPhone 上是 …，在 TestFlight 里更新”，不出安卓安装包；iPhone 的 Safari 里版本页给 TestFlight 地址、不给安卓安装包；
//     分享（errand-share，files 带 ios: true）：原生按块读文件，加到新会话的附件里，文字进输入框，读完调 finishShare
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http2 from 'node:http2';

const RELAY = process.argv[2];
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const iosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ios-'));

// 假 APNs（明文 HTTP/2）
const seen = [];
const apnsSrv = http2.createServer();
apnsSrv.on('stream', (stream, headers) => {
  const chunks = [];
  stream.on('data', (c) => chunks.push(c));
  stream.on('end', () => {
    seen.push({ headers, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') });
    stream.respond({ ':status': 200 });
    stream.end();
  });
});
await new Promise((r) => apnsSrv.listen(0, '127.0.0.1', r));
const apnsOrigin = `http://127.0.0.1:${apnsSrv.address().port}`;
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const TF = 'https://testflight.apple.com/join/AwenTest1';
fs.writeFileSync(
  path.join(iosDir, 'ios.json'),
  JSON.stringify({
    apns: { keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'app.errand.awen', key: privateKey.export({ type: 'pkcs8', format: 'pem' }), hosts: { production: apnsOrigin, sandbox: apnsOrigin } },
    testflightUrl: TF,
  }),
);
const APNS_TOKEN = crypto.randomBytes(32).toString('hex');

const env = { ...process.env, PORT: String(port), DATA_DIR: data, IOS_CONFIG: path.join(iosDir, 'ios.json'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
let chrome;
try {
  // ---------- 接口 ----------
  const ios = await fetch(`${base}/ios`, { redirect: 'manual' });
  const iosHtml = await ios.text();
  check(ios.status === 200 && iosHtml.includes('添加到主屏幕') && iosHtml.includes('打开通知') && iosHtml.includes('TestFlight'), '/ios 不用登录：主屏幕网页版安装说明（配了 TestFlight 另给入口）', ios.status);
  const iosApp = await fetch(`${base}/ios?app=1`, { redirect: 'manual' });
  check(iosApp.status === 302 && iosApp.headers.get('location') === TF, '/ios?app=1 跳 TestFlight', iosApp.status);
  const apkOnIphone = await fetch(`${base}/apk`, { redirect: 'manual', headers: { 'user-agent': IPHONE_UA } });
  check(apkOnIphone.status === 302 && apkOnIphone.headers.get('location') === '/ios', 'iPhone 上点 /apk：跳到 /ios（安卓安装包在 iPhone 上没用）', apkOnIphone.status);
  check((await fetch(`${base}/api/app/ios`)).status === 401, '没登录拿不到 /api/app/ios');
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const H = { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' };
  const info = await (await fetch(`${base}/api/app/ios`, { headers: H })).json();
  check(info.testflightUrl === TF && info.apns === true && !('key' in info), '/api/app/ios：TestFlight 链接、APNs 已配（不暴露密钥）', JSON.stringify(info));
  const noTok = await fetch(`${base}/api/push/devices`, { method: 'POST', headers: H, body: JSON.stringify({ deviceId: 'ios-dev-nope-1', platform: 'ios' }) });
  check(noTok.status === 400, 'iOS 设备不带苹果推送令牌：登记失败（400）', noTok.status);

  // ---------- 浏览器 ----------
  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  const text = () => ev(`document.querySelector('#view').innerText`);
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setUserAgentOverride', { userAgent: `${IPHONE_UA} ErrandIOS/0.1` });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  // 模拟 App 注入的 window.ErrandIOS（和 ios-app AwenViewController.shimSource 的方法一样）；分享的文件内容放在 __shareBytes 里，按块读
  const shareBytes = crypto.randomBytes(5 * 1024 * 1024 + 123); // 大于一块（2MB），测分块拼接
  const shareB64 = shareBytes.toString('base64');
  const stub = `
    window.__calls = [];
    window.__shareB64 = ${JSON.stringify(shareB64)};
    let registered = false;
    window.ErrandIOS = Object.freeze({
      isApp: true, platform: 'ios', version: '1.0', versionCode: 7,
      features: ['notifications', 'saveFile', 'share', 'haptic', 'appState', 'apns'],
      registerPush: () => (window.__calls.push(['registerPush']), Promise.resolve({ deviceId: 'ios-test-device-1', platform: 'ios', brand: 'Apple', model: 'iPhone (iPhone17,1)', appVersion: '1.0', notificationsAllowed: true, apnsToken: ${JSON.stringify(APNS_TOKEN)}, apnsEnv: 'sandbox' })),
      setPushToken: (t) => (window.__calls.push(['setPushToken', t]), registered = true, Promise.resolve()),
      clearPushToken: () => (window.__calls.push(['clearPushToken']), registered = false, Promise.resolve()),
      getPushStatus: () => Promise.resolve({ notificationsAllowed: true, batteryUnrestricted: true, serviceRunning: true, connected: registered, hasToken: registered, authFailed: false }),
      openPushGuide: () => Promise.resolve(),
      getNotificationTags: () => Promise.resolve({ tags: [] }),
      cancelNotifications: () => Promise.resolve({ removed: 0 }),
      saveFile: (o) => (window.__calls.push(['saveFile', o]), Promise.resolve({ name: o.name, mime: 'image/png', folder: '相册' })),
      haptic: () => Promise.resolve(),
      readShareFile: (o) => {
        window.__calls.push(['readShareFile', o.offset, o.length]);
        const bin = atob(window.__shareB64);
        const part = bin.slice(o.offset, o.offset + o.length);
        return Promise.resolve({ data: btoa(part), size: bin.length, eof: o.offset + part.length >= bin.length });
      },
      finishShare: (id) => (window.__calls.push(['finishShare', id]), Promise.resolve()),
    });`;
  const scriptId = (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub })).result.identifier;
  await ev(`location.hash = '#/settings/notify'; location.reload(); 1`);
  await sleep(2500);

  // 通知页：App 推送
  check(await ev(`!!document.querySelector('[data-native-switch="app-push"]')`) && !(await text()).includes('ntfy'), 'iPhone App 里通知页：有“App 推送”开关，没有 ntfy / 网页推送');
  await ev(`document.querySelector('[data-native-switch="app-push"]').click(); 1`);
  await sleep(1500);
  const calls = JSON.parse(await ev(`JSON.stringify(window.__calls)`));
  check(calls.some((c) => c[0] === 'registerPush') && calls.some((c) => c[0] === 'setPushToken' && /^ed_/.test(c[1])), '打开 App 推送：调原生 registerPush，再把 relay 发的令牌交给 setPushToken', JSON.stringify(calls));
  const devs = (await (await fetch(`${base}/api/push/devices`, { headers: H })).json()).devices;
  check(devs.length === 1 && devs[0].platform === 'ios' && devs[0].via === 'apns' && devs[0].apnsEnv === 'sandbox', 'relay 登记了这台 iPhone：走 APNs、sandbox 环境', JSON.stringify(devs));
  const t1 = await text();
  check(t1.includes('经苹果推送') && t1.includes('Apple iPhone (iPhone17,1)') && !t1.includes('省电'), '设备列表写“经苹果推送”，没有安卓的省电建议', t1.slice(0, 600));
  await shot('out/ios-push-settings.png');
  await ev(`document.querySelector('[data-action="test-push"]').click(); 1`);
  for (let i = 0; i < 20 && !seen.length; i++) await sleep(200);
  const s0 = seen[0];
  check(s0?.headers[':path'] === `/3/device/${APNS_TOKEN}` && s0.headers['apns-topic'] === 'app.errand.awen' && s0.headers['apns-push-type'] === 'alert', '“发一条试试”：经 APNs 发到这台 iPhone 的令牌', JSON.stringify(s0?.headers ?? {}));
  if (s0) {
    const [h, c, sig] = String(s0.headers.authorization).replace(/^bearer /, '').split('.');
    check(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'APNs 请求带的 JWT 用 .p8 密钥签名，公钥验得过');
    check(typeof s0.body?.aps?.alert?.title === 'string' && s0.body.aps.alert.title.length > 0, '推送负载有标题', JSON.stringify(s0.body));
  }

  // 版本页
  await ev(`location.hash = '#/settings/version'; 1`);
  await sleep(1500);
  const v1 = await text();
  check(v1.includes('这台 iPhone 上是 1.0（7）') && v1.includes('TestFlight') && !v1.includes('下载安卓安装包'), 'App 里版本页：写 iPhone App 版本、在 TestFlight 里更新，不出安卓安装包', v1.slice(0, 500));
  await shot('out/ios-version.png');

  // 分享：新会话页里收到图片 + 文字
  await ev(`location.hash = '#/'; 1`);
  await sleep(800);
  // 测试环境没有项目，真加附件会提示“请先选择项目”：这里接住交给输入框的文件，核对名字、大小、类型（附件上传流程和安卓分享是同一套）
  await ev(`(() => { const E = window.Awen; const orig = E.attachFilesToComposer; E.attachFilesToComposer = (files) => { window.__att = files.map((f) => [f.name, f.size, f.type]); return true; }; return typeof orig; })()`);
  await ev(`(() => { const d = { id: 'share-1', text: '看看这个 https://example.com', subject: '', files: [{ name: 'clip.mp4', mime: 'video/mp4', size: ${shareBytes.length}, index: 0, ios: true }, { name: 'a.pdf', mime: 'application/pdf', size: 10, index: 1, ios: true }] };
    window.__errandShare = d; window.dispatchEvent(new CustomEvent('errand-share', { detail: d })); return 1; })()`);
  await sleep(2500);
  const calls2 = JSON.parse(await ev(`JSON.stringify(window.__calls)`));
  const reads = calls2.filter((c) => c[0] === 'readShareFile');
  check(reads.length === 3 && reads[0][1] === 0 && reads[1][1] === 2 * 1024 * 1024, '分享的视频按 2MB 一块读了 3 次（5MB 多）', JSON.stringify(reads));
  check(calls2.some((c) => c[0] === 'finishShare' && c[1] === 'share-1'), '读完调 finishShare 删掉共享目录里的副本');
  const composer = await ev(`(document.querySelector('#msg') ?? document.querySelector('#new-text'))?.value ?? ''`);
  check(composer.includes('看看这个 https://example.com'), '分享的文字进了输入框', composer);
  const att = JSON.parse((await ev(`JSON.stringify(window.__att ?? null)`)) || 'null');
  check(JSON.stringify(att) === JSON.stringify([['clip.mp4', shareBytes.length, 'video/mp4']]), '分享的视频拼成完整文件交给输入框当附件（PDF 跳过）', JSON.stringify(att));
  await shot('out/ios-share.png');

  // iPhone 的 Safari（没有 ErrandIOS）：版本页给 TestFlight 地址，不给安卓安装包
  await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
  await cmd('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA });
  await ev(`location.hash = '#/settings/version'; location.reload(); 1`);
  await sleep(2500);
  const v3 = await text();
  const card = await ev(`(() => { const c = document.getElementById('ios-app-card'); return c ? { text: c.innerText, href: c.querySelector('a')?.getAttribute('href') } : null; })()`);
  check(card?.href === '/ios' && card.text.includes('添加到主屏幕') && !v3.includes('下载安卓安装包'), 'iPhone 的 Safari：版本页给安装说明 /ios（添加到主屏幕），不给安卓安装包', JSON.stringify(card));
  // 通知页：Safari 标签页里引导先添加到主屏幕；从主屏幕打开（standalone）才有“打开通知”
  await ev(`location.hash = '#/settings/notify'; 1`);
  await sleep(1500);
  const n1 = await ev(`(() => ({ guide: !!document.getElementById('iphone-push-guide'), btn: !!document.querySelector('[data-action="enable-push"]'), t: document.querySelector('#view').innerText }))()`);
  check(n1.guide && !n1.btn && n1.t.includes('添加到主屏幕'), 'iPhone Safari 通知页：先引导添加到主屏幕，不给收不到的推送按钮', JSON.stringify(n1).slice(0, 300));
  await shot('out/ios-safari-notify.png');
  const sid = (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true });` })).result.identifier;
  await ev(`location.reload(); 1`);
  await sleep(2500);
  const n2 = await ev(`(() => ({ box: !!document.getElementById('iphone-push'), btn: document.querySelector('[data-action="enable-push"]')?.textContent }))()`);
  check(n2.box && n2.btn === '打开通知', '从主屏幕打开（standalone）：通知页有“打开通知”', JSON.stringify(n2));
  await shot('out/ios-home-notify.png');
  await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: sid });
  await shot('out/ios-safari-version.png');
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay.kill(); apnsSrv.close();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(iosDir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
