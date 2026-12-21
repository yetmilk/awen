// 真浏览器检查（本机 Chrome，无头，不用打包 App）：本机页“数据目录 / 工作目录”（src/local.html + local-datamove.js），errandLocal 用假的（桩）。
// 当前位置和占用、空间不足提示、各盘剩余空间、选盘 / 浏览选文件夹、一起搬 / 只搬工作目录、预检（需要多少、够不够、几个工人在跑）、
// 二次确认、迁移进度（local:datadir.progress）、成功、失败已回滚、清理半成品结果；主进程没有新接口时退回原来的数据目录页。
// 截图：out/datamove-*.png（本机窗口宽 480）
// 用法（仓库根目录）：node desktop-app/test/ui-datamove.mjs（CHROME=Chrome 路径）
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
const W = 480, H = 820;
const shot = async (name) => {
  const h = await ev('document.documentElement.scrollHeight');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: Math.max(H, h), deviceScaleFactor: 2, mobile: false }); await sleep(200);
  const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}`, Buffer.from(r.result.data, 'base64'));
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
  console.log('shot', name);
};
await cmd('Runtime.enable'); await cmd('Page.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
const click = (sel, text) => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length && ${text ? `x.innerText.includes(${JSON.stringify(text)})` : 'true'}); if (!e) return false; e.click(); return true; })()`).then(async (r) => { if (!r) console.log('CLICK MISS', sel, text ?? ''); await sleep(350); return r; });
const text = () => ev(`document.querySelector('#p-datamove').innerText`);
const waitText = async (s, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(80); } return false; };

const S = { mode: 'agent', askDataDir: false, server: 'https://awen.example', hostname: 'PC', summary: { dot: 'on', text: '在线 · 正在干 2 件事' }, status: { machineName: 'ZIFUFU-PC', machineId: 'zifufu-pc', projects: [], claude: { active: 'default', profiles: [] } }, appVersion: '1.0.0', dataDir: { dir: 'C:\\Users\\me\\.errand', isDefault: true, free: 6.3 * 1024 ** 3 } };
// 桩：Windows 台式机，C 盘快满；迁移推进度，第一次成功、第二次失败已回滚；__gate 控制停在复制那一步
const stub = (withApi) => `const GB=1024**3; window.__calls=[]; let progFn=null, n=0;
window.__st={dataDir:'C:\\\\Users\\\\me\\\\.errand',worktreeDir:'C:\\\\Users\\\\me\\\\.errand\\\\wt',dataBytes:48.6*GB,worktreeBytes:46.2*GB,runningWorkers:2,
 volumes:[{path:'C:\\\\',label:'系统',freeBytes:6.3*GB,totalBytes:256*GB},{path:'D:\\\\',label:'Data',freeBytes:812*GB,totalBytes:1024*GB},{path:'E:\\\\',label:'备份',freeBytes:41*GB,totalBytes:500*GB}]};
window.__gate=null;
const sl=(ms)=>new Promise(r=>setTimeout(r,ms));
window.errandLocal={get:async()=>(${JSON.stringify(S)}),on:(ch,fn)=>{if(ch==='local:dataDirProgress')progFn=fn},pairStop:async()=>{},checkEnv:async()=>({}),openWeb:async()=>{},
 dataDirInfo:async()=>({current:'C:\\\\x',drives:[],suggested:'',warnFree:10*GB}),checkDataDir:async(d)=>({ok:true,dir:d}),
 pickDataDir:async()=>window.__pick${withApi ? `,
 dataDirStatus:async()=>JSON.parse(JSON.stringify(window.__st)),
 worktreeCleanup:async()=>{await sl(400);return{removed:3,freedBytes:12.4*GB,paths:['C:\\\\Users\\\\me\\\\.errand\\\\wt\\\\game\\\\a1b2c3','C:\\\\Users\\\\me\\\\.errand\\\\wt\\\\game\\\\d4e5f6','C:\\\\Users\\\\me\\\\.errand\\\\wt\\\\site\\\\0789ab']}},
 dataDirMigrate:async(target,scope)=>{const a={target,scope};__calls.push(a);const k=++n;progFn({phase:'wait_workers',pct:2,message:'等 2 个在跑的工人停下…',interruptIn:90,workers:[{sessionId:'abcdef12-1',projectId:'game',project:'Game',title:'修登录页',state:'waiting'},{sessionId:'99887766-2',projectId:'site',project:'Site',title:'加导出',state:'waiting'}]});while(window.__waitGate)await sl(50);await sl(300);progFn({phase:'copy',pct:42,message:'已复制 20.4 GB / 48.6 GB · 剩约 3 分钟'});
  while(window.__gate)await sl(50);
  if(k===1){progFn({phase:'verify',pct:96,message:'核对文件…'});await sl(200);Object.assign(__st,{dataDir:a.target,worktreeDir:a.target+'\\\\wt',runningWorkers:0});__st.volumes[0].freeBytes=54.9*GB;return{ok:true,dataDir:a.target,bytes:46.2*GB,worktrees:9}}
  progFn({phase:'rollback',pct:80,message:'核对不一致，退回原位置…'});await sl(200);return{ok:false,error:'核对时发现 3 个文件不一致（目标盘写入出错）',rolledBack:true,interrupted:[{sessionId:'abcdef12-1',projectId:'game',project:'Game',title:'修登录页',state:'interrupted'}]}}` : ''}};`;

