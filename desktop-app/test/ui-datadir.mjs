// 真浏览器检查（本机 Chrome，无头，不用打包 App）：数据目录页（src/local.html + local-datadir.js），errandLocal 用假的。
// - 首次设置（新装的 Windows 电脑）：一打开就是选目录这一步（共 4 步，不再先问接不接活）；列出各盘剩余空间，默认选剩余最大的非系统盘；
//   空间不足给警告、只读盘报错且不能继续；“下一步”按选的目录设置、进配对
// - 老用户：直接进配对（共 3 步）
// - 本机页：有“数据目录”一栏；进去显示当前目录、标“当前”，没换时按钮不能点；换盘后说明旧目录不搬；“浏览”选的文件夹单列一行
// 截图：out/datadir-first-run.png、out/datadir-settings.png
// 用法（仓库根目录）：node desktop-app/test/ui-datadir.mjs（CHROME=Chrome 路径）
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os'; import path from 'node:path';
const FILE = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src/local.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' });
let wsUrl; for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const ws = new WebSocket(wsUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const errs = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result?.result?.value;
let ok = 0, bad = 0; const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : (x ?? '')); };
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}`, Buffer.from(r.result.data, 'base64')); };
await cmd('Runtime.enable'); await cmd('Page.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 2, mobile: false });

const stub = (S) => `const GB=1024**3;window.__calls=[];window.__dd=(start)=>[...document.querySelectorAll('[data-dd]')].find((e)=>e.dataset.dd.startsWith(start));
window.__info={current:'C:\\\\Users\\\\zifufu\\\\AppData\\\\Roaming\\\\Errand\\\\agent-home',isDefault:true,defaultDir:'C:\\\\Users\\\\zifufu\\\\AppData\\\\Roaming\\\\Errand\\\\agent-home',free:6*GB,warnFree:10*GB,pendingRestart:false,hosted:null,oldWorkdirs:[],
 drives:[{root:'C:\\\\',label:'',free:6*GB,total:237*GB,kind:'local',system:true,dir:'C:\\\\Users\\\\zifufu\\\\AppData\\\\Roaming\\\\Errand\\\\agent-home'},
  {root:'D:\\\\',label:'软件',free:180*GB,total:465*GB,kind:'local',system:false,dir:'D:\\\\AwenData'},
  {root:'E:\\\\',label:'项目',free:712*GB,total:931*GB,kind:'local',system:false,dir:'E:\\\\AwenData'},
  {root:'F:\\\\',label:'U盘',free:28*GB,total:58*GB,kind:'removable',system:false,dir:'F:\\\\AwenData'}],
 suggested:'E:\\\\AwenData'};
window.errandLocal={get:async()=>window.__S,on:()=>{},pairStop:async()=>{},pairStart:async()=>({code:'123456',qr:'',expiresAt:Date.now()+6e5}),checkEnv:async()=>({runtime:{ok:true,text:''},claude:{ok:true,text:''},git:{ok:true,text:''}}),openWeb:async()=>{},
 dataDirInfo:async()=>window.__info,
 checkDataDir:async(d)=>{__calls.push('check:'+d); if(d.startsWith('C:'))return{ok:true,dir:d,free:6*GB,warn:'这个盘只剩 6.0 GB：工人干活时会把项目复制到这里，Unity 等大项目可能要几十 GB，建议选空间更大的盘'}; if(d.startsWith('G:'))return{ok:false,dir:d,error:'这个盘是只读的：'+d}; return{ok:true,dir:d,free:700*GB}},
 setDataDir:async(d)=>{__calls.push('set:'+d);return{dir:d,restart:window.__S.mode==='agent'?'pending':'none',oldWorkdirs:3}},
 pickDataDir:async()=>window.__pick};
