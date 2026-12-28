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
const W = 480, H = 760;
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64'));
  console.log('shot', 'out/' + name);
};
const vis = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
const base = { mode: null, askDataDir: false, server: 'https://awen.example', hostname: 'MacBook-Pro', summary: { dot: 'off', text: '还没设置好' }, status: null, appVersion: '2026.1220.1', agentVersion: null, update: { phase: 'latest' }, dataDir: { dir: '/Users/me/.errand', isDefault: true, free: 80 * 1024 ** 3 } };
const stub = `window.__calls=[]; let stFn=null;
window.__S=${JSON.stringify(base)}; window.__open=!/closed/.test(location.search); window.__clip='https://awen.example/#/invite/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg';
window.errandLocal={get:async()=>window.__S,on:(ch,fn)=>{if(ch==='local:state')stFn=fn},pairStop:async()=>{},checkEnv:async()=>({runtime:{ok:true,text:''},claude:{ok:true,text:''},git:{ok:true,text:''}}),openWeb:async()=>{},
 pairStart:async()=>({code:'123456',qr:'data:image/gif;base64,R0lGODlhAQABAAAAACw=',expiresAt:Date.now()+600000}),
 agent:async()=>({}),dataDirInfo:async()=>({}),autostart:async()=>{},setMode:async(m)=>(__calls.push('mode:'+m),window.__S),
 clipInvite:async()=>window.__clip,
 inviteCheck:async(t)=>{__calls.push('check:'+t);if(/bad/.test(t))throw new Error("Error invoking remote method 'local:inviteCheck': Error: 这个邀请链接已经用过或过期了");return {token:'tok',expiresAt:Date.now()+86400000*7}},
 signup:async(tok,u,p,n)=>{__calls.push(['signup',tok,u,p,n].join('|'));if(u==='taken')throw new Error('用户名已被占用');return {username:u,machineName:n,machineId:'mbp'}},
 applyOpen:async()=>window.__open,
 apply:async(b)=>{__calls.push('apply:'+b.name+'|'+b.contact);window.__S={...window.__S,applied:{at:Date.now(),contact:b.contact}};return true},
 applyReset:async()=>{window.__S={...window.__S,applied:null};return true}};
window.confirm=()=>true;`;
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const setv = (sel, v) => ev(`document.querySelector(${JSON.stringify(sel)}).value=${JSON.stringify(v)}`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).innerText`);
const nav = async (h, q = '') => { await cmd('Page.navigate', { url: 'about:blank' }); await sleep(100); await cmd('Page.navigate', { url: 'file://' + FILE + q + (h ? '#' + h : '') }); await sleep(900); };

try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
  await nav('');
  check(await vis('#p-pairing') && (await text('#code')).replace(/\s/g, '') === '123456', '没配对：第一屏直接是 6 位数');
  check(await vis('#p-pairing [data-go=account]'), '没账号的从配对页去注册 / 申请');
  await click('#p-pairing [data-go=account]'); await sleep(300);
  check(await vis('#p-account'), '进账号页');
  check((await text('#sub')) === '第 1 步，共 3 步', '算第 1 步', await text('#sub'));
  check((await ev(`document.querySelectorAll('#p-account .ac-tile').length`)) === 3, '三条路');
  await shot('account-1-entry.png');

  await click('#p-account [data-go=pairing]'); await sleep(300);
  check(await vis('#p-pairing') && await vis('#p-pairing [data-go=account]'), '有账号 → 配对页，能退回去换');
  check((await text('#sub')) === '第 1 步，共 3 步', '配对页还是第 1 步');
  await shot('account-2-pairing.png');
  await click('#p-pairing [data-go=account]'); await sleep(300);
  check(await vis('#p-account'), '换一种 → 回到三选一');

  await click('#p-account [data-go=invite]'); await sleep(400);
  check(await vis('#p-invite') && await vis('#ivClip'), '有邀请 → 粘贴页，剪贴板里的邀请链接提示填入');
  await shot('account-3-paste.png');
  await setv('#ivLink', 'https://awen.example/#/invite/bad'); await click('[data-act=ivCheck]'); await sleep(300);
  check(await vis('#ivErr') && (await text('#ivErr')).startsWith('这个邀请链接已经用过') && !(await vis('#ivForm')), '邀请失效：原地说明，不出表单', await text('#ivErr'));
  await shot('account-4-bad.png');
  await click('[data-act=ivUseClip]'); await sleep(300);
  check(await vis('#ivForm') && (await text('#ivOk')).includes('邀请有效'), '填入剪贴板链接 → 校验通过出表单');
  check((await ev(`document.querySelector('#ivMachine').value`)) === 'MacBook-Pro', '电脑名默认填好');
  await setv('#ivUser', 'xiaoxin'); await setv('#ivPass', 'short'); await setv('#ivPass2', 'short'); await click('[data-act=ivSignup]'); await sleep(200);
  check((await text('#ivErr2')).includes('至少 8 位'), '密码太短先在本地拦');
  await setv('#ivPass', 'goodpass1'); await setv('#ivPass2', 'goodpass2'); await click('[data-act=ivSignup]'); await sleep(200);
  check((await text('#ivErr2')).includes('不一样'), '两次密码不一样');
  await setv('#ivUser', 'taken'); await setv('#ivPass2', 'goodpass1'); await click('[data-act=ivSignup]'); await sleep(300);
  check((await text('#ivErr2')).includes('已被占用'), '服务器的报错原样显示');
  await shot('account-5-form.png');
  await setv('#ivUser', 'xiaoxin'); await click('[data-act=ivSignup]'); await sleep(500);
  check((await ev('window.__calls')).includes('signup|tok|xiaoxin|goodpass1|MacBook-Pro'), '用邀请注册 + 接电脑');
  check(await vis('#p-models') && (await text('#sub')) === '第 2 步，共 3 步', '注册好直接进第 2 步“接入模型”', await text('#sub'));

  await nav('apply');
  check(await vis('#apForm') && !(await vis('#apClosed')), '申请开着：出表单');
  await shot('account-6-apply.png');
  await click('[data-act=apSubmit]'); await sleep(200);
  check((await text('#apErr')).includes('称呼'), '没填称呼先拦');
  await setv('#apName', '小新'); await setv('#apContact', 'wx: xiaoxin'); await click('[data-act=apSubmit]'); await sleep(400);
  check((await ev('window.__calls')).includes('apply:小新|wx: xiaoxin') && await vis('#apDone') && (await text('#apDoneText')).includes('wx: xiaoxin'), '交上去 → 等回复');
  await shot('account-7-applied.png');
  await click('#p-apply .ac-back'); await sleep(300);
  check(await vis('#acApplied') && (await text('#acApplied')).includes('申请已经交上去了'), '三选一页顶上记着“已申请”');
  await click('#p-account [data-go=apply]'); await sleep(300);
  await click('[data-act=apAgain]'); await sleep(400);
  check(await vis('#apForm'), '重新填一份');

  await nav('apply', '?closed=1');
  check(await vis('#apClosed') && !(await vis('#apForm')), '申请关着：只说去要邀请链接');
  await shot('account-8-closed.png');

  await ev(`window.__S={...window.__S,mode:'view'}`);
  await nav('view');
  await click('#p-view [data-act=toPair]'); await sleep(300);
  check(await vis('#p-pairing'), '只看网页 → 让 Awen 用这台电脑干活 → 配对页');
  await ev(`window.__S={...window.__S,mode:null,applied:{at:Date.now(),contact:'wx'}}`);
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `window.__S.applied={at:Date.now(),contact:'wx'}` });
  await nav('');
  check(await vis('#p-account') && await vis('#acApplied'), '申请过、还在等邀请：第一屏停在账号页');
  check(!errs.length, '没有脚本错误', errs.join('\n'));
} finally {
  ws.close(); chrome.kill();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
