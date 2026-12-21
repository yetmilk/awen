// 真浏览器检查（本机 Chrome，无头，不用打包 App）：还没配对时（配对页 / 欢迎页）的 App 更新入口（src/local-update.js）。
// errandLocal 用假的（桩），通过 local:state 推各种状态：已是最新 / 发现新版本 / 下载中 / 已下好 / 免安装版 / 没装上；配对好以后不显示。
// 截图：out/unpaired-update-*.png（本机窗口宽 480）
// 用法（仓库根目录或 desktop-app）：node desktop-app/test/ui-unpaired-update.mjs（CHROME=Chrome 路径）
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
const FILE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src/local.html');
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../out');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' });
let wsUrl; for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const ws = new WebSocket(wsUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) pend.get(m.id)?.(m); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value;
let ok = 0, bad = 0; const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : (x ?? '')); };
const W = 480, H = 820;
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('shot', 'out/' + name);
};
const vis = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);


const banner = () => ev(`document.querySelector('#upBanner').innerText`);
const foot = () => ev(`document.querySelector('#upFoot').innerText`);

const base = { mode: null, askDataDir: false, server: 'https://awen.example', hostname: 'MacBook-Pro', summary: { dot: 'off', text: '还没设置好' }, status: null, appVersion: '2026.1209.4', agentVersion: null, dataDir: { dir: '/Users/me/.errand', isDefault: true, free: 80 * 1024 ** 3 } };
const stub = `window.__calls=[]; let stFn=null;
window.__S=${JSON.stringify({ ...base, update: { phase: 'checking', current: '2026.1209.4' } })};
window.errandLocal={get:async()=>window.__S,on:(ch,fn)=>{if(ch==='local:state')stFn=fn},pairStop:async()=>{},checkEnv:async()=>({}),openWeb:async()=>{},
 pairStart:async()=>({code:'123456',qr:'data:image/gif;base64,R0lGODlhAQABAAAAACw=',expiresAt:Date.now()+600000}),
 checkUpdate:async()=>{__calls.push('check');return {phase:'latest',version:'2026.1209.4',current:'2026.1209.4'}},
 updateNow:async()=>{__calls.push('now');return {...window.__S.update,phase:'downloading',received:0,total:100,autoInstall:true}},
 agent:async()=>({}),dataDirInfo:async()=>({}),autostart:async()=>{}};
window.__push=(u,extra)=>{window.__S={...window.__S,...(extra||{}),update:{current:'2026.1209.4',...u}};stFn&&stFn(window.__S)};
window.confirm=()=>true;`;
const push = async (u, extra) => { await ev(`window.__push(${JSON.stringify(u)}, ${JSON.stringify(extra || null)})`); await sleep(250); };

try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
  await cmd('Page.navigate', { url: 'file://' + FILE + '#pairing' }); await sleep(1000);
  check(await vis('#p-pairing'), '没配对：在配对页');
  check(await vis('#upFoot') && (await foot()).includes('Awen App 2026.1209.4') && (await foot()).includes('正在检查更新'), '底下显示版本号和“正在检查”', await foot());
  check(!(await vis('#upBanner')), '没有新版本时不出提示条');

  await push({ phase: 'latest', version: '2026.1209.4' });
  check((await foot()).includes('已是最新') && (await foot()).includes('检查更新'), '已是最新 + 检查更新入口', await foot());
  await ev(`document.querySelector('[data-act=upCheck]').click()`); await sleep(300);
  check((await ev('window.__calls')).includes('check'), '点检查更新 → 手动检查');
  await shot('unpaired-update-1-latest.png');

  await push({ phase: 'latest', version: '2026.1220.1', available: '2026.1220.1' });
  check(await vis('#upBanner') && (await banner()).includes('发现新版本 2026.1220.1') && (await banner()).includes('立即更新'), '发现新版本：提示条 + 立即更新', await banner());
  await shot('unpaired-update-2-found.png');
  await ev(`document.querySelector('[data-act=upNow]').click()`); await sleep(300);
  check((await ev('window.__calls')).includes('now'), '点立即更新 → updateNow');

  await push({ phase: 'downloading', version: '2026.1220.1', received: 47.2 * 1048576, total: 118.6 * 1048576, autoInstall: true });
  check((await banner()).includes('正在下载 39%') && (await banner()).includes('下完自动安装'), '下载中：进度 + 下完自动装', await banner());
  check(!(await ev(`!!document.querySelector('#upBanner [data-act=upNow]')`)) && !(await ev(`!!document.querySelector('#upFoot [data-act=upCheck]')`)), '下载中不能再点');
  await shot('unpaired-update-3-downloading.png');

  await push({ phase: 'ready', version: '2026.1220.1', file: 'x', size: 1 });
  check((await banner()).includes('已下载好') && (await banner()).includes('立即更新'), '已下好：立即更新');
  await shot('unpaired-update-4-ready.png');

  await push({ phase: 'manual', version: '2026.1220.1' });
  check((await banner()).includes('免安装版') && (await banner()).includes('去下载页'), '免安装版：去下载页');

  await push({ phase: 'failed', version: '2026.1220.1', error: 'Awen 不在可以写入的文件夹里（先拖进“应用程序”文件夹），已打开下载页' });
  check((await banner()).includes('没装上') && (await banner()).includes('重试'), '没装上：说明原因 + 重试');

  await push({ phase: 'unknown', reason: '连不上服务器' });
  check(!(await vis('#upBanner')) && (await foot()).includes('暂时没查到更新（连不上服务器）'), '查不到：不出提示条，底下温和说明');

  // 欢迎页也有
  await push({ phase: 'latest', version: '2026.1220.1', available: '2026.1220.1' });
  await ev(`go('welcome')`); await sleep(300);
  check(await vis('#upBanner') && await vis('#upFoot'), '欢迎页也有更新提示');

  // 配对好以后：不显示（在本机页“版本与更新”里看）
  await push({ phase: 'latest', version: '2026.1220.1', available: '2026.1220.1' }, { mode: 'agent', summary: { dot: 'on', text: '在线' }, status: { machineName: 'MBP', projects: [], claude: { active: 'default', profiles: [] } } });
  await ev(`go('home')`); await sleep(300);
  check(!(await vis('#upBanner')) && !(await vis('#upFoot')), '配对好以后不显示这块');

  const all = await ev('document.body.innerText');
  check(!/工人|派活/.test(all), '界面没有旧词');
  check(errs.length === 0, '控制台没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘', err.message);
} finally {
  ws.close(); chrome.kill(); await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
