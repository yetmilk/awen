// 真浏览器检查：从手机侧边栏切换秘书和全部事项，顶栏保留当前电脑，草稿、滚动位置和返回历史不变。
// 用法（在仓库根目录）：node relay/test/ui-tabs-inplace.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2];
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-data-'));
const rel = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-apk-'));
const apk = crypto.randomBytes(200_000);
fs.writeFileSync(path.join(rel, 'errand-android-4.apk'), apk);
fs.writeFileSync(path.join(rel, 'android.json'), JSON.stringify({ versionCode: 4, versionName: '1.3', file: 'errand-android-4.apk', size: apk.length, sha256: crypto.createHash('sha256').update(apk).digest('hex'), src: 'x', commit: 'c' }));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, APP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'report', 'self_update', 'manage_claude_accounts'];
const agentMsgs = []; const replies = new Map(); let rq = 0;
const GB = 1024 ** 3;
const mkAgent = async (id, name, projs, extra = {}) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data); agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.t === 'sup_run') autoRound(a, m);
    else if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'term_settings' ? undefined : {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: projs.map((p) => ({ id: p, name: p, path: `/Users/me/code/${p}`, isGit: true })), running: [], features: FEATURES, managed: 'launchd', ...extra }));
  return a;
};
const call = (a, roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); a.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
let auto = false;
async function autoRound(a, m) {
  if (!auto) return;
  await sleep(400);
  if (m.role === 'secretary') await call(a, m.roundId, 'post_message', { title: '收到。（本地演练的假 Awen 回复）' });
  a.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
}
const mac = await mkAgent('mac', '家里Mac', ['game', 'errand'], { version: { commit: 'abc1234def', branch: 'main', dirty: false, originMain: 'fff9999', behind: 3, ahead: 0 } });
const pc = await mkAgent('pc', '公司PC', ['site'], { version: { commit: 'fff9999aaa', branch: 'main', dirty: false, originMain: 'fff9999', behind: 0 } });
mac.send(JSON.stringify({ t: 'disk', disk: { level: 'ok', volumes: [], at: Date.now(), text: '剩 120GB / 共 500GB', warnBytes: 20 * GB, criticalBytes: 5 * GB, worktrees: [{ projectId: 'game', count: 6, limit: 20 }] } }));
mac.send(JSON.stringify({ t: 'mem', mem: { total: 32 * GB, avail: 9.5 * GB, at: Date.now(), level: 'ok', pauseBytes: 4 * GB, top: [{ name: 'Unity', count: 2, bytes: 8 * GB }, { name: 'Chrome', count: 30, bytes: 4 * GB }] } }));
mac.send(JSON.stringify({ t: 'usage', usage: null, claudeAccounts: { active: 'default', profiles: [{ id: 'default', label: '默认', auth: 'signed_in', identity: 'me@example.com' }, { id: 'work', label: '工作账号', auth: 'signed_out' }] } }));
await sleep(300);
const agentWait = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what); };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = []; client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r)); await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('无回复 ' + m.t); };
const aev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));
const newTask = async (title, fn) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await agentWait((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, title);
  if (fn) await fn(r.roundId);
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  await sleep(150); return id;
};
// 秘书先聊几句
csend({ t: 'sup_send', text: '帮我看看登录页改版进展' });
let s = await agentWait((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen');
await call(mac, s.roundId, 'post_message', { title: '登录页改版在等你定按钮颜色；支付对接缺测试密钥。' });
mac.send(JSON.stringify({ t: 'sup_done', roundId: s.roundId, ok: true, text: '' }));
const A = await newTask('登录页改版', async (rid) => {
  await call(mac, rid, 'update_status', { text: '首页样式改好了，在等你定按钮颜色。' });
  await call(mac, rid, 'say', { text: '登录按钮用**蓝色**还是**黑色**？我建议黑色。', awaitUser: true, brief: '登录按钮用蓝色还是黑色？', options: ['黑色（推荐）', '蓝色'] });
});
const B = await newTask('支付对接', async (rid) => { await call(mac, rid, 'update_status', { text: '支付回调写好了，测试环境商户密钥还没有。' }); await call(mac, rid, 'ask_for_help', { text: '要测试环境的支付商户密钥' }); });
const Cc = await newTask('日志清理', async (rid) => { await call(mac, rid, 'update_status', { text: '清理脚本在测试环境跑。' }); });
await newTask('推送提醒文案', async (rid) => { await call(mac, rid, 'mark_done', { result: '推送文案改好了，已合并上线' }); });
const mk = async (proj, text, taskId) => (await creply({ t: 'create_session', projectId: proj, text, taskId })).data.session.id;
const W = {};
W.run = await mk('mac/game', '改登录页样式', A);
W.ask = await mk('mac/game', '选登录方式', A);
W.done = await mk('mac/game', '修按钮颜色', A);
W.off = await mk('pc/site', '官网加登录入口', A);
await sleep(300);
aev(mac, W.run, { kind: 'status', state: 'running' });
aev(mac, W.run, { kind: 'text', text: '正在改登录页的输入框和按钮布局' });
aev(mac, W.ask, { kind: 'text', text: '两种登录方式我都能做，先确认一下。' });
aev(mac, W.ask, { kind: 'report', status: 'needs_decision', text: '用手机验证码还是密码登录？', options: ['验证码', '密码'], context: '两种都能做', recommend: '验证码', why: '手机上更顺手', tradeoffs: ['要短信服务', '简单'] });
aev(mac, W.ask, { kind: 'status', state: 'idle' });
aev(mac, W.done, { kind: 'text', text: '按钮颜色已经改好' });
aev(mac, W.done, { kind: 'report', status: 'done', text: '按钮颜色改成品牌色了，测试通过' });
aev(mac, W.done, { kind: 'status', state: 'idle' });
aev(pc, W.off, { kind: 'text', text: '入口加在右上角了' });
aev(pc, W.off, { kind: 'report', status: 'done', text: '官网入口加好了' });
aev(pc, W.off, { kind: 'status', state: 'idle' });
const simple = '<!doctype html><html><head><meta name=viewport content="width=device-width"><title>简单稿</title></head><body style="font-family:sans-serif;padding:20px"><h2>简单稿</h2><button style="padding:12px 20px">保存</button><p>一段说明文字</p></body></html>';
aev(mac, W.done, { kind: 'deliver', items: [{ kind: 'html', name: 'out/simple.html', title: '简单稿', html: simple }, { kind: 'html', name: 'out/ux/trial.html', title: '新版试用', caption: '现在/新版对照', html: '<!doctype html><title>试用</title><p>试用</p>' }] });
await sleep(300);
auto = true;
pc.close();
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });

