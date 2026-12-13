// 真浏览器检查（本机 Chrome，无头）：注册方式 A（申请使用）和“添加电脑”页的分步图解。手机（390 宽）、电脑（1280 宽）各走一遍。
// - 登录页有“没有账号？申请使用”→ 申请页填称呼、联系方式、用途 → 提交成功页
// - 管理员：设置 → 成员 里看到待处理的申请；同意并生成注册链接（链接能打开注册页）、直接开通（给初始密码）、拒绝；关掉开关后登录页不再显示“申请使用”
// - 设置 → 添加电脑：点下载前就能看到 Mac / Windows 的分步图解，能切换；Mac 有“已损坏”的处理
// 截图 out/apply-*.png、out/installhelp-*.png。用法（在仓库根目录）：node relay/test/ui-apply.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-apply-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;
// 每轮用不同的来源 IP（服务器只信本机反代的 X-Forwarded-For），免得撞上同一 IP 每小时 3 条的限频
let fakeIp = '10.0.0.1';
const post = async (p, body, token) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': fakeIp, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();

const C = process.env.CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const pageErrors = [];
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file, full = false) => {
  let clip;
  if (full) {
    // 整页：把滚动区域的内容高度量出来，临时撑高视口
    const h = await ev(`Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll('.page, main, .login')].map((e) => e.scrollHeight + e.getBoundingClientRect().top))`);
    clip = h;
  }
  const r = await cmd('Page.captureScreenshot', { format: 'png', ...(clip ? { captureBeyondViewport: true } : {}) });
  fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
};
fs.mkdirSync('out', { recursive: true });
const click = (sel, text) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length && (${text ? `x.innerText.includes(${JSON.stringify(text)})` : 'true'})); if (!e) return false; e.scrollIntoView({ block: 'center' }); e.click(); return true; })()`);
const setVal = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const text = () => ev('document.body.innerText');
const noToast = () => ev(`document.querySelectorAll('.toast').forEach((e) => e.remove()); 1`);
/** 添加电脑页的截图：从第 1 步（下载按钮）开始；手机上临时把视口撑高，一张图拍到整个第 1 步 */
async function shotAdd(file, metrics) {
  await noToast();
  await ev(`document.querySelector('.pair-step').scrollIntoView({ block: 'start' }); 1`);
  if (metrics.mobile) {
    const h = await ev(`Math.ceil(document.querySelector('.pair-step').getBoundingClientRect().bottom + 20)`);
    await cmd('Emulation.setDeviceMetricsOverride', { ...metrics, height: Math.max(metrics.height, h) });
    await sleep(400);
    await ev(`document.querySelector('.pair-step').scrollIntoView({ block: 'start' }); 1`);
  }
  await sleep(300);
  await shot(file);
  await cmd('Emulation.setDeviceMetricsOverride', metrics);
}

const admin = await post('/api/login', { username: 'admin', password: 'pw123456' });

async function run(tag, metrics) {
  await cmd('Emulation.setDeviceMetricsOverride', metrics);
  fakeIp = tag === 'm' ? '10.0.0.1' : '10.0.0.2';
  await cmd('Network.enable');
  await cmd('Network.setExtraHTTPHeaders', { headers: { 'x-forwarded-for': fakeIp } });
  // ---------- 访客 ----------
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(600);
  await ev(`localStorage.clear(); location.hash = '#/'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#login-form')`), `[${tag}] 登录页`);
  check(await until(`!!document.querySelector('#apply-entry a[href="#/apply"]')`), `[${tag}] 登录页有“申请使用”`);
  await shot(`out/apply-${tag}-login.png`);
  await click('#apply-entry a');
  check(await until(`!!document.querySelector('#apply-form')`), `[${tag}] 进入申请页`);
  await click('#apply-form button[type=submit]');
  check(await until(`/请填写怎么称呼你/.test(document.querySelector('#apply-err').textContent)`), `[${tag}] 空着提交有提示`);
  await setVal('#ap-name', tag === 'm' ? '小周' : 'Lisa');
  await setVal('#ap-contact', tag === 'm' ? '微信 zhou_dev' : 'lisa@example.com');
  await setVal('#ap-purpose', tag === 'm' ? '想让它帮我改公司官网和写周报脚本' : '');
  await setVal('#apply-err', '');
  await ev(`document.querySelector('#apply-err').textContent = ''`);
  await shot(`out/apply-${tag}-form.png`);
  await click('#apply-form button[type=submit]');
  check(await until(`/申请已提交/.test(document.body.innerText)`), `[${tag}] 提交成功页`, await ev(`document.querySelector('#apply-err')?.textContent`));
  await shot(`out/apply-${tag}-sent.png`);
  // 再交一条，给“直接开通 / 拒绝”用
  const extra = await post('/api/apply', { name: `测试${tag}`, contact: `t-${tag}@x.com`, purpose: '' });
  check(extra.ok, `[${tag}] 接口再交一条`);

  // ---------- 管理员 ----------
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(admin.token)}); location.hash = '#/settings/members'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('#apply-admin .apply-req').length === 2`), `[${tag}] 成员页列出 2 条待处理的申请`, await ev(`document.querySelector('#apply-admin')?.innerText`));
  check(await ev(`/微信 zhou_dev|lisa@example.com/.test(document.querySelector('#apply-admin').innerText)`), `[${tag}] 能看到联系方式`);
  check(await ev(`!!document.querySelector('[data-action="invite"]')`), `[${tag}] 原来的“邀请成员”按钮还在`);
  await noToast();
  await shot(`out/apply-${tag}-admin.png`);
  await click('[data-apply-act="link"]');
  check(await until(`/已同意/.test(document.querySelector('.apply-ok')?.innerText ?? '')`), `[${tag}] 同意后显示注册链接`);
  const url = await ev(`document.querySelector('.apply-ok pre.cfg').textContent`);
  check(/#\/invite\//.test(url ?? ''), `[${tag}] 是原来的邀请链接`, url);
  await noToast();
  await shot(`out/apply-${tag}-approved.png`);
  // 直接开通
  await click('[data-apply-act="direct"]');
  check(await until(`!!document.querySelector('#apply-uname')`), `[${tag}] 直接开通：填用户名`);
  await setVal('#apply-uname', `user${tag}`);
  await noToast();
  await shot(`out/apply-${tag}-direct.png`);
  await ev(`document.querySelector('[data-apply-form="direct"]').requestSubmit(); 1`);
  check(await until(`/已为.*开通账号/.test(document.querySelector('.apply-ok')?.innerText ?? '')`), `[${tag}] 开通后显示用户名和初始密码`);
  const pw = await ev(`(/初始密码：(\\S+)/.exec(document.querySelector('.apply-ok pre.cfg').textContent) ?? [])[1]`);
  const li = await post('/api/login', { username: `user${tag}`, password: pw ?? '' });
  check(!!li.token, `[${tag}] 初始密码能登录`);
  check(await until(`document.querySelectorAll('#apply-admin .apply-req').length === 0 && /现在没有待处理的申请/.test(document.querySelector('#apply-admin').innerText)`), `[${tag}] 处理完没有待处理的了`);
  check(await until(`[...document.querySelectorAll('.sg-list .sg-title')].some((e) => e.textContent.includes('user${tag}'))`), `[${tag}] 成员列表里多了开通的账号`);
  // 拒绝
  check((await post('/api/apply', { name: `拒绝${tag}`, contact: `r-${tag}@x.com` })).ok, `[${tag}] 再交一条给拒绝用`);
  await ev(`window.dispatchEvent(new Event('errand-settings')); 1`);
  check(await until(`document.querySelectorAll('#apply-admin .apply-req').length === 1`), `[${tag}] 新申请出现`);
  await click('[data-apply-act="reject"]');
  check(await until(`!!document.querySelector('.sheet .sheet-item.danger')`), `[${tag}] 拒绝前先确认`);
  await sleep(500); // 菜单弹出 400ms 内的点击不算（app.js 的 sheet）
  await click('.sheet .sheet-item.danger');
  check(await until(`document.querySelectorAll('#apply-admin .apply-req').length === 0`), `[${tag}] 拒绝后不在待处理里`);

  // ---------- 添加电脑：分步图解 ----------
  await ev(`location.hash = '#/settings/add'; 1`);
  check(await until(`!!document.querySelector('#pair-box .ih')`), `[${tag}] 添加电脑页有分步图解`);
  check(await ev(`(() => { const ih = document.querySelector('.ih'); const dl = document.querySelector('.pair-dl'); return ih.getClientRects().length > 0 && !ih.closest('details') && !!dl; })()`), `[${tag}] 图解直接摊开（下载前就能看到）`);
  await click('[data-ih-os="mac"]');
  check(await ev(`(() => { const p = document.querySelector('[data-ih-pane="mac"]'); return !p.hidden && /仍要打开/.test(p.innerText) && /已损坏/.test(p.innerText) && document.querySelector('[data-ih-pane="win"]').hidden; })()`), `[${tag}] Mac：仍要打开、已损坏`);
  await ev(`document.querySelector('.ih-damaged').open = true; 1`);
  await shotAdd(`out/installhelp-${tag}-mac.png`, metrics);
  await click('[data-ih-os="win"]');
  check(await ev(`(() => { const p = document.querySelector('[data-ih-pane="win"]'); return !p.hidden && /更多信息/.test(p.innerText) && /仍要运行/.test(p.innerText) && document.querySelector('[data-ih-pane="mac"]').hidden; })()`), `[${tag}] Windows：SmartScreen 更多信息 → 仍要运行`);
  await shotAdd(`out/installhelp-${tag}-win.png`, metrics);

  // ---------- 关掉申请：登录页不再显示 ----------
  await post('/api/admin/applications/settings', { open: false }, admin.token);
  await ev(`localStorage.clear(); location.hash = '#/'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#login-form')`), `[${tag}] 回到登录页`);
  await sleep(600);
  check(!(await ev(`!!document.querySelector('#apply-entry a')`)), `[${tag}] 关掉后登录页不显示“申请使用”`);
  await post('/api/admin/applications/settings', { open: true }, admin.token);
}

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await run('m', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await run('d', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  check(pageErrors.length === 0, '页面没有脚本错误', pageErrors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
