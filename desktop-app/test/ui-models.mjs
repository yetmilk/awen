// 真浏览器检查（本机 Chrome，无头，不用打包 App）：本机窗口的“模型”区（向导第 2 步“接入模型”、本机页“模型”，src/local-models.js），errandLocal 用假的。
// 方案 A：别人共享给你的排最上面；Claude / ChatGPT·Codex / Gemini 三家平级、点开原地装 / 登录；任一家接好或有能用的共享“下一步”就亮。
// 用法（仓库根目录）：node desktop-app/test/ui-models.mjs（CHROME=Chrome 路径）；截图在 out/models-*.png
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
const stub = `window.__calls=[];window.__urls=[];window.__env={runtime:{ok:true,text:'内置'},claude:{ok:false,text:'没找到 Claude Code'},git:{ok:true,text:'git 2.47'}};
window.errandLocal={get:async()=>window.__S,on:()=>{},pairStop:async()=>{},checkEnv:async()=>window.__env,autostart:async(on)=>on,openWeb:async()=>{},openUrl:async(u)=>{__urls.push(u)},
  agent:async(r)=>{if(r.t==='connect'&&r.action!=='refresh_models')__calls.push(r.action+(r.code?':'+r.code:''));return {}}};
window.__S={mode:'agent',username:'maintainer',server:'https://x',summary:{dot:'on',text:'在线 · 空闲'},status:{machineName:'MacBook Pro',machineId:'m1',projects:[],claude:{active:'default',profiles:[{id:'default',label:'默认',auth:'signed_out'}]},
  models:{providers:[{id:'claude',label:'Claude',ready:false}],connect:{codex:{installed:false},chatgpt:false,gemini:{installed:false,loggedIn:false}},
  shared:[{id:'o1',owner:'刘玉辰',model:'claude-opus-5-5',machine:'MacBook Air',expires:Date.now()+9*864e5},{id:'o2',owner:'刘玉辰',model:'claude-sonnet-5-5',machine:'MacBook Air',expires:Date.now()+9*864e5}]}},autostart:false,appVersion:'1',agentVersion:'1'};`;
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub });
await cmd('Page.navigate', { url: 'file://' + FILE + '#pairing' });
await sleep(1200);
const shot = async (n) => { const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/models-${n}.png`, Buffer.from(r.result.data, 'base64')); };
const T = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)})||{}).innerText||''`);
const shown = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)}) && !document.querySelector(${JSON.stringify(sel)}).closest('[hidden]')`);

// ---- 向导第 2 步 · 有人共享给你 ----
await ev(`wizard=true;go('models')`); await sleep(500);
check(await T('#title') === '接入模型' && /第 2 步，共 3 步/.test(await T('#sub')), '向导第 2 步叫“接入模型”，共 3 步', await T('#sub'));
const order = await ev(`[...document.querySelectorAll('#p-models > .card')].map(c=>c.id||'own').join()`);
check(order === 'mShared,own', '别人共享给你的排在最上面', order);
const sh = await T('#mShared');
check(/刘玉辰 · MacBook Air/.test(sh) && /claude-opus-5-5、claude-sonnet-5-5/.test(sh) && /已经能干活了/.test(sh), '共享块：谁、哪台、型号、“已经能干活了”', sh);
const own = await T('#p-models .card:not(#mShared)');
check(/Claude/.test(own) && /ChatGPT · Codex/.test(own) && /Gemini/.test(own) && /三家任接一家/.test(own), '三家平级并排', own);
check(!(await ev(`document.querySelector('#mNext').disabled`)) && !(await shown('#mSkipRow')), '有能用的共享：“下一步”亮，不出“先不接”');
await shot('wizard-shared');

// ---- 没人共享：下一步要接好一家才亮 ----
await ev(`__S.status.models.shared=[];render()`); await sleep(200);
check(await shown('#mShared') === false, '没人共享：最上面那块不出现');
check(await ev(`document.querySelector('#mNext').disabled`) && (await shown('#mSkipRow')), '一家都没接：“下一步”灰着，下面有“先不接，稍后再配”');
await ev(`document.querySelector('[data-mopen=openai]').click()`); await sleep(200);
await ev(`document.querySelector('#mg-openai [data-mact=install_codex]').click()`); await sleep(300);
check((await ev(`__calls.join()`)) === 'install_codex', 'Codex 点“接入” → 原地“安装 Codex”，发电脑端的 install_codex');
// 装好了、登录出验证码
await ev(`__S.status.models.connect={codex:{installed:true,version:'0.71'},chatgpt:false,login:{phase:'code',url:'https://auth.openai.com/other',code:'X',expiresAt:Date.now()+6e5},gemini:{installed:true,loggedIn:false}};render()`); await sleep(200);
check((await ev(`__urls.join()`)) === '', '手机上开始的登录：电脑上不自动弹浏览器');
await ev(`__S.status.models.connect.login=undefined;render()`); await sleep(100);
await ev(`document.querySelector('#mg-openai [data-mact=login_start]').click()`); await sleep(200);
await ev(`__S.status.models.connect={codex:{installed:true,version:'0.71'},chatgpt:false,login:{phase:'code',url:'https://auth.openai.com/codex/device',code:'QK7M-2RTW',expiresAt:Date.now()+14*6e4},gemini:{installed:true,version:'1.2',loggedIn:false}};render()`); await sleep(300);
const cx = await T('#mg-openai');
check(/QK7M-2RTW/.test(cx) && /auth\.openai\.com\/codex\/device/.test(cx) && /等你登录/.test(cx), 'Codex 设备码登录：原地显示网址和验证码', cx);
check((await ev(`__urls.join()`)) === 'https://auth.openai.com/codex/device', '出验证码时自动在浏览器打开登录页一次', await ev(`__urls.join()`));
await shot('wizard-codex');
// Gemini：贴授权码
await ev(`__S.status.models.connect.gemini.login={phase:'url',url:'https://accounts.google.com/o/oauth2/x',expiresAt:Date.now()+5*6e4};render()`); await sleep(300);
await ev(`document.querySelector('#mGemCode').value='4/0AbcdefghijklmnoP'; render()`); await sleep(100);
check(await ev(`document.querySelector('#mGemCode').value`) === '4/0AbcdefghijklmnoP', '状态刷新时正在贴的授权码不被冲掉');
await ev(`document.querySelector('#mg-google [data-mact=gemini_login_code]').click()`); await sleep(300);
check((await ev(`__calls.join()`)).endsWith('gemini_login_code:4/0AbcdefghijklmnoP'), 'Gemini 授权码贴回去交给电脑端', await ev(`__calls.join()`));
// 接好一家：下一步亮
await ev(`__S.status.models.connect.chatgpt=true;__S.status.models.connect.login={phase:'done'};render()`); await sleep(200);
check(!(await ev(`document.querySelector('#mNext').disabled`)) && /已接好/.test(await T('#mg-openai')), '接好 ChatGPT：标“已接好”，“下一步”亮');
// 停在这页时共享到了：提示一句
await ev(`__S.status.models.shared=[{id:'o3',owner:'赵健',model:'gpt-6.2-codex',machine:'Mac mini',expires:null}];render()`); await sleep(200);
check(/赵健 刚把 gpt-6.2-codex 共享给你了/.test(await T('#toast')), '停在这页时共享到了：提示一句', await T('#toast'));

// ---- 本机页 ----
await ev(`wizard=false;__S.status.claude.profiles[0]={id:'default',label:'默认',auth:'signed_in',identity:'zaicheng@x'};__env.claude={ok:true,text:'2.3.1 (Claude Code)'};go('home')`); await sleep(500);
const hm = await T('#hModels');
check(/Claude ✓ · ChatGPT ✓ · Gemini 未接 · 共享：赵健 1 个/.test(hm), '本机主页“模型”一行：三家 + 共享', hm);
check(!/Claude 账号/.test(await T('#p-home')), '本机主页不再有“Claude 账号”一行');
await shot('home');
await ev(`document.querySelector('[data-go=models]').click()`); await sleep(400);
check(await T('#title') === '模型' && !(await shown('#mNext')), '本机页点“模型”：标题“模型”，没有向导按钮');
check(/跨账号协作/.test(await T('#mShared')), '本机页的共享块写明在网页里管');
await ev(`document.querySelector('[data-mopen=claude]').click()`); await sleep(200);
check(await shown('#accounts') && /zaicheng@x/.test(await T('#accounts')), 'Claude 一组展开：账号列表照旧', await T('#accounts'));
await shot('page');
await ev(`go('env')`); await sleep(400);
const env = await T('#p-env');
check(/Claude Code/.test(env) && /Codex/.test(env) && /Antigravity CLI/.test(env) && /0\.71/.test(env), '运行环境：三家命令行平级', env);
check(!(await shown('#e-agy-b')) && (await ev(`document.querySelector('#e-agy-i').innerText`)) === '✓', '装了 agy：打勾、不出安装按钮');
await ev(`__S.status.models.connect.gemini={installed:false,loggedIn:false};render()`); await sleep(200);
check((await ev(`document.querySelector('#e-agy-i').innerText`)) === '—' && (await shown('#e-agy-b')), '没装 agy：只是“—”，给安装按钮，不算出错');
await shot('env');
// 老电脑端（没有 models）：Claude 照旧，另外两家提示到手机上接
await ev(`delete __S.status.models;go('models')`); await sleep(300);
check(/手机「设置 › AI 模型」/.test(await T('#mg-openai')) && !(await shown('#mShared')), '老电脑端：Codex / Gemini 提示到手机上接，不报错');
check(errs.length === 0, '没有脚本错误', errs.join('\n'));
console.log(`${ok} 通过，${bad} 失败`); chrome.kill(); process.exit(bad ? 1 : 0);