const st = { port, dport, token: login.token, tasks: { A, B, C: Cc }, W };
const base = `http://127.0.0.1:${st.port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${st.dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) { events.push(m); if (m.method === 'Page.javascriptDialogOpening') { console.log('DIALOG:', m.params.type, JSON.stringify(m.params.message)); cmd('Page.handleJavaScriptDialog', { accept: false }); } } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name, full = false) => { const p = { format: 'png' }; if (full) { const h = await ev('Math.max(document.querySelector(".page")?.scrollHeight||0, innerHeight)'); p.clip = { x: 0, y: 0, width: 390, height: h, scale: 1 }; p.captureBeyondViewport = true; } const r = await cmd('Page.captureScreenshot', p); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name); };
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
let scriptId = null;
async function setup(kind = 'browser', hash = '#/') {
  if (scriptId) await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId });
  const ua = kind === 'browser' ? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' : 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 ErrandAndroid/0.1';
  await cmd('Emulation.setUserAgentOverride', { userAgent: ua });
  const stubs = `registerPush:()=>Promise.resolve({}),setPushToken:()=>Promise.resolve(),clearPushToken:()=>Promise.resolve(),getPushStatus:()=>Promise.resolve({hasToken:true,connected:true,notificationsAllowed:true,batteryUnrestricted:false}),openPushGuide:()=>Promise.resolve()`;
  const src = kind === 'old' ? `window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.0',${stubs}});`
    : kind === 'new' ? `window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.3',versionCode:4,features:['update'],installUpdate:()=>Promise.resolve({}),${stubs}});` : '';
  scriptId = src ? (await cmd('Page.addScriptToEvaluateOnNewDocument', { source: src })).result.identifier : null;
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(st.token)}); 1`);
  await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2200);
}
const nav = async (hash) => { await ev(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(900); };
async function tapXY(x, y) {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(600);
}
/** 按选择器（或含文字）找元素，滚到可见，真点 */
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)}) || (e.getAttribute('aria-label')||'').includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, w: b.width, h: b.height, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await tapXY(r.x, r.y);
  return r;
}
const text = () => ev(`document.querySelector('#view')?.innerText ?? document.body.innerText`);

let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const mark = () => events.length;
const wsSent = (from, re) => events.slice(from).some(e => e.method === 'Network.webSocketFrameSent' && re.test(e.params.response.payloadData));
const req = (from, re) => events.slice(from).some(e => e.method === 'Network.requestWillBeSent' && re.test(e.params.request.url));
const hash = () => ev('location.hash');
const sheetOpen = () => ev(`!!document.querySelector('dialog[open]')`);
const sheetText = () => ev(`document.querySelector('dialog[open]')?.innerText ?? ''`);
const cancelSheet = async () => { if (await ev(`!!document.querySelector('dialog[open] .sheet-item.cancel')`)) await tap('dialog[open] .sheet-item.cancel'); else await ev(`document.querySelector('dialog[open]')?.close(); 1`); await sleep(300); };
const waitFor = async (expr, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(250); } return false; };
const back = async () => { await tap('.bar .back'); await sleep(700); };
const page = () => ev(`(() => { const v = document.querySelector('#view'); return v.querySelector('#sup-chat') ? 'sup' : v.querySelector('.task-home') ? 'tasks' : v.querySelector('#settings-page') ? 'settings' : /^#\\/t\\//.test(location.hash) ? 'task' : /^#\\/s\\//.test(location.hash) ? 'worker' : '?'; })()`);
const switchMain = async (label) => {
  await tap('#view .dr-btn');
  await tap(label === '事项' ? '#side .side-home' : '#side [data-sup-ent]');
};
const drawerClosed = () => ev(`!document.body.classList.contains('drawer-open') && !document.querySelector('.mtabs')`);
const histLen = () => ev('history.length');
/** 安卓 App 的返回键（MainActivity 调 errandHandleBack，返回 false 就退出 App） */
const appBack = async () => { const r = await ev('window.errandHandleBack()'); await sleep(900); return r; };
const hBack = async () => { await ev('history.back(); 1'); await sleep(900); };
const at = async (p, name) => { const [pg, h] = [await page(), await hash()]; check(pg === p, `${name}：到${p}`, `${h} ${pg}`); };
const openTask = () => tap('.task-home a[href^="#/t/"], .task-home .tline');

// ---- 秘书 / 事项原地切换 ----
for (let i = 0; i < 14; i++) await newTask('多余事项 ' + i, async (rid) => { await call(mac, rid, 'update_status', { text: '进行中 ' + i }); });
for (let i = 0; i < 25; i++) { csend({ t: 'sup_send', text: '测试消息 ' + i + ' 这是一条比较长的消息用来把 Awen 聊天撑满可以滚动' }); await sleep(120); }
await sleep(1500);
const sampler = `window.__samp=(ms)=>new Promise(r=>{const log=[];const t0=performance.now();const f=()=>{const n=document.querySelector('#view .main-bar');const b=n?.getBoundingClientRect();const c=document.querySelector('#view .cur-mchip')?.getBoundingClientRect();log.push({noTabs:!document.querySelector('.mtabs'),box:b?[b.top,b.left,b.width,b.height].map(Math.round).join('/'):'',chip:c?Math.round(c.top):null,vt:document.documentElement.dataset.nav||'',vtAnim:document.getAnimations().filter(a=>a.effect?.target?.id==='view'||/view-transition/.test(a.effect?.pseudoElement||'')).length,loading:!!document.querySelector('.tl-loading')});if(performance.now()-t0<ms)requestAnimationFrame(f);else r(log)};f()})`;
for (const kind of ['new', 'browser']) {
  console.log(`\n=== ${kind === 'new' ? '新版 App' : '手机浏览器'}（390 宽，触摸）===`);
  await setup(kind, '#/'); await sleep(1500);
  await ev(sampler + ';1');
  await ev(`(()=>{const tl=document.querySelector('#timeline');tl.scrollTop=Math.max(0,tl.scrollHeight-tl.clientHeight-400);return 1})()`);
  await tap('#msg'); await cmd('Input.insertText', { text: '草稿：没发出去的话' }); await sleep(300);
  const supTop = await ev(`document.querySelector('#timeline').scrollTop`);
  const box0 = await ev(`(()=>{const b=document.querySelector('#view .main-bar').getBoundingClientRect();return [b.top,b.left,b.width,b.height].map(Math.round).join('/')})()`);
  let tasksTop = null; const len0 = await histLen();
  for (const [lab, to] of [['事项', 'tasks'], ['Awen', 'sup'], ['事项', 'tasks'], ['Awen', 'sup']]) {
    await tap('#view .dr-btn');
    const p = ev('window.__samp(700)');
    await tap(lab === '事项' ? '#side .side-home' : '#side [data-sup-ent]');
    const log = await p;
    await at(to, `点“${lab}”`);
    check(log.every((x) => x.noTabs), `点“${lab}”：顶部没有双标签`);
    check(log.every((x) => x.box === box0), `点“${lab}”：顶栏位置、大小一直不变`, [...new Set(log.map((x) => x.box))].join(' '));
    check(log.every((x) => !x.vt) && log.every((x) => !x.vtAnim), `点“${lab}”：没有换页动画`);
    check(log.every((x) => !x.loading), `点“${lab}”：没有出现“加载中”`);
    check(await drawerClosed(), `进入${lab}后抽屉收起`);
    if (to === 'tasks') {
      if (tasksTop == null) tasksTop = await ev(`(()=>{const p=document.querySelector('.page');p.scrollTop=200;return p.scrollTop})()`);
      else check(await ev(`document.querySelector('.page').scrollTop`) === tasksTop, '切回事项：列表还在原来的滚动位置');
    } else {
      check(Math.abs(await ev(`document.querySelector('#timeline').scrollTop`) - supTop) <= 2, '切回 Awen：聊天还在原来看的位置（没跳到最底下）', `${await ev(`document.querySelector('#timeline').scrollTop`)} vs ${supTop}`);
      check(await ev(`document.querySelector('#msg').value`) === '草稿：没发出去的话', '切回 Awen：输入框草稿还在');
    }
    await sleep(300);
  }
  check(await histLen() === len0, '来回切 4 次：历史记录没变多');
  // “当前电脑”那一行两边同一高度
  await ev(`document.querySelector('.page')?.scrollTo(0,0); 1`);
  await switchMain('事项'); await ev(`document.querySelector('.page').scrollTop=0; 1`); await sleep(200);
  const chipT = await ev(`Math.round(document.querySelector('#view .cur-mchip').getBoundingClientRect().top)`);
  await switchMain('Awen');
  const chipS = await ev(`Math.round(document.querySelector('#view .cur-mchip').getBoundingClientRect().top)`);
  check(chipT === chipS, '“当前电脑”在 Awen 和事项上同一高度', `${chipS} vs ${chipT}`);
  // 返回键：事项上返回回秘书（不动画），秘书上返回退出
  if (kind === 'new') {
    await switchMain('事项');
    const p = ev('window.__samp(700)');
    check(await appBack() === true, '事项上按返回键：App 不退出');
    const log = await p;
    await at('sup', '事项上按返回键');
    check(log.every((x) => !x.vt && !x.vtAnim) && log.every((x) => x.noTabs), '返回键回 Awen：也是原地切换（没有动画、没有双标签）');
    check(await appBack() === false, 'Awen 上按返回键：退出 App');
  }
}
// 窄屏 360 宽：两边顶栏一样宽
await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true });
await setup('new', '#/'); await sleep(1200);
const w1 = await ev(`Math.round(document.querySelector('#view .main-bar').getBoundingClientRect().width)`);
await switchMain('事项');
const w2 = await ev(`Math.round(document.querySelector('#view .main-bar').getBoundingClientRect().width)`);
check(w1 === w2 && w1 > 200, '360 宽：Awen / 事项顶栏一样宽', `${w1} vs ${w2}`);
check(await ev(`(()=>{const b=document.querySelector('#view .main-bar');return b.scrollWidth<=b.clientWidth})()`), '360 宽：顶栏没有挤出屏幕');
await shot('tabs-inplace-360');
// 电脑宽屏：左栏的“秘书 / 全部事项”也是原地切换，没有换页动画（全局不跳页）
await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
await setup('browser', '#/'); await sleep(1500);
await ev(`window.__vt=0; const _s=document.startViewTransition?.bind(document); if(_s) document.startViewTransition=(f)=>{window.__vt++;return _s(f)}; 1`);
await ev(`document.querySelector('a.side-home[href="#/tasks"]').click(); 1`); await sleep(900);
check(await hash() === '#/tasks', '宽屏：点左栏“全部事项”');
check(await ev('window.__vt') === 0, '宽屏：Awen ↔ 全部事项原地切换，没有换页动画', await ev('window.__vt'));
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description?.slice(0,200));
check(!errs.length, '没有脚本报错', JSON.stringify(errs));
console.log(`\n${ok} 通过，${bad} 失败`);
if (bad) console.log('失败：', fails);
try { cdp.close(); } catch {}
chrome.kill(); relay.kill(); try { mac.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
