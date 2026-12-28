// 真浏览器检查（本机 Chrome，无头）：电脑上事项全屏 ⇄ 分屏来回切（splitview.js）、所有换页不横移（navanim.js navFlat）；手机层级转场照旧。
// 临时 relay + 临时数据 + 假电脑端，不碰真实数据。截图 out/splitfull-*.png；RECORD=1 录屏 out/splitfull.mp4（要 ffmpeg）。
// 用法（在仓库根目录）：node relay/test/ui-splitfull.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
fs.mkdirSync('out', { recursive: true });

const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: FEATURES }));
await sleep(300);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = []; const frames = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Page.screencastFrame') { frames.push({ t: m.params.metadata.timestamp, d: m.params.data }); cmd('Page.screencastFrameAck', { sessionId: m.params.sessionId }); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr)) return true; await sleep(80); } return false; };
// 分栏里那份的 document
const F = `document.querySelector('#tpanel iframe').contentDocument`;
const FW = `document.querySelector('#tpanel iframe').contentWindow`;

// 每一帧看：有没有带横移的动画（含 View Transition 的整页截图层）、左栏 / 主区 / 分栏的左边缘有没有滑
const SPY = `(() => { if (window.__watch) return 1;
  window.__watch = (ms) => new Promise((done) => { const bad = new Set(), lefts = new Set(); const t0 = performance.now();
    const f = () => {
      for (const a of document.getAnimations()) for (const k of a.effect?.getKeyframes?.() ?? [])
        if (/translate(X|3d)?\\(\\s*-?[1-9.]/.test(k.transform ?? '') && !/translateY/.test(k.transform)) bad.add((a.effect.pseudoElement || a.effect.target?.id || a.effect.target?.className) + ' ' + k.transform);
      if (document.documentElement.dataset.nav) bad.add('data-nav=' + document.documentElement.dataset.nav);
      lefts.add(['side', 'view'].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().left)).join('/'));
      if (performance.now() - t0 < ms) requestAnimationFrame(f); else done(JSON.stringify({ bad: [...bad], lefts: [...lefts] })); }; f(); });
  return 1; })()`;