try {
  // ---- 主进程没有新接口（旧版）：退回原来的数据目录页 ----
  let reg = await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub(false) });
  await cmd('Page.navigate', { url: 'file://' + FILE + '#home' }); await sleep(1000);
  check(/数据目录 \/ 工作目录/.test(await ev(`document.querySelector('[data-go=datamove]').innerText`)), '本机页有“数据目录 / 工作目录”一栏');
  await click('[data-go=datamove]'); await sleep(500);
  check(await ev(`!document.querySelector('#p-datadir').hidden`), '主进程还不支持：退回原来的数据目录页');
  await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: reg.result.identifier });

  // ---- 新接口（桩） ----
  reg = await cmd('Page.addScriptToEvaluateOnNewDocument', { source: stub(true) });
  await cmd('Page.navigate', { url: 'about:blank' }); await sleep(200);
  await cmd('Page.navigate', { url: 'file://' + FILE + '#home' }); await sleep(1000);
  await click('[data-go=datamove]');
  check(await waitText('现在的位置'), '进数据目录 / 工作目录页');
  let t = await text();
  check(t.includes('只剩 6.3 GB') && t.includes('建议搬到 D:'), '空间不足提示 + 建议搬到 D:');
  check(t.includes('48.6 GB') && t.includes('46.2 GB') && t.includes('2 个执行 AI 在跑'), '显示占用和在跑的工人');
  check(t.includes('D:\\AwenData') && await ev(`document.querySelector('.dm-vol.on')?.dataset.path`) === 'D:\\', '默认选剩得最多的 D:，放到 D:\\AwenData');
  check(t.includes('需要') && t.includes('够') && t.includes('还没停的暂停'), '预检：需要多少、够、先等工人');
  check(await ev(`document.title`) && (await ev(`document.querySelector('#title').textContent`)) === '数据目录' && !(await ev(`document.querySelector('#back').hidden`)), '标题“数据目录”、有返回');
  await shot('datamove-1-start.png');
  await click('.dm-vol', 'E:');
  t = await text();
  check(t.includes('不够，还差') && await ev(`document.querySelector('[data-dm=go]').disabled`), '选 E: 空间不够，迁移按钮不能点');
  await shot('datamove-2-nospace.png');
  // 浏览选文件夹（系统选择框）
  await ev(`window.__pick='D:\\\\Work\\\\awen'; 1`);
  await click('[data-dm=browse]');
  t = await text();
  check(t.includes('D:\\Work\\awen') && await ev(`document.querySelector('.dm-vol.on')?.dataset.path`) === 'D:\\' && !(await ev(`document.querySelector('[data-dm=go]').disabled`)), '浏览选 D:\\Work\\awen：选中 D:、可以迁移');
  await click('.dm-opt', '只搬工作目录');
  check(await ev(`document.querySelector('.dm-opt.on').innerText.includes('只搬工作目录')`) && (await text()).includes('46.2 GB'), '选“只搬工作目录”');
  // 两次点击：先变确认
  await ev(`window.__gate=true; window.__waitGate=true; 1`);
  await click('[data-dm=go]');
  check(/确认：把工作目录搬到 D:\\Work\\awen/.test(await ev(`document.querySelector('[data-dm=go]').textContent`)), '第一次点：按钮变成确认');
  await click('[data-dm=go]');
  check(await waitText('秒后暂停还没停的 2 个执行 AI'), '等工人：显示几秒后暂停');
  t = await text();
  check(t.includes('修登录页') && t.includes('Game') && t.includes('加导出') && t.includes('在等'), '等工人：列出在等哪些工人（标题、项目）', t);
  const c1 = Number(await ev(`document.querySelector('[data-dm-left]').textContent`)); await sleep(2100);
  const c2 = Number(await ev(`document.querySelector('[data-dm-left]').textContent`));
  check(c1 > 0 && c2 < c1, `倒数在走（${c1} → ${c2}）`);
  await shot('datamove-3a-waiting.png');
  await ev(`window.__waitGate=null; 1`);
  check(await waitText('复制中 · 42%'), '显示迁移进度');
  check(JSON.stringify(await ev('__calls[0]')) === JSON.stringify({ target: 'D:\\Work\\awen', scope: 'worktrees' }), '按选的位置和范围调 dataDirMigrate', JSON.stringify(await ev('__calls[0]')));
  check(await ev(`document.querySelector('.dm-vol').classList.contains('dm-off') && !document.querySelector('[data-dm=go]')`), '迁移时不能改选择');
  await shot('datamove-3-progress.png');
  await ev(`window.__gate=null; 1`);
  check(await waitText('迁移完成'), '迁移成功');
  await sleep(300);
  t = await text();
  check(t.includes('D:\\Work\\awen\\wt') && !t.includes('只剩'), '成功后重新读：新位置、提示消失');
  await shot('datamove-4-done.png');
  await click('[data-dm=dismiss]');
  // 第二次：失败已回滚
  await ev(`Object.assign(__st,{dataDir:'C:\\\\Users\\\\me\\\\.errand',worktreeDir:'C:\\\\Users\\\\me\\\\.errand\\\\wt',runningWorkers:2}); __st.volumes[0].freeBytes=6.3*GB; 1`);
  await click('[data-dm=reload]'); await waitText('只剩 6.3 GB');
  await click('[data-dm=go]'); await click('[data-dm=go]');
  check(await waitText('迁移失败，已退回原位置'), '失败已回滚');
  check((await text()).includes('原来的目录照常能用'), '说明原目录照常能用');
  check((await text()).includes('暂停了 1 个在干活的执行 AI') && (await text()).includes('修登录页'), '失败结果里写着暂停了谁、会自动接着做');
  const nCalls = await ev('__calls.length');
  check(await ev(`!!document.querySelector('[data-dm=retry]')`), '失败给“重试”');
  await shot('datamove-5-failed.png');
  await click('[data-dm=retry]');
  await waitText('迁移失败，已退回原位置', 8000);
  check((await ev('__calls.length')) === nCalls + 1 && JSON.stringify(await ev('__calls.at(-1)')) === JSON.stringify(await ev('__calls.at(-2)')), '点重试：同一个位置、同一个范围再迁一次', JSON.stringify(await ev('__calls')));
  await click('[data-dm=clean]');
  check(await waitText('清掉 3 个，释放 12.4 GB'), '清理结果：清掉 N 个、释放 X GB');
  await ev(`document.querySelector('.dm-paths').open = true; 1`);
  await shot('datamove-6-cleaned.png');
  check(!errs.length, '没有脚本错误', errs.join('\n'));
} catch (err) { bad++; console.log('✘ 异常', err); }
console.log(`${ok} 通过，${bad} 失败`);
chrome.kill(); process.exit(bad ? 1 : 0);
