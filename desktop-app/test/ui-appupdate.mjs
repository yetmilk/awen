// 真浏览器检查（本机 Chrome，无头，不用打包 App）：本机页“版本”一栏的 App 外壳更新（src/local.html + local-ui.js 的 renderShellUpdate），
// errandLocal 用假的（桩），通过 local:state 推各种状态：暂时没查到 / 下载中（进度条 + 取消）/ 已下载 / 等工人做完 / 失败 / 打开下载页。
// 截图：out/appupdate-*.png（本机窗口宽 480）
// 用法（仓库根目录或 desktop-app）：node desktop-app/test/ui-appupdate.mjs（CHROME=Chrome 路径）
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
const txt = () => ev(`document.querySelector('#uShell').textContent`);

const base = { mode: 'agent', askDataDir: false, server: 'https://awen.example', hostname: 'PC', summary: { dot: 'on', text: '在线' }, status: { machineName: 'ZIFUFU-PC', projects: [], claude: { active: 'default', profiles: [] } }, appVersion: '2026.1209.4', agentVersion: '2026.1215.2', dataDir: { dir: 'C:\\Users\\me\\.errand', isDefault: true, free: 80 * 1024 ** 3 } };
const stub = `window.__calls=[]; let stFn=null;
window.__S=${JSON.stringify({ ...base, update: { phase: 'latest', version: '2026.1209.4', current: '2026.1209.4' } })};
window.errandLocal={get:async()=>window.__S,on:(ch,fn)=>{if(ch==='local:state')stFn=fn},pairStop:async()=>{},checkEnv:async()=>({}),openWeb:async()=>{},
 checkUpdate:async()=>{__calls.push('check');return window.__S.update},
 applyUpdate:async(force)=>{__calls.push('apply:'+force);return force?{...window.__S.update,phase:'applying'}:{...window.__S.update,waitIdle:true}},
 cancelUpdate:async()=>{__calls.push('cancel');return {phase:'latest',version:'2026.1215.3',available:'2026.1215.3',note:'下载已取消，点“检查更新”重新下载',current:'2026.1209.4'}},
 agent:async()=>({}),dataDirInfo:async()=>({}),autostart:async()=>{}};
window.__push=(u)=>{window.__S={...window.__S,update:{current:'2026.1209.4',...u}};stFn&&stFn(window.__S)};
window.confirm=()=>true;`;
const push = async (u) => { await ev(`window.__push(${JSON.stringify(u)})`); await sleep(250); };

try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
  await cmd('Page.navigate', { url: 'file://' + FILE + '#home' }); await sleep(1000);
  await ev(`document.querySelector('[data-go=update]').click()`); await sleep(400);
  check(await vis('#p-update'), '进“版本”页');
  check((await ev(`document.querySelector('#uApp').textContent`)) === '2026.1209.4', '显示当前 App 版本号');
  check((await txt()).includes('App 已是最新'), '已是最新');
  check(await vis('#checkUpdateBtn') && !(await vis('#applyBtn')) && !(await vis('#cancelUpdateBtn')), '只有“检查 App 更新”按钮');

  await push({ phase: 'unknown', reason: '连不上服务器' });
  check((await txt()).includes('暂时没查到 App 更新（连不上服务器）') && (await txt()).includes('不影响使用'), '查不到：温和提示，不当报错');
  await shot('appupdate-1-unknown.png');

  await push({ phase: 'downloading', version: '2026.1215.3', received: 47.2 * 1048576, total: 118.6 * 1048576 });
  check((await txt()).includes('39%') && (await txt()).includes('47.2 MB / 118.6 MB'), '下载中：百分比和大小', await txt());
  check(await vis('#uProgress') && (await ev(`document.querySelector('#uProgressBar').style.width`)) === '39%', '进度条 39%');
  check(await vis('#cancelUpdateBtn') && (await ev(`document.querySelector('#cancelUpdateBtn').textContent`)) === '取消下载', '有“取消下载”');
  check(await ev(`document.querySelector('#checkUpdateBtn').disabled`), '下载中“检查更新”不能点');
  await shot('appupdate-2-downloading.png');
  await ev(`document.querySelector('#cancelUpdateBtn').click()`); await sleep(300);
  check((await ev('window.__calls')).includes('cancel') && (await txt()).includes('下载已取消'), '点取消 → 已取消，可重新检查');

  await push({ phase: 'ready', version: '2026.1215.3', file: 'x', size: 1 });
  check((await txt()).includes('已下载、校验通过') && await vis('#applyBtn') && !(await vis('#uProgress')), '已下载：可以安装');
  await shot('appupdate-3-ready.png');
  await ev(`document.querySelector('#applyBtn').click()`); await sleep(300);
  check((await ev('window.__calls')).includes('apply:false'), '点安装：先不强制（有工人在跑就等）');
  check((await txt()).includes('等在跑的执行 AI 做完后自动安装') && await vis('#applyNowBtn') && !(await vis('#applyBtn')), '有工人在跑：改成等做完自动装，另有“现在就装”');
  check((await ev(`document.querySelector('#cancelUpdateBtn').textContent`)) === '先不装', '可以“先不装”');
  await shot('appupdate-4-wait-idle.png');
  await ev(`document.querySelector('#applyNowBtn').click()`); await sleep(300);
  check((await ev('window.__calls')).includes('apply:true') && (await txt()).includes('马上重启'), '“现在就装”（确认后）→ 正在安装');

  await push({ phase: 'failed', error: '新版本 2026.1215.3 没装上（安装器退出码 2），还在用 2026.1209.4，不再自动装这个版本' });
  check((await txt()).includes('没装上') && !(await vis('#applyBtn')), '安装失败：说明原因');
  await shot('appupdate-5-failed.png');

  await push({ phase: 'manual', version: '2026.1215.3' });
  check((await txt()).includes('不是安装包装的') && (await ev(`document.querySelector('#applyBtn').textContent`)) === '打开下载页', '免安装版：打开下载页');

  // 改一次窗口大小，没有报错
  await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 700, deviceScaleFactor: 2, mobile: false }); await sleep(300);
  check(errs.length === 0, '控制台没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘', err.message);
} finally {
  ws.close(); chrome.kill(); await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
