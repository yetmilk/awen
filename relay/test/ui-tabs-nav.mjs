// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：秘书 / 事项两个主入口来回切换、从事项详情 / 设置返回、安卓返回键和浏览器返回走的历史记录。
// 切换主入口不往历史里加记录（返回键不会在秘书和事项之间来回跳）；事项上返回回秘书，秘书上返回退出 App；通知直接打开的事项返回到首页。
// 用户 12-18：返回 / 关闭只回上一级，不冒出上一个开过的事项；设置首页返回直接回首页（navplan.js）。
// 用法（在仓库根目录）：node relay/test/ui-tabs-nav.mjs relay
// 用法（在仓库根目录）：node relay/test/ui-settings.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'self_update', 'manage_claude_accounts'];
const agentMsgs = []; const replies = new Map(); let rq = 0;
const GB = 1024 ** 3;
const mkAgent = async (id, name, projs, extra = {}) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data); agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.t === 'sup_run') autoRound(a, m);
    else if (m.t === 'git' && m.op === 'info') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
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
/** 开一个事项（新流程：绑一个执行会话），再发几条执行会话的事件；返回 [事项 id, 执行会话 id] */
const newTask = async (title, evs = []) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await agentWait((m) => m.t === 'run', title);
  for (const e of evs) aev(mac, r.sessionId, e);
  await sleep(150); return [id, r.sessionId];
};
// 秘书先聊几句
csend({ t: 'sup_send', text: '帮我看看登录页改版进展' });
let s = await agentWait((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen');
await call(mac, s.roundId, 'post_message', { title: '登录页改版在等你定按钮颜色；支付对接缺测试密钥。' });
mac.send(JSON.stringify({ t: 'sup_done', roundId: s.roundId, ok: true, text: '' }));
const run = (text) => [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'in_progress', text }];
const [A, WA] = await newTask('登录页改版', run('首页样式改好了，在等你定按钮颜色。'));
const [B] = await newTask('支付对接', [...run('支付回调写好了，测试环境商户密钥还没有。'), { kind: 'report', status: 'blocked', text: '要测试环境的支付商户密钥' }, { kind: 'status', state: 'idle' }]);
const [Cc] = await newTask('日志清理', run('清理脚本在测试环境跑。'));
await newTask('推送提醒文案', [...run('推送文案'), { kind: 'report', status: 'done', goalDone: true, text: '推送文案改好了，已合并上线' }, { kind: 'status', state: 'idle' }]);
// 新流程的事项只有一个执行会话：其余工人是不归事项的普通会话
const mk = async (proj, text) => (await creply({ t: 'create_session', projectId: proj, text })).data.session.id;
const W = {};
W.run = WA;
W.ask = await mk('mac/game', '选登录方式');
W.done = await mk('mac/game', '修按钮颜色');
W.off = await mk('pc/site', '官网加登录入口');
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
/** 点事项列表里不是 C 的一件（后面要跳去 C）；停下的收着，先点开（quietlist.js） */
const openTask = async () => {
  const other = `.task-home .tline:not([href$="${st.tasks.C}"])`;
  await ev(`document.querySelector(${JSON.stringify(other)}) || document.querySelectorAll('.task-home .qt-fold[aria-expanded="false"]').forEach((b) => b.click()); 1`);
  await sleep(300);
  await ev(`document.querySelector(${JSON.stringify(other)})?.scrollIntoView({ block: 'center' }); 1`);
  return tap(other);
};

for (const kind of ['new', 'old', 'browser']) {
  console.log(`\n=== ${kind === 'old' ? '旧版 App 1.0' : kind === 'new' ? '新版 App' : '手机浏览器'} ===`);
  const app = kind !== 'browser';
  await setup(kind, '#/'); await sleep(1500);
  await at('sup', '打开首页');
  const len0 = await histLen();
  for (let i = 0; i < 2; i++) {
    await switchMain('事项'); await at('tasks', '点“事项”');
    check(await drawerClosed(), '进入事项后抽屉收起、无双标签');
    await switchMain('Awen'); await at('sup', '点“Awen”');
    check(await drawerClosed(), '进入 Awen 后抽屉收起、无双标签');
  }
  check(await histLen() === len0, '来回切 4 次：历史记录没变多', `${len0} → ${await histLen()}`);
  await switchMain('事项');
  if (app) {
    check(await appBack() === true, '事项上按返回键：App 不退出');
    await at('sup', '事项上按返回键');
    check(await appBack() === false, 'Awen 上按返回键：交给系统退出 App（不再跳回事项）');
  }
  // 事项 → 事项详情 → 一路返回（新流程的事项详情就是它的执行会话，没有单独的工人页可点）
  await setup(kind, '#/'); await sleep(1500);
  await switchMain('事项'); await openTask(); await at('task', '事项列表点一个事项');
  app ? await appBack() : await hBack(); await at('tasks', '事项详情返回');
  if (app) { await appBack(); await at('sup', '事项列表返回'); }
  // 事项详情左上返回，再切秘书，再返回不跳回事项
  await setup(kind, '#/'); await sleep(1500);
  await switchMain('事项'); await openTask(); await back(); await at('tasks', '事项详情左上返回');
  await switchMain('Awen'); await at('sup', '再点“Awen”');
  if (app) check(await appBack() === false && (await page()) === 'sup', 'Awen 上返回：退出 App，不跳回事项 / 事项详情');
  // 事项 → 设置 → 子页 → 返回
  await setup(kind, '#/'); await sleep(1500);
  await switchMain('事项');
  await tap('[data-action="main-more"]'); await tap('dialog[open] .sheet-item', '设置'); await sleep(800); await at('settings', '事项里“•••→设置”');
  await tap('#settings-page .sg-tap', '通知'); await sleep(800);
  check(await hash() === '#/settings/notify', '设置里点“通知”');
  app ? await appBack() : await hBack(); check(await hash() === '#/settings', '通知页返回：回设置首页', await hash());
  app ? await appBack() : await hBack(); await at('sup', '设置首页返回：直接回首页');
  // 秘书 → 设置 → 返回
  if (app) check(await appBack() === false, '首页再返回：退出 App，不再冒出设置 / 事项');
  await tap('[data-action="main-more"]'); await tap('dialog[open] .sheet-item', '设置'); await sleep(800);
  app ? await appBack() : await hBack(); await at('sup', 'Awen 里进设置再返回：回 Awen');
  // 事项 → 跳到另一个事项 → 返回：回首页，不冒出前一个；再从它进设置返回也回首页
  await setup(kind, '#/'); await sleep(1500);
  await switchMain('事项'); await openTask(); await at('task', '事项列表点一个事项');
  await ev(`go('#/t/' + ${JSON.stringify(encodeURIComponent(st.tasks.C))}); 1`); await sleep(1000);
  check(await hash() === '#/t/' + encodeURIComponent(st.tasks.C), '事项里跳到另一个事项', await hash());
  app ? await appBack() : await hBack(); await at('sup', '另一个事项返回：回首页，不冒出前一个事项');
  if (app) check(await appBack() === false, '首页再返回：退出 App，不冒出前一个事项 / 事项列表');
  await setup(kind, '#/'); await sleep(1500);
  await switchMain('事项'); await openTask();
  await ev(`go('#/t/' + ${JSON.stringify(encodeURIComponent(st.tasks.C))}); 1`); await sleep(1000);
  await back(); await at('sup', '另一个事项左上返回：回首页');
  await ev(`go('#/t/' + ${JSON.stringify(encodeURIComponent(st.tasks.C))}); 1`); await sleep(1000);
  await ev(`go('#/settings'); 1`); await sleep(1000); await at('settings', '事项里进设置');
  await ev(`go('#/settings/notify'); 1`); await sleep(800);
  await ev(`go('#/settings/security'); 1`); await sleep(800);
  await back(); check(await hash() === '#/settings', '设置里换了两个分类再返回：回设置首页', await hash());
  await back(); await at('sup', '设置首页左上返回：回首页，不冒出事项');
  // 通知直接打开事项：返回到首页
  await setup(kind, '#/t/' + encodeURIComponent(st.tasks.A)); await sleep(1500);
  await at('task', '通知直接打开事项');
  if (app) { await appBack(); await at('sup', '通知打开的事项按返回键：回首页'); check(await appBack() === false, '再按返回键：退出 App'); }
  else { await back(); await at('sup', '通知打开的事项左上返回：回首页'); }
}
await shot('tabs-nav');
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description?.slice(0,200));
check(!errs.length, '没有脚本报错', JSON.stringify(errs));
console.log(`\n${ok} 通过，${bad} 失败`);
if (bad) console.log('失败：', fails);
try { cdp.close(); } catch {}
chrome.kill(); relay.kill(); try { mac.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
