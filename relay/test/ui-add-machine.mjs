// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件真点）：设置 → 电脑 → 添加电脑（装桌面 App + 配对）。
// - 下载按钮指向 /download/mac|win，点了有提示；“第一次打开被拦”说明能展开
// - 电脑出码（假电脑调 /api/pair/start）→ 手机输入 6 位码 → 点“下一步”发出 /api/pair/info、显示电脑信息
//   → 改名 → 点“确认添加”发出 /api/pair/confirm → 电脑取到令牌
// - 扫二维码打开 /#pair=<码>：自动跳到添加电脑、自动查出电脑
// - “不是我的电脑”：电脑拿到被拒绝
// - 一行命令：点“生成安装命令”发出 /api/pair/invite、显示两条命令，点“复制”有反馈
// - 高级（手动令牌）收起，展开后还能用
// 用法（在仓库根目录）：node relay/test/ui-add-machine.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-add-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, DESKTOP_RELEASE_DIR: path.join(data, 'desktop'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }
const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const login = await post('/api/login', { username: 'admin', password: 'pw123456' });

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) events.push(m); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name) => { const h = await ev('Math.max(document.querySelector(".page")?.scrollHeight||0, innerHeight)'); const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 390, height: h, scale: 1 }, captureBeyondViewport: true }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', `out/${name}.png`); };
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
async function tapXY(x, y) {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(700);
}
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await tapXY(r.x, r.y);
  return r;
}
async function type(sel, value) {
  await tap(sel);
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`);
  await cmd('Input.insertText', { text: value });
  await sleep(200);
}
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };
const mark = () => events.length;
const req = (from, re, method) => events.slice(from).some((e) => e.method === 'Network.requestWillBeSent' && re.test(e.params.request.url) && (!method || e.params.request.method === method));
const toastText = () => ev(`[...document.querySelectorAll('.toast, #toast, [class*="toast"]')].map(e => e.innerText).join(' ')`);
const boxText = () => ev(`document.querySelector('#pair-box')?.innerText ?? ''`);
const waitFor = async (expr, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(200); } return false; };

try {
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `${base}/#/settings/add` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2500);
  check(await waitFor(`!!document.querySelector('#pair-box .pair-step')`), '添加电脑页出现三步（下载 / 配对码 / 一行命令）');
  check(await ev(`document.querySelector('[href="/download/mac"]') && document.querySelector('[href="/download/win"]') ? 1 : 0`), '有 Mac / Windows 下载按钮');
  check(await ev(`[...document.querySelectorAll('.pair-dl a')].every(a => parseFloat(getComputedStyle(a).borderTopLeftRadius) >= 12 && getComputedStyle(a).textDecorationLine === 'none') ? 1 : 0`), '下载按钮是圆角、无下划线（和其它按钮一致）');
  check(await ev(`!document.querySelector('.pair-legacy').open`), '手动令牌（老方式）默认收起');
  await shot('ui-add-machine-1');

  // 下载按钮：真点，有提示（不真的下载：拦掉导航）
  await ev(`document.querySelectorAll('[data-pair-act="dl"]').forEach(a => a.addEventListener('click', e => e.preventDefault())); 1`);
  await tap('[data-pair-act="dl"]', 'Windows');
  check(/开始下载 Windows/.test(await toastText()), '点下载 Windows 版：有提示', await toastText());
  // 被系统拦时的分步图解（installhelp.js）：下载前就摊开，Mac / Windows 能切换
  check(await ev(`(() => { const ih = document.querySelector('#pair-box .ih'); return !!ih && ih.getClientRects().length > 0; })()`), '“第一次打开会被系统拦一下”的图解直接摊开');
  await tap('[data-ih-os="win"]');
  check(await ev(`!document.querySelector('[data-ih-pane="win"]').hidden && document.querySelector('[data-ih-pane="mac"]').hidden`), '图解能切到 Windows');

  // 电脑出码 → 手机输码 → 下一步
  const st = await post('/api/pair/start', { hostname: 'Office-PC', machineName: 'Office-PC', os: 'Windows 11' });
  let m = mark();
  await type('#pair-code', st.code);
  await tap('.pair-codeform button[type=submit]');
  check(req(m, /\/api\/pair\/info\?code=\d{6}/), '点“下一步”：发出查电脑请求');
  check(await waitFor(`/Office-PC/.test(document.querySelector('#pair-box').innerText)`), '显示电脑名和系统', await boxText());
  await type('#pair-name', '公司台式机');
  m = mark();
  await tap('[data-pair-act="confirm"]');
  check(req(m, /\/api\/pair\/confirm/, 'POST'), '点“确认添加”：发出确认请求');
  const got = await post('/api/pair/poll', { secret: st.secret });
  check(got.status === 'approved' && got.machineName === '公司台式机' && got.agentToken?.startsWith('et_'), '电脑取到专属令牌，名字是手机上改的', JSON.stringify({ s: got.status, n: got.machineName }));
  check(/已添加「公司台式机」/.test(await toastText()), '确认后有提示', await toastText());
  check(await ev(`!!document.querySelector('#pair-code')`), '确认后回到输码状态');

  // 错码
  await type('#pair-code', '000000');
  await tap('.pair-codeform button[type=submit]');
  check(await waitFor(`/配对码不对或已过期/.test(document.querySelector('#pair-box').innerText)`), '错码：显示原因');

  // 扫二维码：打开 /#pair=<码>
  const st2 = await post('/api/pair/start', { hostname: 'MacBook-Air', os: 'macOS 15' });
  await cmd('Page.navigate', { url: `${base}/#pair=${st2.code}` }); await sleep(2800);
  check(/#\/settings\/add$/.test(await ev('location.hash')), '扫码打开：自动跳到“添加电脑”', await ev('location.hash'));
  check(await waitFor(`/MacBook-Air/.test(document.querySelector('#pair-box')?.innerText ?? '')`), '扫码打开：自动查出电脑');
  await shot('ui-add-machine-2');
  m = mark();
  await tap('[data-pair-act="reject"]');
  check(req(m, /\/api\/pair\/reject/, 'POST'), '点“不是我的电脑”：发出拒绝请求');
  check((await post('/api/pair/poll', { secret: st2.secret })).status === 'rejected', '电脑拿到“被拒绝”');

  // 一行命令
  m = mark();
  await tap('[data-pair-act="invite"]');
  check(req(m, /\/api\/pair\/invite/, 'POST'), '点“生成安装命令”：发出请求');
  check(await waitFor(`/curl -fsSL .*\\/i\\/[A-Z2-9]{10}\\.sh \\| bash/.test(document.querySelector('#pair-box').innerText)`), '显示 Mac 命令');
  check(/irm .*\/i\/[A-Z2-9]{10}\.ps1 \| iex/.test(await boxText()), '显示 Windows 命令');
  await ev(`navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; 1`);
  await tap('[data-pair-act="copy"]');
  check(/curl -fsSL/.test(await ev('window.__copied || ""')), '点“复制”：复制了命令');
  const inv = (await boxText()).match(/安装码：([A-Z2-9]{10})/)?.[1];
  const rd = await post('/api/pair/redeem', { code: inv, hostname: 'mini' });
  check(rd.status === 'approved', '页面上的安装码能兑换', JSON.stringify(rd).slice(0, 120));
  await shot('ui-add-machine-3');

  // 高级：手动令牌
  await tap('.pair-legacy summary');
  check(await ev(`document.querySelector('.pair-legacy').open && !!document.querySelector('#m-id').getClientRects().length`), '展开“高级”能看到手动生成令牌的表单');
} catch (err) {
  bad++;
  console.log('✘ 异常', err, log.slice(-1500));
} finally {
  chrome.kill();
  try { process.kill(-relay.pid, 'SIGKILL'); } catch {} // 整个进程组（npx 里面的 node 也杀掉）
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
