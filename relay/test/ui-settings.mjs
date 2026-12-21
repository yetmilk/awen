// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：设置改成分组列表 + 子页、记忆两个标签、App 更新和网页更新分开说、退出先确认，
// 以及交互稿「新版试用」里首页 / 事项 / 工人页的改动。每个改过的入口、按钮、返回都用手指真的点一下，看有没有反应、请求有没有发出。
// 旧版 App 1.0、新版 App、手机浏览器各走一遍。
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
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'self_update', 'manage_claude_accounts', 'claude_accounts', 'providers', 'projects', 'datadir', 'connect', 'sup_memory'];
const agentMsgs = []; const replies = new Map(); let rq = 0;
const GB = 1024 ** 3;
const mkAgent = async (id, name, projs, extra = {}) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data); agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.t === 'sup_run') autoRound(a, m);
    else if (m.t === 'datadir_status') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {
      dataDir: '/Users/me/Awen', worktreeDir: '/Users/me/Awen/wt', dataBytes: 10 * GB, worktreeBytes: 8 * GB,
      volumes: [{ path: '/', totalBytes: 500 * GB, freeBytes: 120 * GB }], runningWorkers: 0, canMigrate: true,
    } }));
    else if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'term_settings' ? undefined : {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: projs.map((p) => ({ id: p, name: ({game: '小游戏', awen: 'Awen', site: '公司官网'})[p] || p, path: `/Users/me/code/${p}`, isGit: true })), running: [], features: FEATURES, managed: 'launchd', ...extra }));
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
const mac = await mkAgent('mac', '家里Mac', ['game', 'awen'], { version: { commit: 'abc1234def', branch: 'main', dirty: false, originMain: 'fff9999', behind: 3, ahead: 0 } });
const pc = await mkAgent('pc', '公司PC', ['site'], { version: { commit: 'fff9999aaa', branch: 'main', dirty: false, originMain: 'fff9999', behind: 0 } });
mac.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_api', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map(id => ({ id, kind: 'text', efforts: ['low', 'high'] })) }] },
  { id: 'openai', label: 'OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', models: [{ id: 'gpt-6.2-sol', kind: 'text' }] }] },
] }));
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
/** 开一个事项（新流程：直接开执行会话），它的执行会话跑一轮后报告 report；返回 [事项 id, 执行会话 id] */
const newTask = async (title, report) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
  const id = c.data?.task?.id ?? c.task?.id;
  const sid = c.data?.task?.sessionIds?.[0];
  await agentWait((m) => m.t === 'run' && m.sessionId === sid, title);
  aev(mac, sid, { kind: 'status', state: 'running' });
  if (report) {
    aev(mac, sid, { kind: 'report', ...report });
    aev(mac, sid, { kind: 'status', state: 'idle' });
  }
  await sleep(150); return [id, sid];
};
// 秘书先聊几句
csend({ t: 'sup_send', text: '帮我看看登录页改版进展' });
let s = await agentWait((m) => m.t === 'sup_run' && m.role === 'secretary', 'Awen');
await call(mac, s.roundId, 'post_message', { title: '登录页改版在等你定按钮颜色；支付对接缺测试密钥。' });
mac.send(JSON.stringify({ t: 'sup_done', roundId: s.roundId, ok: true, text: '' }));
const [A] = await newTask('登录页改版', { status: 'needs_decision', text: '登录按钮用**蓝色**还是**黑色**？我建议黑色。', options: ['黑色（推荐）', '蓝色'] });
const [B] = await newTask('支付对接', { status: 'waiting', text: '支付回调写好了，测试环境商户密钥还没有。', waitingFor: '测试环境的支付商户密钥' });
const [Cc] = await newTask('日志清理'); // 一直在跑
const [Dd] = await newTask('推送提醒文案', { status: 'done', goalDone: true, text: '推送文案改好了，已合并上线' });
// 做完了你点关闭：进“已完成”
await creply({ t: 'task_status', taskId: Dd, status: 'closed' });
// 不归事项的工人（新流程的事项只有一个执行会话）
const mk = async (proj, text) => (await creply({ t: 'create_session', projectId: proj, text })).data.session.id;
const W = {};
W.run = await mk('mac/game', '改登录页样式');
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
  const ua = kind === 'desktop' ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36' : kind === 'browser' ? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' : 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 ErrandAndroid/0.1';
  await cmd('Emulation.setUserAgentOverride', { userAgent: ua });
  const stubs = `registerPush:()=>Promise.resolve({}),setPushToken:()=>Promise.resolve(),clearPushToken:()=>Promise.resolve(),getPushStatus:()=>Promise.resolve({hasToken:true,connected:true,notificationsAllowed:true,batteryUnrestricted:false}),openPushGuide:()=>Promise.resolve()`;
  const src = kind === 'desktop' ? `window.errandDesktop={isDesktopApp:true,settingsInfo:async()=>({machineId:'mac',mode:'agent',version:'1.2',autostart:true}),openSettings:async s=>window.opened=s,setAutostart:async b=>b,setBadge(){},notify(){}};`
    : kind === 'old' ? `window.ErrandAndroid=Object.freeze({isApp:true,platform:'android',version:'1.0',${stubs}});`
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

