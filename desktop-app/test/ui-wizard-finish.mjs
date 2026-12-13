// 真浏览器检查（本机 Chrome，无头，不用打包 App）：本机窗口向导最后一步（src/local.html + local-ui.js），errandLocal 用假的。
// - 开机自启勾选框可见、默认勾；缺 Claude Code / 没登录时“完成”被拦、列出缺什么、说清后果；被拦时不动自启
// - “去安装”回到环境页；“稍后再说”按勾选设自启再完成；都齐了直接完成
// 用法（仓库根目录）：node desktop-app/test/ui-wizard-finish.mjs（CHROME=Chrome 路径）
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
await cmd('Runtime.enable'); await cmd('Page.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 480, height: 720, deviceScaleFactor: 1, mobile: false });
const stub = `window.__calls=[];window.__env={runtime:{ok:true,text:'内置'},claude:{ok:false,text:'没找到 Claude Code'},git:{ok:true,text:'git 2.4'}};
window.errandLocal={get:async()=>window.__S,on:()=>{},pairStop:async()=>{},checkEnv:async()=>window.__env,autostart:async(on)=>{__calls.push('autostart:'+on);window.__S.autostart=on;return on},openWeb:async()=>{__calls.push('openWeb')}};
window.__S={mode:'agent',server:'https://x',summary:{dot:'ok',text:'在线'},status:{machineName:'pc',machineId:'pc',projects:[],claude:{active:'default',profiles:[{id:'default',label:'默认',auth:'signed_out'}]}},autostart:false,appVersion:'1',agentVersion:'1'};`;
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
await cmd('Page.navigate', { url: 'file://' + FILE + '#pairing' });
await sleep(1500);
await ev(`go('projects')`); await sleep(300);
check(await ev(`!document.querySelector('#wizAutoRow').hidden && document.querySelector('#wizAutostart').checked`), '项目页：开机自启勾选框可见、默认勾');
await ev(`document.querySelector('[data-act=finish]').click()`); await sleep(600);
const w = await ev(`document.querySelector('#finishWarn').hidden ? '' : document.querySelector('#finishWarn').innerText`);
check(/2 件没弄好/.test(w) && /Claude Code/.test(w) && /登录/.test(w) && /稍后再说/.test(w), '缺 Claude Code 且没登录：完成被拦住，列两条', w);
check((await ev(`__calls.join()`)) === '', '被拦时没动开机自启、没打开网页');
check(await ev(`document.querySelector('[data-act=finish]').hidden`), '被拦时原来的“完成”按钮收起（只留“回去补上 / 稍后再说”）');
await cmd('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync((fs.mkdirSync('out', { recursive: true }), 'out/wizard-finish-warn.png'), Buffer.from(r.result.data, 'base64')));
await ev(`document.querySelector('#finishWarn [data-go=env]').click()`); await sleep(400);
check(await ev(`!document.querySelector('#p-env').hidden && !document.querySelector('#steps').hidden`), '“去安装”回到环境页，仍在向导里');
await ev(`go('projects')`); await sleep(300);
await ev(`document.querySelector('#wizAutostart').checked=false; document.querySelector('[data-act=finish]').click()`); await sleep(600);
await ev(`document.querySelector('[data-act=finishAnyway]').click()`); await sleep(600);
check((await ev(`__calls.join()`)) === 'autostart:false,openWeb', '稍后再说：按勾选（没勾）设自启、打开网页', await ev(`__calls.join()`));
check(await ev(`!document.querySelector('#p-home').hidden`), '完成后到本机页');
// 全都好了：直接完成
await ev(`__env.claude={ok:true,text:'2.0'};__S.status.claude.profiles[0].auth='signed_in';__calls.length=0;wizard=true;go('projects')`); await sleep(300);
await ev(`document.querySelector('#wizAutostart').checked=true; document.querySelector('[data-act=finish]').click()`); await sleep(800);
check((await ev(`__calls.join()`)) === 'autostart:true,openWeb' && (await ev(`document.querySelector('#finishWarn').hidden`)), '都齐了：直接完成，按勾选打开自启', await ev(`__calls.join()`));
check(errs.length === 0, '没有脚本错误', errs.join('\n'));
console.log(`${ok} 通过，${bad} 失败`); chrome.kill(); process.exit(bad ? 1 : 0);
