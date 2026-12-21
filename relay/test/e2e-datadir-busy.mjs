// 真跑一遍：迁移时有一个一直在忙的工人（前台长轮询那种）。本机起隔离的 relay + 真电脑端（临时 HOME、临时 git 仓库、临时数据目录），
// 假 Claude Code 第一次一直不结束；在网页（无头 Chrome，390 宽）的“设置 → 电脑 → 选择电脑 → 硬盘和文件位置”里迁移：显示在等哪个工人、几秒后暂停 →
// 到点打断 → 迁移完成（结果里写着暂停了谁）→ relay 自动让它接着做：在新位置、带 --resume、Claude 会话记录接得上。
// 另一个工人已经交了结果、只剩后台轮询（停靠）：迁移停掉它的后台任务，迁完提醒它重新启动并叫醒（新位置、--resume）；
// 旧路径名下的 Claude 会话记录目录迁完删掉（新路径下有一份）。
// 用法（仓库根目录）：node relay/test/e2e-datadir-busy.mjs（需要 relay、agent 装好依赖；CHROME=Chrome 路径）
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-busy-')));
const home = path.join(tmp, 'home'); const proj = path.join(tmp, 'proj'); const data1 = path.join(tmp, 'data1'); const data2 = path.join(tmp, 'data2');
for (const d of [home, proj, data1]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: proj, stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(proj, 'a.txt'), 'hi\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
// 假 Claude Code：说 stream-json（回 initialize、发 init 带会话 id），记下工作目录 / --resume / 会话记录在不在；第一次一直不结束，之后交结果退出
const calls = path.join(tmp, 'calls.log');
const fakeJs = path.join(tmp, 'fake-claude.cjs');
fs.writeFileSync(fakeJs, `const fs=require('fs'),path=require('path'),os=require('os'),rl=require('readline');
const a=process.argv.slice(2);if(!a.includes('stream-json')){console.log('2.1.0 (Claude Code)');process.exit(0);}const ra=a.find((x)=>x.startsWith('--resume='));const i=a.indexOf('--resume');const resume=ra?ra.slice(9):i>=0?a[i+1]:'';
const cdir=process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude');const key=process.cwd().replace(/[^a-zA-Z0-9]/g,'-');
const found=resume?fs.existsSync(path.join(cdir,'projects',key,resume+'.jsonl')):false;
const log=${JSON.stringify(calls)};const n=fs.existsSync(log)?fs.readFileSync(log,'utf8').split('\\n').filter(Boolean).length:0;
const sid=resume||require('crypto').randomUUID();const wt=process.cwd().includes('dd-busy-')&&process.cwd().includes(path.sep+'wt'+path.sep);
fs.mkdirSync(path.join(cdir,'projects',key),{recursive:true});fs.appendFileSync(path.join(cdir,'projects',key,sid+'.jsonl'),'{}\\n');
const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');
const done=()=>{out({type:'assistant',session_id:sid,message:{id:'m1',type:'message',role:'assistant',model:'fake',content:[{type:'text',text:'接着做完了'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});
out({type:'result',subtype:'success',is_error:false,result:'接着做完了',session_id:sid,duration_ms:1,duration_api_ms:1,num_turns:1,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1}});setTimeout(()=>process.exit(0),300);};
rl.createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}
if(m.type==='control_request')out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
if(m.type==='user'){const c=m.message&&m.message.content;const text=typeof c==='string'?c:Array.isArray(c)?c.map((x)=>x.text||'').join(''):'';
if(wt)fs.appendFileSync(log,JSON.stringify({cwd:process.cwd(),resume,found,sid,text:text.slice(0,600)})+'\\n');
out({type:'system',subtype:'init',session_id:sid,model:'fake',cwd:process.cwd(),tools:[],mcp_servers:[],permissionMode:'bypassPermissions',apiKeySource:'none',slash_commands:[],output_style:'default'});
if(wt&&!resume&&text.includes('一直在忙'))return; // 前台长轮询：一直不结束
if(wt&&!resume&&text.includes('后台轮询')){ // 交了结果、只剩后台任务：停靠
out({type:'assistant',session_id:sid,message:{id:'m0',type:'message',role:'assistant',model:'fake',content:[{type:'text',text:'后台轮询开着'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});
out({type:'system',subtype:'background_tasks_changed',session_id:sid,tasks:[{task_id:'bgpoll1',description:'每 5 分钟轮询一次工单状态',task_type:'local_bash'}]});
out({type:'result',subtype:'success',is_error:false,result:'等着',session_id:sid,duration_ms:1,duration_api_ms:1,num_turns:1,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1}});return;}
done();}});
setInterval(()=>{},1000);
`);
const fakeClaude = path.join(tmp, 'claude'); fs.writeFileSync(fakeClaude, `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`); fs.chmodSync(fakeClaude, 0o755);
const readCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const procs = [];
const port = await freePort();
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_RESUME_RESTART_MS: '1000' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
procs.push(relay); let rlog = ''; relay.stdout.on('data', (d) => (rlog += d)); relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const cfgFile = path.join(tmp, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'm1', machineName: '测试电脑', claudePath: fakeClaude, claudeAccounts: [], dataDir: data1, projects: [{ id: 'proj', name: 'Proj', path: proj }] }, null, 2));
const agent = spawn(path.join(ROOT, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfgFile], { cwd: path.join(ROOT, 'agent'), env: { ...process.env, HOME: home, USERPROFILE: home, ERRAND_HOME: '', ERRAND_PACKAGED: '', ERRAND_DATA_DIR: '', CLAUDE_CONFIG_DIR: '', ERRAND_DATADIR_WAIT_MIN: '0.25' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
procs.push(agent); let alog = ''; agent.stdout.on('data', (d) => (alog += d)); agent.stderr.on('data', (d) => (alog += d));
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
// 一个 WebSocket 客户端：等电脑在线、开工人
const cmsgs = []; const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data)); await new Promise((r) => (client.onopen = r));
let rq = 0; const creq = async (m, ms = 20000) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); const t0 = Date.now(); while (Date.now() - t0 < ms) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(50); } throw new Error('无回复 ' + m.t); };
const waitFor = async (fn, what, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200); } throw new Error('等不到 ' + what); };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };

