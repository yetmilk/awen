// 真浏览器检查（本机 Chrome，无头）：电脑上「并排对照」时事项和工人在右侧分栏打开，主区不换页（public/panel.js）。
// 2026-12-22 方案 A：点事项 / 推送 / 刷新默认在主区整页打开，只有点了「并排对照」（go('#/~/t/<id>')）才开分栏。
// - 秘书聊天里写了草稿、滚动过：并排对照 → 地址 #/~/t/<id>，右侧分栏打开事项，主区还是原来那个节点，草稿、滚动都在
// - 新流程的事项就是它的执行会话：分栏里打开的是那个会话页；分栏里跳到别的会话外面地址跟着变
// - 后退回到上一个标签；关闭（× / Esc）回到只有主区，草稿还在；推送地址（errandOpenUrl）也是开分栏
// - 刷新时地址就是事项页 / 事项的工人：直接在分栏里开
// - 分栏里那份：没有左栏、横幅，事项 / 会话页没有“返回”和“回到事项”
// - 手机宽度：照旧整页打开（不开分栏）；电脑上开着分栏时窗口变窄，换成整页
// 截图写到 out/panel-*.png
// 用法（在仓库根目录）：node relay/test/ui-panel.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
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
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr)) return true; await sleep(80); } return false; };
// 分栏里那份的 document
const F = `document.querySelector('#tpanel iframe').contentDocument`;
const FW = `document.querySelector('#tpanel iframe').contentWindow`;