window.__S=${JSON.stringify(S)};`;

// ---------- 首次设置 ----------
let reg = await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub({ mode: null, askDataDir: true, server: 'https://awen.example', hostname: 'ZIFUFU-PC', summary: { dot: 'off', text: '还没设置接活' }, status: null, appVersion: '1.0.0' }) });
await cmd('Page.navigate', { url: 'file://' + FILE });
await sleep(1200);
check(await ev(`document.querySelector('#p-welcome').hidden`), '首次打开：不再停在欢迎页');
check(await ev(`!document.querySelector('#p-datadir').hidden`), '直接到选数据目录');
check((await ev(`document.querySelector('#sub').textContent`)) === '第 1 步，共 4 步', '步骤条：第 1 步，共 4 步', await ev(`document.querySelector('#sub').textContent`));
check((await ev(`document.querySelectorAll('#ddDrives [data-dd]').length`)) === 4, '列出 4 个盘');
check((await ev(`document.querySelector('#ddDrives .dd-row.on')?.dataset.dd`)) === 'E:\\AwenData', '默认选剩余最大的非系统盘 E:', await ev(`document.querySelector('#ddDrives .dd-row.on')?.dataset.dd`));
check(/推荐/.test(await ev(`document.querySelector('#ddDrives .dd-row.on').innerText`)), 'E: 标“推荐”');
check(/几十 GB/.test(await ev(`document.querySelector('#p-datadir').innerText`)), '说明了大项目要几十 GB');
check(/外接/.test(await ev(`__dd('F:').innerText`)), 'U 盘标“外接 / 可移动”');
await shot('datadir-first-run.png');
await ev(`__dd('C:').click()`); await sleep(400);
check(!(await ev(`document.querySelector('#ddWarn').hidden`)) && /只剩 6.0 GB/.test(await ev(`document.querySelector('#ddWarn').textContent`)), '选 C 盘：空间不足的警告');
check(!(await ev(`document.querySelector('#ddApply').disabled`)), '警告不拦：还能继续');
await ev(`window.__pick='G:\\\\RO'; document.querySelector('[data-act=ddBrowse]').click()`); await sleep(400);
check(!(await ev(`document.querySelector('#ddCustom').hidden`)) && (await ev(`document.querySelector('#ddCustom').classList.contains('on')`)), '浏览选的文件夹单列一行、选中');
check(/只读/.test(await ev(`document.querySelector('#ddErr').textContent`)) && (await ev(`document.querySelector('#ddApply').disabled`)), '只读盘：报错，不能继续');
await ev(`__dd('E:').click()`); await sleep(400);
await ev(`__calls.length=0; document.querySelector('#ddApply').click()`); await sleep(600);
check((await ev(`__calls.join()`)) === 'set:E:\\AwenData', '“下一步”按选的目录设置', await ev(`__calls.join()`));
check(await ev(`!document.querySelector('#p-account').hidden`) && (await ev(`document.querySelector('#sub').textContent`)) === '第 2 步，共 4 步', '接着进第 2 步：先问有没有账号');

// ---------- 老用户：不问 ----------
await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.result.identifier });
reg = await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub({ mode: null, askDataDir: false, server: 'https://awen.example', hostname: 'PC', summary: { dot: 'off', text: '' }, status: null, appVersion: '1.0.0' }) });
await cmd('Page.navigate', { url: 'file://' + FILE }); await sleep(1000);
check(await ev(`!document.querySelector('#p-account').hidden`) && (await ev(`document.querySelector('#sub').textContent`)) === '第 1 步，共 3 步', '不需要问（老用户 / Mac）：直接先问有没有账号，共 3 步');

// ---------- 本机页：设置 ----------
await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.result.identifier });
const S = { mode: 'agent', askDataDir: false, server: 'https://awen.example', hostname: 'PC', summary: { dot: 'on', text: '在线 · 正在干 1 件事' }, status: { machineName: 'ZIFUFU-PC', machineId: 'zifufu-pc', projects: [{ id: 'p', name: 'MyUnityGame', path: 'E:\\Unity\\MyUnityGame' }], claude: { active: 'default', profiles: [{ id: 'default', label: '默认', auth: 'signed_in' }] } }, appVersion: '1.0.0', agentVersion: '1.0.0', autostart: true, dataDir: { dir: 'C:\\Users\\zifufu\\AppData\\Roaming\\Errand\\agent-home', isDefault: true, free: 6 * 1024 ** 3, pendingRestart: false } };
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub(S) });
await cmd('Page.navigate', { url: 'about:blank' }); await sleep(300);
await cmd('Page.navigate', { url: 'file://' + FILE + '#home' }); await sleep(1000);
check(/agent-home · 剩 6.0 GB（默认位置）/.test(await ev(`document.querySelector('#hDataDir').textContent`)), '本机页：“数据目录”一栏显示路径和剩余空间', await ev(`document.querySelector('#hDataDir').textContent`));
await ev(`document.querySelector('[data-go=datamove]').click()`); await sleep(600); // 主进程没有 datadirStatus（旧版）：退回原来的数据目录页
check(await ev(`!document.querySelector('#p-datadir').hidden && !document.querySelector('#back').hidden && document.querySelector('#steps').hidden`), '进数据目录页（有返回、没有步骤条）');
check(/现在：.*agent-home/.test(await ev(`document.querySelector('#ddCur').innerText`)), '显示当前目录');
check(/当前/.test(await ev(`document.querySelector('#ddDrives .dd-row.on').innerText`)) && (await ev(`document.querySelector('#ddApply').disabled`)), '当前目录选中、标“当前”，没换时按钮不能点');
await ev(`__dd('E:').click()`); await sleep(400);
check((await ev(`document.querySelector('#ddApply').textContent`)) === '改用这个目录' && !(await ev(`document.querySelector('#ddApply').disabled`)), '换成 E 盘：可以“改用这个目录”');
check(/不搬、不删/.test(await ev(`document.querySelector('#ddHint').textContent`)), '说明旧目录里的工作目录不搬不删');
await shot('datadir-settings.png');
await ev(`__calls.length=0; document.querySelector('#ddApply').click()`); await sleep(600);
check((await ev(`__calls[0]`)) === 'set:E:\\AwenData', '点了按选的目录设置', await ev(`__calls.join()`));
check(/干完后/.test(await ev(`document.querySelector('#toast').textContent`)), '有活在干：提示干完再重启', await ev(`document.querySelector('#toast').textContent`));
// 窗口变窄也不坏
await cmd('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 1, mobile: false }); await sleep(300);
check(errs.length === 0, '没有脚本错误', errs.join('\n'));
console.log(`${ok} 通过，${bad} 失败`); chrome.kill(); process.exit(bad ? 1 : 0);