// Chrome
const dport = await freePort(); const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
procs.push(chrome);
let wsUrl; for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const W = 390, H = 844;
const shot = async (name) => { const h = await ev('(() => { const p = document.querySelector("#settings-page"); return p ? p.scrollHeight + (innerHeight - p.clientHeight) : innerHeight; })()'); if (h > H) { await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: h, deviceScaleFactor: 2, mobile: true }); await sleep(300); } const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'out', name), Buffer.from(r.result.data, 'base64')); if (h > H) await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true }); console.log('shot', name); };
const click = async (sel, text) => { const r = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'}))[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`); if (!r) { console.log('CLICK MISS', sel, text ?? ''); return null; } await sleep(120); for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 }); await sleep(500); return r; };
const text = () => ev(`document.querySelector('#view').innerText`);
const waitText = async (s, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(150); } return false; };

try {
  const m = await waitFor(() => cmsgs.filter((x) => x.t === 'state' || x.t === 'machine').map((x) => x.machine ?? x.machines?.find((y) => y.id === 'm1')).filter(Boolean).reverse().find((y) => y.id === 'm1' && y.online && y.datadir), '电脑在线且支持 datadir');
  check(!!m, '真电脑端连上，features 带 datadir（MachineInfo.datadir）');
  await cmd('Page.enable'); await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/#/settings/m/m1` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2500);
  await click('a.sg-row', '硬盘和文件位置');
  check(await waitText('文件放在哪个盘'), '网页：进数据目录页，读到真实状态');
  let t = await text();
  check(t.includes(data1) && t.includes(path.join(data1, 'wt')), '显示当前数据目录 / 工作目录（data1）', t.slice(0, 400));
  check(/占用 /.test(t) && /剩 /.test(t), '显示占用和盘的剩余空间');
  await shot('datadir-busy-0-status.png');
  // 开一个工人：假 Claude 一直不结束（前台长轮询）
  const r = await creq({ t: 'create_session', projectId: 'm1/proj', text: '一直在忙的工人' });
  check(r.ok, '开一个工人', r.error);
  const first = await waitFor(() => readCalls()[0], '工人开始干活（假 Claude 起来）', 90000);
  check(first.cwd.startsWith(path.join(data1, 'wt')), `工人的 worktree 在 data1（${first.cwd}）`);
  // 再开一个工人：交了结果、只剩后台轮询（停靠中）
  const rb = await creq({ t: 'create_session', projectId: 'm1/proj', text: '开着后台轮询的工人' });
  check(rb.ok, '开一个只剩后台轮询的工人', rb.error);
  const bgFirst = await waitFor(() => readCalls().find((c) => c.text.includes('后台轮询')), '后台轮询工人起来', 90000);
  check(bgFirst.cwd.startsWith(path.join(data1, 'wt')), `后台轮询工人的 worktree 在 data1（${bgFirst.cwd}）`);
  const bid = rb.data?.session?.id;
  await waitFor(() => cmsgs.some((x) => x.t === 'session' && x.session?.id === bid && x.session.state && x.session.state !== 'running' && x.session.state !== 'starting'), '后台轮询工人交了结果（停靠）', 30000).catch(() => null);
  await sleep(1500);
  // 网页：刷新状态，迁移到 data2
  await click('[data-dd="reload"]'); await sleep(1500);
  await ev(`(() => { const i = document.getElementById('dd-target'); i.value = ${JSON.stringify(data2)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(200);
  t = await ev(`document.getElementById('dd-check').innerText`);
  check(/1 个在跑/.test(t) && /最多 2 分钟/.test(t), '预检：1 个工人在跑，最多等 2 分钟、还没停的暂停', t);
  await click('.dd-go'); await click('dialog[open] button', '开始迁移');
  check(await waitText('秒后暂停', 20000), '迁移中：显示几秒后暂停还没停的工人', (await text()).slice(0, 600));
  t = await text();
  check(t.includes('一直在忙的工人') && t.includes('Proj') && t.includes('在等'), '列出在等的工人（标题、项目）', t.slice(0, 800));
  const n1 = Number(await ev(`document.querySelector('[data-dd-left]')?.textContent`));
  await sleep(2100);
  const n2 = Number(await ev(`document.querySelector('[data-dd-left]')?.textContent`));
  check(n1 > 0 && n2 < n1, `倒数在走（${n1} → ${n2}）`);
  await shot('datadir-busy-1-waiting.png');
  check(await waitText('迁移完成', 120000), '到点打断后迁移完成', (await text()).slice(0, 800));
  await sleep(500);
  t = await text();
  check(/暂停了 1 个在干活的执行 AI/.test(t) && t.includes('一直在忙的工人'), '结果里写着暂停了哪个工人、会自动接着做', t.slice(0, 800));
  check(/停掉了 1 个执行 AI 的后台任务/.test(t) && t.includes('开着后台轮询的工人') && t.includes('每 5 分钟轮询一次工单状态'), '结果里分开写停掉了谁的哪个后台任务', t.slice(0, 800));
  await shot('datadir-busy-2-done.png');
  const cutLine = alog.split('\n').find((l) => /\[datadir\] \d{4}-\d\d-\d\dT[^ ]+ 等够了，/.test(l)) || '';
  check(/打断了 1 个在干活的工人/.test(cutLine) && /停掉了 1 个工人的后台任务/.test(cutLine) && cutLine.includes('每 5 分钟轮询一次工单状态') && !/打断 0 个/.test(cutLine), `电脑端日志带时间、数量和列的工人对得上（${cutLine}）`, alog.slice(-1500));
  // relay 自动让它接着做：新位置、带 --resume、会话记录接得上
  const second = await waitFor(() => readCalls().find((c) => c.resume && c.resume === first.sid), '工人自动续上', 60000).catch(() => null);
  check(!!second, '被打断的工人自动续上', alog.slice(-2000));
  if (second) {
    check(second.cwd.startsWith(path.join(data2, 'wt')), `续上时在新位置（${second.cwd}）`);
    check(second.resume === first.sid, `续上时 --resume 原来的会话（${second.resume}）`);
    check(second.found, 'Claude 会话记录在新路径下找得到');
  }
  // 只剩后台任务的工人：迁完被提醒重新启动、叫醒，在新位置续上
  const bgWake = await waitFor(() => readCalls().find((c) => c.resume && c.resume === bgFirst.sid), '后台轮询工人被叫醒', 60000).catch(() => null);
  check(!!bgWake, '只剩后台任务的工人迁完被叫醒', rlog.slice(-1500));
  if (bgWake) {
    check(bgWake.text.includes('数据目录迁移停掉了你的后台任务') && bgWake.text.includes('每 5 分钟轮询一次工单状态') && bgWake.text.includes('请重新启动'), '提醒里写着停掉了哪个后台任务、请重新启动', bgWake.text);
    check(bgWake.cwd.startsWith(path.join(data2, 'wt')) && bgWake.found, `叫醒时在新位置、会话记录接得上（${bgWake.cwd}）`);
  }
  // 旧路径名下的 Claude 会话记录目录删掉了，新路径下有
  const pnames = fs.readdirSync(path.join(home, '.claude', 'projects'));
  const k1 = data1.replace(/[^a-zA-Z0-9]/g, '-'); const k2 = data2.replace(/[^a-zA-Z0-9]/g, '-');
  check(!pnames.some((n) => n.startsWith(k1 + '-')), '旧数据目录路径名下的 Claude 会话记录目录删掉了', pnames.join('\n'));
  check(pnames.filter((n) => n.startsWith(k2 + '-')).length >= 2, '新路径名下有会话记录目录', pnames.join('\n'));
  check(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).dataDir === data2, 'config.json 的 dataDir 写成 data2');
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log('--- agent log ---\n' + alog.slice(-3000) + '\n--- relay log ---\n' + rlog.slice(-1500));
  for (const p of procs) { try { process.kill(-p.pid); } catch { try { p.kill(); } catch {} } }
  process.exit(bad ? 1 : 0);
}
