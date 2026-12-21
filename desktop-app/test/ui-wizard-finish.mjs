// 真浏览器检查（本机 Chrome，无头，不用打包 App）：本机窗口向导最后一步（src/local.html + local-ui.js），errandLocal 用假的。
// - 开机自启勾选框可见、默认勾；三家模型一家都没接、也没共享时，“完成”前温和提示“先这样也行”（不再说“会失败”），被提示时不动自启
// - “回去接一家”回到接入模型页；提示框里的“完成”按勾选设自启再完成；接好任一家（这里用 ChatGPT）或有共享就直接完成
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
window.errandLocal={get:async()=>window.__S,on:()=>{},pairStop:async()=>{},checkEnv:async()=>window.__env,autostart:async(on)=>{__calls.push('autostart:'+on);window.__S.autostart=on;return on},openWeb:async()=>{__calls.push('openWeb')},agent:async()=>({}),openUrl:async()=>{}};
window.__S={mode:'agent',server:'https://x',summary:{dot:'ok',text:'在线'},status:{machineName:'pc',machineId:'pc',projects:[],claude:{active:'default',profiles:[{id:'default',label:'默认',auth:'signed_out'}]}},autostart:false,appVersion:'1',agentVersion:'1'};`;
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
await cmd('Page.navigate', { url: 'file://' + FILE + '#pairing' });
await sleep(1500);
check(await ev(`document.querySelectorAll('#steps i').length`) === 3, '向导 3 步：配对 → 接入模型 → 项目', await ev(`document.querySelectorAll('#steps i').length`));
await ev(`go('projects')`); await sleep(300);
check(await ev(`!document.querySelector('#wizAutoRow').hidden && document.querySelector('#wizAutostart').checked`), '项目页：开机自启勾选框可见、默认勾');
check(/已装/.test(await ev(`document.querySelector('#p-git').innerText`)), '项目页里显示 Git（挪到这一步）', await ev(`document.querySelector('#p-git').innerText`));
await ev(`document.querySelector('[data-act=finish]').click()`); await sleep(600);
const w = await ev(`document.querySelector('#finishWarn').hidden ? '' : document.querySelector('#finishWarn').innerText`);
check(/还没接模型，先这样也行/.test(w) && /Claude、ChatGPT、Gemini/.test(w) && !/会失败|接不了活/.test(w), '一家模型都没有：温和提示“先这样也行”，三家都提到，不吓人', w);
check((await ev(`__calls.join()`)) === '', '提示时没动开机自启、没打开网页');
check(await ev(`document.querySelector('#steps i:nth-child(3)').className`) === 'on', '还在第 3 步');
await cmd('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync((fs.mkdirSync('out', { recursive: true }), 'out/wizard-finish-warn.png'), Buffer.from(r.result.data, 'base64')));
await ev(`document.querySelector('#finishWarn [data-go=models]').click()`); await sleep(400);
check(await ev(`!document.querySelector('#p-models').hidden && !document.querySelector('#steps').hidden && document.querySelector('#title').textContent==='接入模型'`), '“回去接一家”回到接入模型页，仍在向导里');
await ev(`go('projects')`); await sleep(300);
await ev(`document.querySelector('#wizAutostart').checked=false; document.querySelector('[data-act=finish]').click()`); await sleep(600);
await ev(`document.querySelector('#finishWarn [data-act=finishAnyway]').click()`); await sleep(600);
check((await ev(`__calls.join()`)) === 'autostart:false,openWeb', '先这样：按勾选（没勾）设自启、打开网页', await ev(`__calls.join()`));
check(await ev(`!document.querySelector('#p-home').hidden`), '完成后到本机页');
// 接好了 ChatGPT（Claude 没装也没关系）：直接完成
await ev(`__S.status.models={providers:[{id:'openai',label:'ChatGPT / OpenAI',ready:true}],connect:{codex:{installed:true,version:'0.71'},chatgpt:true}};__calls.length=0;wizard=true;go('projects')`); await sleep(300);
await ev(`document.querySelector('#wizAutostart').checked=true; document.querySelector('[data-act=finish]').click()`); await sleep(800);
check((await ev(`__calls.join()`)) === 'autostart:true,openWeb' && (await ev(`document.querySelector('#finishWarn').hidden`)), '只接了 ChatGPT：直接完成，按勾选打开自启', await ev(`__calls.join()`));
// 自己一家没有、但有能用的共享：也直接完成
await ev(`__S.status.models={providers:[],connect:{codex:{installed:false},chatgpt:false},shared:[{id:'o1',owner:'刘玉辰',model:'claude-opus-5-5',machine:'MacBook Air',expires:null}]};__calls.length=0;wizard=true;go('projects')`); await sleep(300);
await ev(`document.querySelector('[data-act=finish]').click()`); await sleep(800);
check((await ev(`__calls.join()`)) === 'autostart:true,openWeb', '只有别人共享的：也直接完成', await ev(`__calls.join()`));
check(errs.length === 0, '没有脚本错误', errs.join('\n'));
console.log(`${ok} 通过，${bad} 失败`); chrome.kill(); process.exit(bad ? 1 : 0);