try {
  await cmd('Runtime.enable');
  // 新流程：事项绑一个执行会话（W1）；W2 是另一件事项的执行会话
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
    const t = c.data?.task ?? c.task;
    await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], `${title} 执行会话开始`);
    return [t.id, t.sessionIds[0]];
  };
  const [A, W1] = await mkTask('做登录页');
  const [, W2] = await mkTask('修按钮颜色');
  const loose = (await creply({ t: 'create_session', projectId: 'mac/game', text: '不属于事项的会话' })).data.session.id;
  await sleep(200);
  ev(W1, { kind: 'status', state: 'running' });
  ev(W1, { kind: 'text', text: '正在改登录页的输入框' });
  ev(W2, { kind: 'text', text: '按钮颜色改好了' });
  ev(W2, { kind: 'status', state: 'idle' });
  await sleep(300);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#sup-chat #msg') && !!document.querySelector('#side .side-t')`), '电脑：Awen 聊天和左栏事项都在');
  // 草稿 + 给主区节点打个记号（之后看是不是同一个节点，没重画）
  await js(`(() => { const m = document.querySelector('#sup-chat #msg'); m.value = 'Awen 草稿'; m.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#sup-chat').__mark = 1; return 1; })()`);
  const sameMain = `(() => { const s = document.querySelector('#view #sup-chat'); return !!s && s.__mark === 1 && s.querySelector('#msg').value === 'Awen 草稿'; })()`;

  // 「并排对照」（事项页顶栏，homecalm.js）→ 分栏；它做的就是 go('#/~/t/<id>')。点左栏事项默认主区整页打开，见 ui-homecalm.mjs
  const n0 = await js('history.length');
  await js(`go('#/~/t/${A}'); 1`);
  check(await until(`location.hash === '#/~/t/${A}' && document.body.classList.contains('has-panel')`), '并排对照：地址 #/~/t/<id>，右侧分栏打开', await js('location.hash'));
  check(await until(`!!${F}?.querySelector('#timeline') && !!${F}.querySelector('#msg')`, 8000), '分栏里是事项的执行会话页', await js(`String(${F}?.querySelector('#view')?.innerHTML).slice(0, 200)`));
  check(await js(sameMain), '主区还是原来的秘书聊天（没重画），草稿还在');
  check((await js('history.length')) === n0 + 1, '开分栏只多一条历史');
  check(await js(`${F}.documentElement.classList.contains('embed') && getComputedStyle(${F}.querySelector('#side')).display === 'none' && ${F}.querySelector('.bar .back')?.offsetParent === null`), '分栏里那份：没有左栏，事项页没有“返回”');
  check(await js(`document.querySelector('#tpanel .tp-title').textContent === '做登录页'`), '分栏标题是事项名');
  check(await js(`document.querySelector('#side a.side-t[href="#/t/${A}"]').classList.contains('active')`), '左栏高亮这个事项');
  await shot('out/panel-desktop-task.png');

  // 分栏里面点链接（别的会话）：外面地址跟着变
  await js(`${FW}.go('#/s/${W2}'); 1`);
  check(await until(`location.hash === '#/~/s/${W2}'`), '分栏里面跳到工人：外面地址跟着变', await js('location.hash'));
  check((await js(`${FW}.history.length`)) >= 1 && (await js(`${FW}.location.hash`)) === `#/s/${W2}`, '里面那份也到了那个工人');
  // 分栏里新建会话（事项菜单“在这里开会话”）：留在分栏里
  await js(`${FW}.go('#/new'); 1`);
  check(await until(`location.hash === '#/~/new' && !!${F}.querySelector('#new-text') && !!document.querySelector('#view #sup-chat')`), '分栏里新建会话：表单在分栏里，主区不动', await js('location.hash'));
  await js('history.back(); 1');
  check(await until(`location.hash === '#/~/s/${W2}'`), '后退回到工人');
  // 分栏里面去不属于事项的页面（设置）：主区打开，分栏关掉
  await js(`${FW}.go('#/settings'); 1`);
  check(await until(`location.hash === '#/settings' && !document.body.classList.contains('has-panel')`), '分栏里去设置：主区打开设置，分栏关掉', await js('location.hash'));
  await js('history.back(); 1');
  check(await until(`location.hash === '#/' && !document.body.classList.contains('has-panel')`), '设置后退：回 Awen 首页，不再冒出之前开着的分栏（用户 12-18）', await js('location.hash'));
  check(await until(`!!document.querySelector('#view #sup-chat #msg') && document.querySelector('#view #sup-chat #msg').value === 'Awen 草稿'`), 'Awen 草稿还在（重画过也恢复）');
  await js(`document.querySelector('#sup-chat').__mark = 1; 1`);

  await js(`go('#/~/s/${W2}'); 1`); // 重新开分栏（并排对照），再测关闭
  check(await until(`location.hash === '#/~/s/${W2}' && document.body.classList.contains('has-panel')`), '再从 Awen 打开分栏', await js('location.hash'));
  // 关闭（×）
  await js(`document.querySelector('#tpanel [data-tp="close"].wide-only, #tpanel .tp-top [data-tp="close"]:last-child').click(); 1`);
  check(await until(`!document.body.classList.contains('has-panel') && !location.hash.includes('~')`), '点 × 关闭分栏', await js('location.hash'));
  check(await js(sameMain), '关掉后主区还是原来的 Awen 聊天，草稿还在');

  // 推送地址（errandOpenUrl）：2026-12-22 起和点事项一样，在主区整页打开
  await js(`errandOpenUrl('/#/t/${A}/ask'); 1`);
  check(await until(`location.hash.startsWith('#/t/${A}') && !document.body.classList.contains('has-panel')`), '推送地址：在主区整页打开事项', await js('location.hash'));
  await js(`go('#/~/t/${A}'); 1`);
  check(await until(`document.body.classList.contains('has-panel')`), '再并排对照打开分栏');
  // Esc 关闭（焦点不在输入框）
  await js(`document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  check(await until(`!document.body.classList.contains('has-panel')`), 'Esc 关闭分栏', await js(`JSON.stringify({ dlg: !!document.querySelector('dialog[open]'), ae: document.activeElement?.tagName, h: location.hash })`));

  // 不属于事项的会话：照旧整页打开
  await js(`go('#/s/${loose}'); 1`);
  check(await until(`location.hash === '#/s/${loose}' && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #timeline')`), '不属于事项的会话：照旧在主区打开');

  // 刷新：地址是事项 / 事项的工人
  await js(`history.replaceState(null, '', '#/t/${A}'); location.reload(); 1`);
  check(await until(`location.hash === '#/t/${A}' && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #timeline')`, 8000), '刷新时地址是事项页：主区整页打开（不自动开分栏）', await js('location.hash'));
  await js(`history.replaceState(null, '', '#/s/${W1}'); location.reload(); 1`);
  await sleep(1500);
  check(await until(`location.hash === '#/s/${W1}' && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #timeline')`, 10000), '刷新时地址是事项的工人：数据到了也不挪进分栏', await js('location.hash'));
  // 并排着刷新、再在第一页按返回：关分栏回 Awen
  await js(`history.replaceState(null, '', '#/~/s/${W1}'); location.reload(); 1`);
  check(await until(`document.body.classList.contains('has-panel')`, 10000), '并排着刷新：分栏还开着', await js('location.hash'));
  await js(`goBack(); 1`);
  check(await until(`!document.body.classList.contains('has-panel') && location.hash === '#/'`), '刷新后的第一页按返回：关掉分栏回 Awen', await js('location.hash'));

  // 窗口变窄：开着的分栏换成整页
  await js(`go('#/t/${A}'); 1`);
  await until(`document.body.classList.contains('has-panel')`);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  check(await until(`location.hash === '#/t/${A}' && !!document.querySelector('#view #timeline')`), '窗口变窄：分栏里的事项换成整页', await js('location.hash'));
  // 手机：照旧整页
  await js(`go('#/'); 1`);
  await until(`!!document.querySelector('#view #sup-chat')`);
  await js(`go('#/s/${W1}'); 1`);
  check(await until(`location.hash === '#/s/${W1}' && !document.body.classList.contains('has-panel') && !!document.querySelector('#view #timeline')`), '手机：工人会话照旧整页打开');
  await shot('out/panel-mobile-session.png');
  // 只丢掉这个会话的首屏请求，其他消息保持畅通。第二次仍须从头取历史。
  await js(`window.realSend = wsSend; window.attempts = [];
    wsSend = m => {
      if (m.t === 'subscribe' && m.sessionId === '${W2}') {
        attempts.push(m.afterSeq);
        if (attempts.length === 1) return true;
      }
      return realSend(m);
    };
    go('#/s/${W2}'); 1`);
  check(await until(`!!document.querySelector('#timeline .tl-loading')`), '手机：首屏请求丢失时保留加载提示');
  check(await until(`document.querySelector('#timeline')?.textContent.includes('按钮颜色改好了')`, 8500), '手机：自动重试取回历史');
  check(await js(`attempts.join() === '0,0' && !document.querySelector('#timeline .tl-loading')`), '手机：只补发一次首屏请求');
  // 模拟重启：旧连接上历史未到就断开，重连后应直接取回首屏。
  await js(`attempts = []; S.events.delete('${W2}'); render(); S.ws.close(); 1`);
  check(await until(`attempts.join() === '0,0' && document.querySelector('#timeline')?.textContent.includes('按钮颜色改好了')`, 4000), '手机：断线重连后立即补回历史');
  await js(`S.events.delete('${W2}'); attempts = [];
    wsSend = m => {
      if (m.t !== 'subscribe' || m.sessionId !== '${W2}') return realSend(m);
      attempts.push(m.afterSeq);
      return attempts.length <= 2 || realSend(m);
    };
    render(); document.querySelector('#msg').value = '未发的草稿'; 1`);
  check(await until(`!!document.querySelector('#timeline .tl-loading button')`, 13500), '手机：连续超时显示手动重试');
  await js(`document.querySelector('#timeline .tl-loading button')?.click(); 1`);
  check(await until(`attempts.length === 3 && document.querySelector('#timeline')?.textContent.includes('按钮颜色改好了') && document.querySelector('#msg').value === '未发的草稿'`), '手机：手动重试保留草稿');
  await js(`S.events.delete('${W2}'); attempts = []; render();
    onMessage({t:'events',sessionId:'${W2}',events:[],more:false}); 1`);
  check(await js(`!document.querySelector('#timeline .tl-loading') && S.events.get('${W2}').loaded`), '手机：空历史也结束加载');
  await js(`wsSend = realSend; go('#/s/${W1}'); 1`);
  // 变宽：整页的事项工人换成分栏
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  check(await until(`location.hash === '#/s/${W1}' && !document.body.classList.contains('has-panel')`), '窗口变宽：整页的事项工人留在主区（不自动挪进分栏）', await js('location.hash'));
  await sleep(500);
  check(errors.length === 0, '页面没有报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
try { process.kill(-relay.pid); } catch { relay.kill(); }
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
