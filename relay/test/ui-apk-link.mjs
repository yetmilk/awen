// 安卓安装包下载按钮“点了真的会去下载”：手机尺寸 + 触摸模拟，用真实手指点（Input.dispatchTouchEvent，不调 .click()），
// 看浏览器有没有真的发出 /apk 请求（Network.requestWillBeSent）。
// 用法（在仓库根目录）：node relay/test/ui-apk-link.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
// 测：旧版 App（1.0，没有 installUpdate）的提示条“用浏览器下载”、设置页“用浏览器下载”；普通手机浏览器设置页“下载安卓安装包”；
//     按钮是真正的 <a href>（不靠脚本打开），点的位置上没有别的东西盖住；同时出“Awen 有更新”条时也点得到；
//     点了以后页面还在（没跳走、提示条还在），App 里点了没切走时提示“复制地址到浏览器打开”。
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
const apk = crypto.randomBytes(200_000);
fs.writeFileSync(path.join(rel, 'errand-android-2.apk'), apk);
fs.writeFileSync(path.join(rel, 'android.json'), JSON.stringify({ versionCode: 2, versionName: '1.1', file: 'errand-android-2.apk', size: apk.length, sha256: crypto.createHash('sha256').update(apk).digest('hex'), src: 'x', commit: 'c' }));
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
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
  const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  const reqs = [];
  let handOffApk = false;
  cdp.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Network.requestWillBeSent') reqs.push({ url: m.params.request.url, type: m.params.type });
    // 旧版 App 里 http:// 链接由 App（Capacitor）交给系统浏览器，WebView 自己不加载：这里模拟成请求发出后被拿走（页面留在原地）
    if (m.method === 'Fetch.requestPaused') {
      const handOff = handOffApk && /\/apk$/.test(m.params.request.url);
      cdp.send(JSON.stringify({ id: ++cid, method: handOff ? 'Fetch.failRequest' : 'Fetch.continueRequest', params: handOff ? { requestId: m.params.requestId, errorReason: 'Aborted' } : { requestId: m.params.requestId } }));
    }
  };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await cmd('Page.enable');
  await cmd('Network.enable');
  await cmd('Fetch.enable', { patterns: [{ urlPattern: '*/apk', resourceType: 'Document' }] });
  // 下载不落盘（只看请求有没有发出去）
  await cmd('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(1500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  let scriptId = null;
  const open = async (kind, hash) => {
    if (scriptId) await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
    // 旧版 App 1.0：UA 带 ErrandAndroid/，注入的 ErrandAndroid 没有 installUpdate / features
    const ua = kind === 'old' ? 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 ErrandAndroid/0.1' : 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36';
    await cmd('Emulation.setUserAgentOverride', { userAgent: ua });
    handOffApk = kind === 'old';
    const stubs = `registerPush:()=>Promise.resolve({}),setPushToken:()=>Promise.resolve(),clearPushToken:()=>Promise.resolve(),getPushStatus:()=>Promise.resolve({hasToken:true,connected:true,notificationsAllowed:true,batteryUnrestricted:true}),openPushGuide:()=>Promise.resolve()`;
    const src = kind === 'old' ? `window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.0',${stubs}});` : '';
    scriptId = src ? (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: src })).result.identifier : null;
    await ev(`localStorage.removeItem('rc_update_skip'); localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
    await cmd('Page.navigate', { url: `${base}/${hash}` });
    await sleep(300);
    await cmd('Page.reload', { ignoreCache: true }); // 只换 hash 不会重新加载：重新加载才用上新 UA、注入和登录
    await sleep(2500);
  };
  /** 找到按钮、滚到可见、看点的位置上是不是它自己，再用手指点一下，返回期间发出的 /apk 请求 */
  const tap = async (sel) => {
    const info = await ev(`(() => {
      const a = document.querySelector(${JSON.stringify(sel)});
      if (!a) return null;
      a.scrollIntoView({ block: 'center' });
      const r = a.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, tag: a.tagName, href: a.getAttribute('href'), target: a.getAttribute('target'), onclick: !!a.onclick, covered: !(hit === a || a.contains(hit)) ? (hit?.outerHTML || '').slice(0, 200) : '' };
    })()`);
    if (!info) return { info: null, apk: [] };
    await sleep(300);
    // 记下有没有脚本把这次点击的默认跳转拦掉（以前 native.js 的推送按钮处理对所有 data-native-action 都 preventDefault）
    await ev(`window.__prevented = null; document.addEventListener('click', (e) => { window.__prevented = e.defaultPrevented; }, { once: true }); 1`);
    reqs.length = 0;
    await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: info.x, y: info.y }] });
    await sleep(60);
    await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(1800);
    return { info, prevented: await ev('window.__prevented'), apk: reqs.filter((q) => /\/apk(\?|$)/.test(q.url)) };
  };

  // ---------- 旧版 App：提示条 ----------
  await open('old', '#/');
  let r = await tap('#app-update-bar a[data-apk-link="browser"]');
  check(r.info?.tag === 'A' && /^http:\/\/[^/]+\/apk$/.test(r.info.href) && !r.info.onclick, '旧版 App 提示条：“用浏览器下载”是真正的 <a href="http://…/apk">', JSON.stringify(r.info));
  check(r.info && !r.info.covered, '旧版 App 提示条：按钮上面没有别的东西盖住', r.info?.covered);
  check(r.prevented === false, '旧版 App 提示条：没有脚本拦掉链接的跳转（preventDefault）', r.prevented);
  check(r.apk.length > 0 && r.apk[0].type === 'Document', '旧版 App 提示条：手指点一下真的发出 /apk 页面请求', JSON.stringify(r.apk));
  check((await ev(`location.pathname`)) === '/', '点了以后 Awen 页面还在（下载不跳走）');
  const after = await ev(`document.getElementById('app-update-bar')?.textContent || ''`);
  check(after.includes('没打开浏览器') && after.includes('复制地址'), '点了没切到浏览器：提示条写“没打开浏览器？复制地址…”，有复制按钮', after);

  // 同时有“Awen 有更新”提示时也点得到
  await open('old', '#/');
  // 和 app.js 一样：#reload-bar 直接加在 body 上
  await ev(`(() => { if (!document.getElementById('reload-bar')) { const b = document.createElement('div'); b.id = 'reload-bar'; b.className = 'reload-bar'; b.innerHTML = '<span>Awen 有更新，刷新后才能用上新功能</span><button class="small-btn">刷新</button>'; document.body.appendChild(b); } })(); 1`);
  await sleep(300);
  r = await tap('#app-update-bar a[data-apk-link="browser"]');
  check(r.info && !r.info.covered && r.apk.length > 0, '同时出“Awen 有更新”条：“用浏览器下载”没被盖住，点了发出 /apk 请求', JSON.stringify(r.info?.covered || r.apk));

  // ---------- 旧版 App：设置页 ----------
  await open('old', '#/settings');
  r = await tap('#native-app-update a[data-apk-link="browser"]');
  check(await ev(`(() => { const a = document.querySelector('#native-app-update a[data-apk-link]'); const c = getComputedStyle(a).backgroundColor; return c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; })()`), '旧版 App 设置页：“用浏览器下载”有按钮底色，看得出是按钮');
  check(r.info?.tag === 'A' && /^http:\/\/[^/]+\/apk$/.test(r.info.href), '旧版 App 设置页：“用浏览器下载”是真正的 <a href="http://…/apk">', JSON.stringify(r.info));
  check(r.info && !r.info.covered, '旧版 App 设置页：按钮上面没有别的东西盖住', r.info?.covered);
  check(r.prevented === false && r.apk.length > 0 && r.apk[0].type === 'Document', '旧版 App 设置页：手指点一下真的发出 /apk 页面请求（没被脚本拦掉）', JSON.stringify(r.apk));

  // ---------- 普通手机浏览器：设置页 ----------
  await open('none', '#/settings/version'); // 浏览器里下载安卓安装包在 设置 → 版本
  r = await tap('#native-app-update a[data-apk-link="download"]');
  check(r.info?.tag === 'A' && r.info.href === '/apk' && !r.info.target, '手机浏览器设置页：“下载安卓安装包”是真正的 <a href="/apk">（同窗口，附件下载页面不跳走）', JSON.stringify(r.info));
  check(r.info && !r.info.covered, '手机浏览器设置页：按钮上面没有别的东西盖住', r.info?.covered);
  check(r.prevented === false && r.apk.length > 0 && r.apk[0].type === 'Document', '手机浏览器设置页：手指点一下真的发出 /apk 页面请求（没被脚本拦掉）', JSON.stringify(r.apk));
  check((await ev(`location.pathname + location.hash`)) === '/#/settings/version', '点了以后还在设置页（安装包是附件下载，页面不跳走）');
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(rel, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
