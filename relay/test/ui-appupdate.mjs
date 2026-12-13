// 安卓 App 内更新：接口 + 真浏览器（本机 Chrome，无头）。截图写到 out/update-*.png
// 用法（在仓库根目录）：node relay/test/ui-appupdate.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
// 测：没登录拿不到版本和下载凭证；凭证下载不用登录头、内容和 sha256 对得上；坏凭证 404；
//     新版 App（模拟 ErrandAndroid.features=['update']）有“有新版本 · 更新”条，点了把同源下载地址和校验值交给原生层；“稍后”后不再出；已是最新不出；
//     旧版 App（没有 installUpdate）出“1.0 → 新版本 · 用浏览器下载”条（http:// 链接，交给系统浏览器，Caddy 跳 https），设置页同样的链接 + 复制地址；
//     普通浏览器不出条、设置页能下载安装包（固定地址 /apk）；
//     /apk 不用登录直接下载最新安装包；App 的 WebView 里打开 /apk 给说明页（App 装不了自己）
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const rel = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-apk-'));
const apk = crypto.randomBytes(300_000);
const sha = crypto.createHash('sha256').update(apk).digest('hex');
fs.writeFileSync(path.join(rel, 'errand-android-2.apk'), apk);
fs.writeFileSync(path.join(rel, 'android.json'), JSON.stringify({ versionCode: 2, versionName: '1.1', file: 'errand-android-2.apk', size: apk.length, sha256: sha, src: 'x', commit: 'c' }));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, APP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
let chrome;
try {
  // ---------- 接口 ----------
  check((await fetch(`${base}/api/app/android`)).status === 401, '没登录拿不到版本信息');
  check((await fetch(`${base}/api/app/android/ticket`, { method: 'POST' })).status === 401, '没登录拿不到下载凭证');
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const H = { authorization: `Bearer ${login.token}`, 'content-type': 'application/json' };
  const info = await (await fetch(`${base}/api/app/android`, { headers: H })).json();
  check(info.available && info.versionCode === 2 && info.sha256 === sha && info.size === apk.length && !('file' in info), '登录后拿到版本、大小、校验值（不暴露文件路径）', JSON.stringify(info));
  const t = await (await fetch(`${base}/api/app/android/ticket`, { method: 'POST', headers: H, body: '{}' })).json();
  check(/^\/dl\/android\/[\w-]+\/Errand-1\.1\.apk$/.test(t.url), '下载凭证是同源相对地址', t.url);
  const dl = await fetch(base + t.url);
  const got = Buffer.from(await dl.arrayBuffer());
  check(dl.status === 200 && dl.headers.get('content-type') === 'application/vnd.android.package-archive', '凭证下载不用登录头，类型是安装包');
  check(crypto.createHash('sha256').update(got).digest('hex') === sha, '下载内容和 sha256 对得上');
  check((await fetch(`${base}${t.url}`, { method: 'HEAD' })).headers.get('content-length') === String(apk.length), 'HEAD 给出大小');
  check((await fetch(`${base}/dl/android/bogus/Errand.apk`)).status === 404, '坏凭证 404');
  const pub = await fetch(`${base}/apk`);
  const pubBody = Buffer.from(await pub.arrayBuffer());
  check(pub.status === 200 && pub.headers.get('content-type') === 'application/vnd.android.package-archive', '/apk 不用登录，类型是安装包', pub.status);
  check(pub.headers.get('content-disposition') === "attachment; filename=\"Awen-1.1.apk\"; filename*=UTF-8''%E9%98%BF%E7%A8%B3-1.1.apk", '/apk 下载文件名：Awen-1.1.apk（ASCII 兜底 Awen-1.1.apk）', pub.headers.get('content-disposition'));
  check(crypto.createHash('sha256').update(pubBody).digest('hex') === sha, '/apk 内容和 sha256 对得上');
  check((await fetch(`${base}/apk`, { method: 'HEAD' })).headers.get('content-length') === String(apk.length), '/apk HEAD 给出大小');
  check((await fetch(`${base}/apk`, { method: 'POST' })).status === 405, '/apk 只能 GET / HEAD');
  const inApp = await fetch(`${base}/apk`, { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile ErrandAndroid/0.1', 'sec-fetch-dest': 'document' } });
  const inAppHtml = await inApp.text();
  check(/text\/html/.test(inApp.headers.get('content-type')) && inAppHtml.includes('用浏览器下载') && inAppHtml.includes("'http://'+location.host+'/apk'"), 'App 的 WebView 里打开 /apk：说明页，按钮是交给系统浏览器的 http:// 链接', inApp.headers.get('content-type'));
  const inAppDl = await fetch(`${base}/apk`, { headers: { 'user-agent': 'okhttp/4.12.0' } });
  check(inAppDl.headers.get('content-type') === 'application/vnd.android.package-archive', '不是 WebView 页面请求（原生下载）照样给安装包');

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
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  // 模拟 App 注入的 window.ErrandAndroid（kind：new 新版 App，old 旧版 App，none 普通浏览器）
  let scriptId = null;
  const open = async (kind, versionCode = 1, hash = '#/') => {
    if (scriptId) await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
    const stubs = `registerPush:()=>Promise.resolve({}),setPushToken:()=>Promise.resolve(),clearPushToken:()=>Promise.resolve(),getPushStatus:()=>Promise.resolve({hasToken:true,connected:true,notificationsAllowed:true,batteryUnrestricted:true}),openPushGuide:()=>Promise.resolve()`;
    const src =
      kind === 'new'
        ? `window.__calls=[];window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.0',versionCode:${versionCode},features:['update'],${stubs},
            installUpdate:(o)=>{window.__calls.push(o);return new Promise(r=>setTimeout(()=>r({state:'need-permission'}),300))},
            getUpdateStatus:()=>Promise.resolve({state:'downloading',received:50,total:100})});`
        : kind === 'old'
          ? `window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.0',${stubs}});`
          : '';
    scriptId = src ? (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: src })).result.identifier : null;
    await ev(`location.hash = ${JSON.stringify(hash)}; location.reload(); 1`);
    await sleep(2200);
  };
  const bar = () => ev(`(() => { const b = document.getElementById('app-update-bar'); return b ? b.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
  const card = () => ev(`(() => { const b = document.getElementById('native-app-update'); return b ? { text: b.textContent.replace(/\\s+/g, ' ').trim(), btns: [...b.querySelectorAll('button, a[data-apk-link]')].map((x) => x.dataset.nativeAction || 'apk-' + x.dataset.apkLink), hrefs: [...b.querySelectorAll('a[data-apk-link]')].map((x) => x.getAttribute('href')) } : null; })()`);

  // 新版 App、有更新
  await ev(`localStorage.removeItem('rc_update_skip'); 1`);
  await open('new', 1);
  const b1 = await bar();
  check(b1?.includes('手机 App 要更新：1.0 → 1.1') && b1.includes('更新'), '新版 App：有“手机 App 要更新：1.0 → 1.1 · 更新”提示条', b1);
  await shot('out/update-bar.png');
  await ev(`document.querySelector('#app-update-bar [data-native-action="app-update"]').click(); 1`);
  await sleep(150);
  const during = await bar();
  check(/下载中 50%|准备下载/.test(during ?? ''), '点了更新：显示下载进度', during);
  await sleep(900);
  const calls = await ev(`JSON.stringify(window.__calls)`);
  const c0 = JSON.parse(calls || '[]')[0] ?? {};
  check(/^\/dl\/android\//.test(c0.url) && c0.sha256 === sha && c0.size === apk.length && c0.versionCode === 2, '把同源下载地址、sha256、大小、版本号交给原生层', calls);
  const b2 = await bar();
  check(b2?.includes('安装未知应用') && b2.includes('继续安装'), '要先允许安装：说明去设置里允许，按钮变“继续安装”', b2);
  await shot('out/update-permission.png');
  await ev(`location.hash = '#/settings'; 1`);
  await sleep(1200);
  const s1 = await card();
  check(s1?.text.includes('手机 App 要更新：1.0 → 1.1') && s1.text.includes('和“网页刷新”不是一回事') && s1.btns.includes('app-update'), '新版 App：设置首页最上面“手机 App 要更新：1.0 → 1.1”，有更新按钮', JSON.stringify(s1));
  await ev(`location.hash = '#/settings/version'; 1`);
  await sleep(1000);
  const vl = await ev(`document.getElementById('app-ver-line')?.textContent ?? ''`);
  check(vl.includes('这台手机上是 1.0') && vl.includes('可更新到 1.1'), '新版 App：版本页“手机 App”一行写着落后', vl);
  check((await ev(`document.querySelector('#view').innerText`)).includes('网页（刷新就会变，App 不变）'), '新版 App：版本页手机 App 和网页分开说');
  await shot('out/update-settings.png');
  await ev(`location.hash = '#/'; 1`);
  await sleep(800);
  await ev(`document.querySelector('#app-update-bar [data-native-action="app-update-later"]').click(); 1`);
  await sleep(200);
  check((await bar()) === null, '点“稍后”提示条消失');
  await open('new', 1);
  check((await bar()) === null, '“稍后”过的版本重新打开也不再出条');

  // 新版 App、已是最新
  await ev(`localStorage.removeItem('rc_update_skip'); 1`);
  await open('new', 2, '#/settings');
  check((await bar()) === null, '已是最新：不出提示条');
  const s2 = await card();
  check(!s2, '已是最新：设置首页不出“手机 App 要更新”', JSON.stringify(s2));
  await ev(`location.hash = '#/settings/version'; 1`);
  await sleep(1000);
  const vl2 = await ev(`document.getElementById('app-ver-line')?.textContent ?? ''`);
  check(vl2.includes('这台手机上是 1.0') && vl2.includes('最新') && !(await card()), '已是最新：版本页 App 一行写“最新”、没有更新按钮', vl2);

  // 旧版 App
  await ev(`localStorage.removeItem('rc_update_skip'); 1`);
  await open('old', 0, '#/');
  const b3 = await bar();
  check(b3?.includes('手机 App 要更新：1.0 → 1.1') && b3.includes('下载更新'), '旧版 App：出“手机 App 要更新：1.0 → 1.1 · 下载更新”提示条', b3);
  const b3href = await ev(`document.querySelector('#app-update-bar a')?.getAttribute('href')`);
  check(b3href === `http://127.0.0.1:${port}/apk`, '旧版 App：提示条的链接是 http:// 固定地址（交给系统浏览器）', b3href);
  await shot('out/update-old-app-bar.png');
  await ev(`location.hash = '#/settings'; 1`);
  await sleep(1200);
  const s3 = await card();
  check(s3 && !s3.btns.includes('app-update') && s3.btns.includes('apk-browser') && s3.btns.includes('app-copy-link') && s3.text.includes(`https://127.0.0.1:${port}/apk`), '旧版 App：设置页有“用浏览器下载”和“复制下载地址”，写了 https 地址', JSON.stringify(s3));
  await ev(`document.getElementById('native-app-update').scrollIntoView({ block: 'center' }); 1`);
  await sleep(300);
  await shot('out/update-old-app.png');

  // 普通浏览器
  await open('none', 0, '#/settings/version'); // 浏览器里下载安卓安装包在 设置 → 版本
  check((await bar()) === null, '普通浏览器：不出提示条');
  const s4 = await card();
  check(s4?.btns.includes('apk-download') && !s4.btns.includes('app-update') && s4.hrefs.includes('/apk'), '普通浏览器：设置页能下载安卓安装包（固定地址 /apk）', JSON.stringify(s4));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(rel, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