/** 做一个动作，看 450ms 里有没有横向位移 */
const still = async (name, act, want) => {
  await js(SPY);
  const p = js('window.__watch(450)');
  await js(`${act}; 1`);
  const r = JSON.parse((await p) || '{"bad":["页面重新加载了"],"lefts":[]}');
  const there = await until(want);
  check(there && !r.bad.length && r.lefts.length === 1, `不滑：${name}`, JSON.stringify({ ...r, there, h: await js('location.hash') }));
};
const side = (href) => `document.querySelector('#side a[href="${href}"]').click()`;
const at = (h) => `(location.hash || '#/') === '${h}'`;
// 时间线视野里第一条完整露出的消息编号和它离顶的距离
const seen = (D) => js(`(() => { const D = ${D}; const tl = D.querySelector('#timeline'); if (!tl) return null; const t = tl.getBoundingClientRect().top; const m = [...tl.querySelectorAll('.msg[data-seq]')].find((x) => x.getBoundingClientRect().top >= t); return m ? JSON.stringify({ seq: +m.dataset.seq, y: Math.round(m.getBoundingClientRect().top - t), bottom: tl.scrollHeight - tl.scrollTop - tl.clientHeight < 5 }) : null; })()`).then((x) => JSON.parse(x ?? 'null'));
const type = (D, text) => js(`(() => { const m = ${D}.querySelector('#msg'); m.value = ${JSON.stringify(text)}; m.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const val = (D) => js(`${D}.querySelector('#msg')?.value`);
const near = (a, b) => !!a && !!b && a.seq === b.seq && Math.abs(a.y - b.y) <= 3;
const SPLIT = `document.querySelector('#view .calm-split').click()`;
const FULL = `document.querySelector('#tpanel [data-tp="full"]').click()`;

try {
  fs.mkdirSync('out', { recursive: true });
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
    const t = c.data?.task ?? c.task;
    await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], `${title} 执行会话开始`);
    return [t.id, t.sessionIds[0]];
  };
  const [A, W1] = await mkTask('官网改版');
  const [B, W2] = await mkTask('订单系统对账');
  for (let i = 1; i <= 40; i++) ev(W1, { kind: 'text', text: `第 ${i} 条。` + '首页的导航栏、按钮和卡片都按新的样式改了一遍，正在逐页核对。'.repeat(1 + (i % 5)) });
  ev(W1, { kind: 'status', state: 'idle' });
  ev(W2, { kind: 'text', text: '对账脚本跑完了' });
  ev(W2, { kind: 'status', state: 'idle' });
  for (let i = 1; i <= 25; i++) { csend({ t: 'sup_send', text: `聊天第 ${i} 句：` + '看看官网改版和订单系统现在各走到哪一步了，有没有要我拍板的。'.repeat(1 + (i % 4)) }); await sleep(30); }
  await sleep(500);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await until(`!!document.querySelector('#side .qt-side')`);
  await js(`[...document.querySelectorAll('#side .qt-side[aria-expanded="false"]')].forEach((b) => b.click()); 1`); // 停下的事项收在项目下面，先点开（quietlist.js）
  check(await until(`!!document.querySelector('#sup-chat #msg') && document.querySelectorAll('#side .side-t').length >= 2`), '电脑：Awen 聊天和左栏事项都在');
  await sleep(800);
  if (process.env.RECORD) await cmd('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });

  // 1. 事项和别的功能互切（点左栏）、浏览器后退 / 前进
  const onTask = (id) => `(${at('#/t/' + id)} || ${at('#/s/' + { [A]: W1, [B]: W2 }[id])}) && !!document.querySelector('#view #timeline .msg') && !document.querySelector('#view #sup-chat')`;
  for (const [name, h] of [['待你处理', '#/needs'], ['待办', '#/todo'], ['收件箱', '#/inbox'], ['设置', '#/settings'], ['全部事项', '#/tasks'], ['Awen 聊天', '#/']]) {
    await still(`${name} → 事项`, side('#/t/' + A), onTask(A));
    await still(`事项 → ${name}`, (await js(`!!document.querySelector('#side a[href="${h}"]')`)) ? side(h) : `go('${h}')`, at(h));
    await still(`${name} 浏览器后退`, 'history.back()', `!(${at(h)}) || history.state?.n === 0`);
    await js(`go('${h}'); 1`); await until(at(h));
  }
  await still('Awen 聊天 → 事项', side('#/t/' + A), onTask(A));
  await still('浏览器后退：事项 → Awen', 'history.back()', at('#/'));
  await still('浏览器前进：Awen → 事项', 'history.forward()', onTask(A));
  await still('事项 → 另一个事项', side('#/t/' + B), onTask(B));
  await still('事项 → 设置子页', `go('#/settings/notify')`, at('#/settings/notify'));
  await still('设置子页 → 上一级', 'history.back()', at('#/settings'));
  await still('设置 → 事项', side('#/t/' + A), onTask(A));

  // 2. 全屏 ⇄ 分屏
  await sleep(300);
  await js(`document.querySelector('#timeline').scrollTop = 900; 1`);
  await sleep(200);
  await type('document', '还没发的一句');
  await js(`AwenQuote.pending().set('${W1}', { seq: 3, role: 'worker', text: '引用的那条' }); S.attach['${W1}'] = [{ id: 1, name: '草图.pdf', kind: 'other', status: 'done', result: { path: '/tmp/x' } }]; 1`);
  const s0 = await seen('document');
  await shot('out/splitfull-1-full.png');
  const xSplit = await js(`document.querySelector('#view .calm-split').getBoundingClientRect().right`);
  const split = `document.body.classList.contains('has-panel') && !!document.querySelector('#view #sup-chat') && !!${F}?.querySelector('#timeline .msg')`;
  await still('全屏 → 分屏', SPLIT, split);
  await sleep(500);
  check(near(s0, await seen(F)), '进分屏：还停在刚才看的那条消息', JSON.stringify([s0, await seen(F)]));
  check((await val(F)) === '还没发的一句', '进分屏：没发的字还在', await val(F));
  check(await js(`${F}.querySelector('.qbar')?.innerText.includes('引用的那条') && ${F}.querySelectorAll('#att-tray .att').length === 1`), '进分屏：引用和附件还在');
  const b = JSON.parse(await js(`(() => { const r = document.querySelector('#tpanel [data-tp="full"]').getBoundingClientRect(); return JSON.stringify({ t: document.querySelector('#tpanel [data-tp="full"]').innerText.trim(), right: r.right, y: r.top, h: r.height }); })()`));
  check(b.t === '切回全屏' && b.h > 20 && b.y < 60 && Math.abs(b.right - xSplit) < 120, '分屏右上角有「切回全屏」，和「并排对照」在同一块位置', JSON.stringify({ b, xSplit }));
  await shot('out/splitfull-2-split.png');

  await js(`${F}.querySelector('#timeline').scrollTop += 700; 1`);
  await sleep(200);
  await type(F, '在分屏里接着写');
  const s1 = await seen(F);
  await still('分屏 → 全屏', FULL, onTask(A) + ` && !document.body.classList.contains('has-panel')`);
  await sleep(300);
  check(near(s1, await seen('document')) && s1.seq !== s0.seq, '切回全屏：还是这个事项，停在分屏里看的那条', JSON.stringify([s1, await seen('document')]));
  check((await val('document')) === '在分屏里接着写', '切回全屏：分屏里改过的字还在', await val('document'));
  check(await js(`document.querySelector('.qbar')?.innerText.includes('引用的那条') && document.querySelectorAll('#att-tray .att').length === 1`), '切回全屏：引用和附件还在');
  await shot('out/splitfull-3-full-again.png');

  // 再来两圈（分栏里那份这时已经开着，走的是另一条路）
  const len = await js('history.length');
  for (let i = 0; i < 2; i++) {
    await js(`document.querySelector('#timeline').scrollTop -= 350; 1`); await sleep(150);
    await type('document', `第 ${i} 圈`);
    const x = await seen('document');
    await still(`第 ${i + 2} 次进分屏`, SPLIT, split);
    await sleep(300);
    check(near(x, await seen(F)) && (await val(F)) === `第 ${i} 圈`, `第 ${i + 2} 次进分屏：位置和字都接着`, JSON.stringify([x, await seen(F), await val(F)]));
    await still(`第 ${i + 2} 次切回全屏`, FULL, onTask(A));
    await sleep(300);
    check(near(x, await seen('document')) && (await val('document')) === `第 ${i} 圈`, `第 ${i + 2} 次切回全屏：位置和字都接着`, JSON.stringify([x, await seen('document')]));
  }
  check((await js('history.length')) <= len + 1, '来回切不叠历史', `${len} → ${await js('history.length')}`);

  // 浏览器后退 / 前进进出分屏
  await js(`${SPLIT}; 1`); await until(split); await sleep(300);
  await type(F, '后退也不能丢');
  const s2 = await seen(F);
  await still('分屏里浏览器后退：回这个事项的全屏', 'history.back()', onTask(A));
  await sleep(300);
  check((await val('document')) === '后退也不能丢' && near(s2, await seen('document')), '后退出分屏：字和位置都在', JSON.stringify([s2, await seen('document'), await val('document')]));
  await still('浏览器前进：又到分屏', 'history.forward()', split);
  // 分屏里换事项，再全屏：是换过去的那件
  await js(`document.querySelector('#side a.side-t[href="#/t/${B}"]').click(); 1`);
  await until(`location.hash.startsWith('#/~') && location.hash.includes('${B}')`); await sleep(500);
  await still('分屏里换了事项再切回全屏', FULL, onTask(B));
  // ×：从全屏切进来的，关掉直接回 Awen 聊天（不是回全屏）
  await js(`${SPLIT}; 1`); await until(split); await sleep(300);
  await still('分屏点 ×：回 Awen 聊天', `document.querySelector('#tpanel .tp-top [data-tp="close"]:last-child').click()`, `${at('#/')} && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #sup-chat')`);
  // 关闭 / 退出：不管从哪进的分屏、怎么关，都回 Awen 聊天全宽，聊天的位置和草稿还在
  const chatOnly = `${at('#/')} && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #sup-chat #timeline .msg') && !document.querySelector('#view .calm-split')`;
  await until(chatOnly);
  await type('document', 'Awen 聊天草稿');
  await js(`document.querySelector('#timeline').scrollTop = 400; 1`); await sleep(300);
  let c0 = await seen('document');
  const X = `document.querySelector('#tpanel .tp-top [data-tp="close"]:last-child').click()`;
  const ESC = (W) => `${W}.document.activeElement?.blur(); ${W}.document.dispatchEvent(new (${W}.KeyboardEvent)('keydown', { key: 'Escape', bubbles: true }))`;
  // 每一趟和这一趟开始前比（滚动按整像素取整，一趟最多差 1px）
  for (const [name, act] of [['×', X], ['Esc（焦点在左边）', ESC('window')], ['Esc（焦点在事项里）', ESC(FW)], ['分屏里换过事项再 ×', X]]) {
    c0 = await seen('document');
    await js(`${side('#/t/' + A)}; 1`); await until(onTask(A)); await sleep(300);
    await js(`${SPLIT}; 1`); await until(split); await sleep(400);
    if (name.includes('换过')) { await js(`document.querySelector('#side a.side-t[href="#/t/${B}"]').click(); 1`); await until(`location.hash.includes('${B}')`); await sleep(400); }
    check(near(c0, await seen('document')) && (await val('document')) === 'Awen 聊天草稿', `${name}：分屏左边的聊天还停在原处、草稿在`, JSON.stringify([c0, await seen('document'), await val('document')]));
    await still(`${name}：回 Awen 聊天全宽，不是事项全屏`, act, chatOnly);
    await sleep(400);
    check((await js(chatOnly)) && near(c0, await seen('document')) && (await val('document')) === 'Awen 聊天草稿', `${name}：聊天的位置和草稿都在`, JSON.stringify([c0, await seen('document'), await val('document')]));
  }
  await shot('out/splitfull-4-chat.png');
  c0 = await seen('document');
  await js(`${side('#/t/' + A)}; 1`); await until(onTask(A));
  await js(`${SPLIT}; 1`); await until(split); await sleep(300); await js(`${FULL}; 1`); await until(onTask(A));
  await still('分屏切回全屏后点「退出」', `document.querySelector('#view .calm-exit').click()`, chatOnly);
  await sleep(300);
  check(near(c0, await seen('document')) && (await val('document')) === 'Awen 聊天草稿', '退出后：聊天的位置和草稿都在', JSON.stringify([c0, await seen('document')]));
  await js(`${side('#/t/' + A)}; 1`); await until(onTask(A));
  await js(`${SPLIT}; 1`); await until(split);
  const names = await js(`JSON.stringify([...document.querySelectorAll('#tpanel .tp-top button')].filter((b) => b.offsetParent).map((b) => b.title))`);
  check(JSON.parse(names).filter((x) => /关闭/.test(x)).length === 1 && !(await js(`!!document.querySelector('#view .calm-exit') || !!${F}.querySelector('.calm-exit')`)), '分屏时只有一个关闭按钮，和「切回全屏」提示不同', names);
  // 刷新着的分屏（第一条历史）也能切回全屏，返回回 Awen
  await js(`history.replaceState(null, '', '#/~/t/${A}'); location.reload(); 1`);
  await sleep(1500); await until(split, 8000);
  await still('刷新后的分屏切回全屏', FULL, onTask(A));
  await still('再后退：回 Awen', 'history.back()', at('#/'));
  // 首次开分屏、里面还没加载完就切走：不卡住
  for (const [name, act, want] of [['切回全屏', FULL, onTask(B)], ['×', X, chatOnly]]) for (const wait of [0, 30, 80, 150, 250]) {
    await js(`history.replaceState(null, '', '#/t/${B}'); location.reload(); 1`); await sleep(1200); await until(onTask(B), 8000);
    await js(`${SPLIT}; new Promise((r) => setTimeout(() => { ${act}; r(1); }, ${wait}))`);
    check(await until(want), `分屏刚打开 ${wait}ms 就点「${name}」：照常`, await js('location.hash'));
  }
  // 引用在分屏里取消了，过后再开全屏不会又冒出来
  await js(`go('#/t/${A}'); 1`); await until(onTask(A));
  await js(`AwenQuote.pending().set('${W1}', { seq: 3, role: 'worker', text: '旧引用' }); 1`);
  await js(`${SPLIT}; 1`); await until(split); await until(`!!${F}.querySelector('[data-qbar-x]')`);
  await js(`${F}.querySelector('[data-qbar-x]').click(); 1`); await js(`${X}; 1`); await until(chatOnly);
  await js(`go('#/t/${A}'); 1`); await until(onTask(A)); await sleep(300);
  check(!(await js(`!!document.querySelector('.qbar')`)), '分屏里取消的引用不会又冒出来');
  // 分屏里发出去、切到全屏后才知道没发成：提示和文字在全屏这边
  await js(`${SPLIT}; 1`); await until(split); await sleep(300);
  await js(`${FW}.request = () => new Promise((_, no) => setTimeout(() => no(new Error('测试断线')), 1200)); 1`);
  await type(F, '没发成的'); await js(`${F}.querySelector('#send-btn').click(); 1`); await sleep(100);
  await js(`${FULL}; 1`); await until(onTask(A));
  check(await until(`document.querySelector('#msg').value === '没发成的' && !!document.querySelector('#view .queue-failed')`), '分屏里发失败、已切到全屏：文字放回全屏的输入框，气泡也在', await val('document'));
  await js(`document.querySelector('#view .queue-failed [data-action="queue-drop"]').click(); 1`);
  await type('document', ''); await js(`location.reload(); 1`); await sleep(1500); await until(onTask(A), 8000);
  // 分屏里点“刷新”：没发的字还在，切回全屏也还在
  await js(`go('#/~/t/${A}'); 1`); await until(split); await sleep(400);
  await type(F, '刷新前没发的'); await js(`setTimeout(reloadKeepingPlace); 1`);
  await sleep(1500); await until(split, 8000); await sleep(400);
  check((await val(F)) === '刷新前没发的', '分屏里刷新：没发的字还在', await val(F));
  await js(`${FULL}; 1`); await until(onTask(A)); await sleep(300);
  check((await val('document')) === '刷新前没发的', '刷新后切回全屏：字也在', await val('document'));
  await js(`go('#/'); 1`); await until(at('#/'));
  // 发出去以后字不会又冒出来
  await js(`go('#/~/t/${A}'); 1`); await until(split); await sleep(400);
  await js(`S.attach['${W1}'] = []; ${FW}.AwenSplit.refresh(); 1`);
  await type(F, '发出去的'); await js(`${F}.querySelector('#send-btn').click(); 1`); await sleep(600);
  await js(`${FULL}; 1`); await until(onTask(A)); await sleep(300);
  check(!(await val('document')), '分屏里发出去的，切回全屏输入框是空的', await val('document'));

  // 分屏时把窗口拉窄：换成整页，还停在原处
  await js(`${SPLIT}; 1`); await until(split); await sleep(400);
  await js(`${F}.querySelector('#timeline').scrollTop = 1200; 1`); await sleep(200);
  const s3 = await seen(F);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 900, height: 860, deviceScaleFactor: 1, mobile: false });
  await until(onTask(A)); await sleep(500);
  check(near(s3, await seen('document')), '分屏时窗口拉窄：换成整页，位置还在', JSON.stringify([s3, await seen('document')]));
  // 电脑上窗口拉窄（<1100，鼠标）
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  if (await js('ENTER_SENDS')) await still('电脑窗口拉窄：事项 → 待办', `go('#/todo')`, at('#/todo'));
  if (process.env.RECORD) await cmd('Page.stopScreencast');

  // 3. 手机 390：进出事项照旧有层级转场，没有分屏按钮
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await js(`window.__v = []; const o = document.startViewTransition.bind(document); document.startViewTransition = (cb) => { __v.push(document.documentElement.dataset.nav); return o(cb); }; 1`);
  await js(`go('#/t/${A}'); 1`); await until(onTask(A)); await sleep(500);
  check((await js('__v.join()')) === 'forward', '手机：进事项照旧推入', await js('__v.join()'));
  check(await js(`!document.querySelector('.calm-split')?.offsetParent && !document.querySelector('.tp-full')?.offsetParent`), '手机：没有分屏 / 全屏按钮');
  await shot('out/splitfull-phone.png');
  await js(`document.querySelector('#view .bar .back').click(); 1`); await until(at('#/')); await sleep(500);
  check((await js('__v.join()')) === 'forward,back', '手机：返回照旧推出', await js('__v.join()'));
  check(!errors.length, '没有脚本报错', errors.join('\n'));
} catch (e) {
  bad++; console.log('✘ 出错', e);
} finally {
  if (process.env.RECORD && frames.length > 2) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitfull-frames-'));
    let list = '';
    frames.forEach((f, i) => { fs.writeFileSync(path.join(dir, `${i}.jpg`), Buffer.from(f.d, 'base64')); const next = frames[i + 1]; list += `file '${dir}/${i}.jpg'\nduration ${next ? Math.min(1, Math.max(0.001, next.t - f.t)).toFixed(3) : 0.5}\n`; });
    fs.writeFileSync(path.join(dir, 'list.txt'), list);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'scale=1280:-2,fps=30', '-pix_fmt', 'yuv420p', 'out/splitfull.mp4']);
    console.log(r.status === 0 ? `录屏 out/splitfull.mp4（${frames.length} 帧）` : 'ffmpeg 失败 ' + r.stderr);
  }
  console.log(`\n${ok} 通过，${bad} 失败`);
  try { cdp.close(); } catch {}
  chrome.kill(); relay.kill(); try { a.close(); client.close(); } catch {}
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
}