const categories = [['AI 模型','model'], ['AI 怎么干活','work'], ['记忆和规则','mem'], ['电脑','pcs'], ['项目','projects'], ['通知','notify'], ['登录与安全','security'], ['成员','members'], ['更新与反馈','version']];
const navigationOnly = process.argv.includes('--navigation');
if (navigationOnly) {
  const { checkSettings } = await import('./settings-navigation.mjs');
  // 模拟电脑暂不回传完成，跨手机、电脑两次进入页面检查同一轮。
  auto = false;
  // 日志清理的执行会话一直在跑：checkSettings 用它的 taskId 看“跟随默认”的那件
  const running = { taskId: Cc };
  await checkSettings({ categories, setup, cmd, ev, shot, tap, nav, check, hash, sleep, events, waitFor, running });
  check(!agentMsgs.some(m => m.t === 'stop'), '更改默认不打断在跑的会话');
}
for (const kind of navigationOnly ? [] : ['old', 'new', 'browser']) {
  console.log(`\n=== ${kind === 'old' ? '旧版 App 1.0' : kind === 'new' ? '新版 App' : '手机浏览器'} ===`);
  await setup(kind, '#/');
  
  await sleep(1500);
  // 入口：••• → 设置
  await tap('[data-action="main-more"]');
  check((await sheetText()).includes('设置') && !(await sheetText()).includes('Awen 记得的'), '更多菜单：只有“设置”，没有“Awen 记得的 / 长期记忆”', await sheetText());
  await tap('dialog[open] .sheet-item', '设置'); await sleep(900);
  check(await hash() === '#/settings', '点“设置”进设置首页');
  // 手机设置首页 12-19 起按常见 App 的分法归类（setmobile.js），入口和电脑端的分类不再一一对应
  const rows = [['模型账号', 'models'], ['AI 模型和分工', 'model'], ['模型用不了时换谁', 'swap'], ['我的规矩', 'memory'], ['AI 怎么干活', 'work'], ['电脑与额度', 'pcs'], ['项目', 'projects'], ['通知', 'notify'],
    ['我的账号', 'account'], ['远程终端和接入令牌', 'security'], ['跨账号协作', 'peer'], ['成员与申请', 'members'], ['版本与更新', 'version'], ['更新公告', 'notes'], ['反馈问题', 'feedback']].map(([label, sub]) => [label, '#/settings/' + sub]);
  for (const [t, h] of rows) {
    const r = await tap(`#settings-page a[href="${h}"]`); await sleep(800);
    check(r && !r.covered && r.h >= 44 && (await hash()) === h, `设置首页点“${t}”进 ${h}（高 ${r?.h|0}）`, await hash());
    await back();
    check(await hash() === '#/settings', `“${t}”页左上返回回到设置首页`, await hash());
  }
  // App 更新卡片：用浏览器下载
  if (kind === 'old') {
    let m = mark();
    const r = await tap('#settings-page .sg-alert a[data-apk-link]');
    await sleep(800);
    check(r && req(m, /\/apk$/), '设置首页顶上“用浏览器下载”：真的发出 /apk 请求');
    await setup(kind, '#/settings'); await sleep(1500);
    await tap('#settings-page .sg-alert [data-native-action="app-copy-link"]');
    check(/已复制|复制不了/.test(await ev(`document.querySelector('#toasts')?.innerText ?? ''`)), '“复制地址”有提示');
  }
  // 退出登录：先确认
  await tap('[data-action="logout-ask"]'); await sleep(400);
  check((await sheetText()).includes('退出登录？'), '退出登录：先弹确认', await sheetText());
  check(await ev(`(() => { const b = document.querySelector('dialog[open] .sheet-item.danger'); const cs = getComputedStyle(b); return cs.color !== cs.backgroundColor; })()`), '确认里的“退出”看得见（不是红底红字）');
  await cancelSheet();
  check(await ev(`!!localStorage.getItem('rc_token')`) && (await hash()) === '#/settings', '确认里点“取消”：没退出');
  // 模型和工作方式
  await nav('#/settings/ai');
  let m = mark();
  // 事项（执行会话）的默认模型：共用的选型号面板（选型号、改回默认的详细检查在 ui-modelpick.mjs）；这里只看能打开、点“默认”能关上
  await tap('[data-action="lead-model-pick"]'); await sleep(400);
  check((await sheetText()).includes('事项默认模型'), '事项默认模型：打开选型号面板', await sheetText());
  await tap('dialog[open] .mpc-raw[data-id=""]'); await sleep(500);
  check(!(await ev(`!!document.querySelector('dialog[open]')`)), '事项默认模型：点了“默认”面板关上');
  await nav('#/settings/work');
  m = mark(); await tap('#sup-review-now'); await sleep(500);
  check(wsSent(m, /review_run/), '“现在复盘一次”：发出 review_run');
  const lbl = await ev(`[...document.querySelectorAll('.sg-field')].map(l => l.getBoundingClientRect().width).every(w => w > 300)`);
  check(lbl, '模型页：标签在输入框上面，不竖排');
  // 项目页保存
  await nav('#/settings/projects');
  await tap('a.sg-row', '小游戏');
  await ev(`document.querySelector('#proj-form textarea').value = 'Unity 手游'; 1`);
  m = mark(); await tap('#proj-form .sg-save'); await sleep(900);
  check(wsSent(m, /"t":"set_project".*"desc":"Unity 手游"/), '项目页“保存”：发出 set_project（简介、分工、文件一起）');
  check(await hash() === '#/settings/projects', '保存后回到项目列表', await hash());
  check((await ev(`document.querySelector('#settings-page').innerText`)).includes('Unity 手游'), '项目列表摘要显示新简介');
  // 我的规矩：以前的“记得的偏好 / 背景笔记 / 学到的规矩”合成一页，旧地址都进这一页
  await nav('#/settings/prefs'); await sleep(700);
  check(await ev(`!!document.querySelector('#mem-text') && !document.querySelector('.sg-seg')`), '我的规矩：旧的“记得的偏好”地址进到我的规矩');
  check(!(await ev(`document.querySelector('#view').innerText`)).includes('App 推送设备'), '我的规矩页没混进“App 推送设备 / 安卓 App”卡片');
  await tap('#mem-rules [data-mr="raw"]'); await sleep(300); // 默认是一条一行（memrules.js），整篇文本框在“编辑原文”里
  await ev(`document.querySelector('#mem-text').value = '# 通用\\n- 改界面先给我看截图 ' + Date.now(); document.querySelector('#mem-text').oninput?.(); 1`);
  m = mark(); await tap('[data-action="mem-save"]'); await sleep(800);
  check(wsSent(m, /mem_set/), '我的规矩：保存发出 mem_set');
  // 我的账号：改密码
  await nav('#/settings/account');
  check(await ev(`document.querySelector('#pw-form').hidden`), '我的账号：改密码表单默认收着');
  await tap('#settings-page .sg-btnrow', '改密码'); await sleep(300);
  check(!(await ev(`document.querySelector('#pw-form').hidden`)), '点“改密码”展开表单');
  // 终端和令牌
  await nav('#/settings/security');
  m = mark(); await tap('[data-term-switch]'); await sleep(600);
  check(wsSent(m, /term_settings.*"enabled":false/), '终端总开关：点了发出 term_settings');
  await tap('[data-term-switch]'); await sleep(600);
  await tap('[data-action="legacy-token"]'); await sleep(400);
  check((await sheetText()).includes('停用旧版共享令牌'), '停用旧版令牌：先弹确认');
  await cancelSheet();
  await tap('#settings-page .sg-tap', '给一台电脑生成令牌'); await sleep(700);
  check(await hash() === '#/settings/add/token', '“给一台电脑生成令牌”直达手动生成表单');
  await ev(`document.querySelector('#m-id').value='office-laptop'; document.querySelector('#m-name').value='公司笔记本'; 1`);
  m = mark(); await tap('#add-machine-form [type=submit]'); await sleep(1200);
  check(req(m, /\/api\/machines$/) && (await ev(`document.querySelector('#view').innerText`)).includes('接入配置'), '添加电脑：生成令牌，显示接入配置');
  await tap('[data-action="dismiss-new"]'); await sleep(700);
  check((await hash()) !== '#/settings/add/token', '“我已保存”后离开添加页', await hash());
  // 成员
  await nav('#/settings/members');
  m = mark(); await tap('[data-action="invite"]'); await sleep(800);
  check(req(m, /\/api\/admin\/invites/) && await ev(`!!document.querySelector('pre.cfg')`), '邀请成员：生成邀请链接');
  // 电脑页
  await nav('#/settings/m/mac');
  {
    const t = await ev(`document.querySelector('#settings-page').innerText`);
    check(/资源由系统自动管理/.test(t) && !/重活|先不开新工人/.test(t), '电脑页内存一行：显示真实内存，资源由系统自动管理（没有“最多 N 个 / 低于 xGB”）', t.slice(0, 400));
  }
  await tap('.sg-related a', '模型账号和额度');
  await tap('#settings-page .sg-btnrow', '管理'); await sleep(500);
  check((await sheetText()).includes('默认'), '电脑页 Claude 账号“管理”弹出操作');
  await cancelSheet();
  m = mark(); await tap('#settings-page .sg-btnrow', '额度用了多少'); await sleep(500);
  check(await sheetOpen(), '“额度用了多少”弹出额度');
  await cancelSheet();
  // 通知
  await nav('#/settings/notify');
  if (kind !== 'browser') {
    check(await ev(`!!document.querySelector('[data-native-switch="app-push"]')`) && !(await ev(`document.querySelector('#view').innerText`)).includes('ntfy'), '通知页（App 里）：只显示 App 推送，没有 ntfy / 网页推送');
    await tap('.sg-switch'); await sleep(400);
    check((await sheetText()).includes('关掉 App 推送'), '关 App 推送：先确认');
    await cancelSheet();
    m = mark(); await tap('[data-action="test-push"]'); await sleep(700);
    check(req(m, /\/api\/push\/test/), '“发一条试试”：发出测试通知请求');
  } else {
    check((await ev(`document.querySelector('#view').innerText`)).includes('ntfy'), '通知页（浏览器）：有网页推送和 ntfy');
  }
  // 版本
  await nav('#/settings/version');
  const vt = await ev(`document.querySelector('#view').innerText`);
  check(kind === 'browser' ? vt.includes('网页') : vt.includes('手机 App 更新') && vt.includes('App 不变'), '版本页：手机 App 和网页分开说', vt.slice(0, 200));
  // 首页 / 事项 / 工人
  await nav('#/');
  await tap('.composer-row .sup-proj'); await sleep(400);
  check(await sheetOpen(), '输入框行内“项目”胶囊：弹出选项目'); await cancelSheet();
  await tap('.composer-row .sup-model'); await sleep(400);
  check(await sheetOpen(), '输入框行内“模型”胶囊：弹出选模型'); await cancelSheet();
  check(await ev(`!!document.querySelector('.cur-mchip')`), '首页“当前电脑”保持原样（用户批注）');
  await nav('#/tasks');
  await tap('.all-sess'); await sleep(700);
  check(await hash() === '#/w', '事项页“全部会话”按钮'); await back();
  await tap('.tclosed'); await sleep(400);
  check(await ev(`!!document.querySelector('.tlines.closed')`), '“已完成”按钮展开');
  const tasksText = await ev(`document.querySelector('#view').innerText`);
  check(!tasksText.includes('**'), '事项列表：没有 ** 星号');
  // 新流程的事项打开就是它的执行会话页：在等你的问题固定在底部
  await nav(`#/t/${st.tasks.A}`);
  await waitFor(`!!document.querySelector('#pending-box [data-dcard]')`);
  await shot('j-task-top');
  check(!(await ev(`!!document.querySelector('.task-title')`)), '事项页：去掉大标题');
  check(await ev(`(() => { const b = document.querySelector('#pending-box [data-dcard]')?.getBoundingClientRect(); return !!b && b.top < innerHeight && b.bottom > 0; })()`), '事项页：在等你的问题在屏幕里');
  await nav(`#/s/${st.W.ask}`); await waitFor(`!!document.querySelector('[data-action="pending-dismiss"]')`);
  check((await ev(`document.querySelector('#s-pill').innerText`)).includes('等你决定'), '工人页顶栏写“等你决定”', await ev(`document.querySelector('#s-pill')?.innerText`));
  check(!(await ev(`document.querySelector('#s-title').innerText`)).includes('errand/'), '工人页副标题不显示分支名');
  check(!(await ev(`(() => { const a = document.querySelector('#s-task'); return a && a.getClientRects().length > 0; })()`)), '工人页窄屏没有第二个“回到事项”');
  const smenu = await tap('[data-action="session-menu"]'); await sleep(400);
  check((await sheetText()).includes('分支'), '工人页“⋯”里有分支（点了复制）', await sheetText());
  await cancelSheet();
  const dm = await ev(`(() => { const b = document.querySelector('[data-action="pending-dismiss"]').getBoundingClientRect(); return b.height; })()`);
  check(dm >= 40, `“不用管了”点击区够大（高 ${dm|0}）`);
  await back();
  check(!(await hash()).startsWith('#/s/'), '工人页左上返回离开工人页', await hash());
  // 退出登录真的退
  await nav('#/settings');
  await tap('[data-action="logout-ask"]'); await sleep(400);
  await tap('dialog[open] .sheet-item.danger'); await sleep(900);
  check(!(await ev(`localStorage.getItem('rc_token')`)) && await ev(`!!document.querySelector('#login-form, form input[type=password]')`), '确认“退出”：退出到登录页');
  
  if (kind === 'old') { await nav('#/settings'); await sleep(1200); await shot('settings-main'); }
}
const errs = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description?.slice(0,200));
check(!errs.length, '没有脚本报错', JSON.stringify(errs));


console.log(`\n${ok} 通过，${bad} 失败`, fails);
try { cdp.close(); relay.kill(); chrome.kill(); mac.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
