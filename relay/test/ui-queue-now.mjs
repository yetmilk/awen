// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：工人在跑时发的消息先排队（和 Claude 一样），排队消息“立即发送”（插话）/ 编辑 / 撤回，
// 发送中锁定、回执后显示送达、失败可重试；停止不清空草稿。
// 截图写到 out/queue-now-*.png。用法（在 relay 目录）：node test/ui-queue-now.mjs .
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（支持插话）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'inject_now'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: false }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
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
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(JSON.stringify(m.params.args.map((a) => a.value ?? a.description))); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const queued = (id) => sessNow(id)?.queued ?? [];
const until = async (cond, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await cond(); if (v) return v; await sleep(50); } throw new Error('等不到 ' + what); };
/** 真的用触摸点：先滚到能看见，按元素中心 touchStart / touchEnd */
const tap = async (sel) => {
  const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!p) throw new Error('找不到 ' + sel);
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p[0], y: p[1] }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(300);
};
const type = async (sel, text) => { await tap(sel); await cmd('Input.insertText', { text }); await sleep(200); };
const has = (sel) => js(`!!document.querySelector(${JSON.stringify(sel)})`);
const txt = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);

try {
  await cmd('Runtime.enable');
  const W = (await creply({ t: 'create_session', projectId: 'mac/game', text: '排查排队消息为什么没处理' })).data.session.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, 'run');
  ev(mac, W, { kind: 'status', state: 'running' });
  ev(mac, W, { kind: 'text', text: '我先看 relay 日志，再跑一下排队相关的测试。' });
  ev(mac, W, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'npm test -- relay/test/e2e-queue.mjs' } });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/s/${W}'; location.reload(); 1`);
  await until(() => has('#msg'), '会话页', 15000);
  await sleep(800);

  check(await js(`!!document.querySelector('#stop-btn:not([hidden])') && document.querySelector('#send-btn').disabled`), '运行中停止键独立，空消息不能发送');
  await type('#msg', '别排查了，直接做方案 B');
  check(await js(`(() => { const b = document.querySelector('#send-btn'); return b.dataset.action === 'send' && !!b.querySelector('svg') && !b.textContent.trim() && !!document.querySelector('#stop-btn:not([hidden])') && !document.querySelector('#steer-btn'); })()`), '打字后保留停止键和发送键');
  check(await js(`(() => { document.querySelector('#send-btn').click(); return /直接做方案 B/.test(document.querySelector('#timeline #queue').textContent) && !document.querySelector('#msg').value; })()`), '点发送马上出现在对话中，输入框清空');
  await until(() => queued(W)[0]?.text === '别排查了，直接做方案 B', '服务器排队');
  await until(() => has('.queue-item [data-action="queue-now"]'), '排队条出现「立即发送」');
  await sleep(300);
  check(!agentMsgs.some(m => (m.t === 'inject' || m.t === 'run') && m.sessionId === W), '发送后先排队：没有插话、没有另开一轮');
  check(/排队中/.test(await txt('.queue-item .queue-state')) && /立即发送/.test(await txt('.queue-item [data-action="queue-now"]')), '排队条写明排队中，有「立即发送」');
  check((await has('.queue-item [data-action="queue-edit"]')) && (await has('.queue-item [data-action="queue-cancel"]')), '排队消息有 立即发送 / 编辑 / 撤回');
  await shot('../out/followup-phone.png');
  await shot('../out/queue-now-1-queued.png');

  // 2. 编辑：原地改字，保存后仍在排队
  await tap('.queue-item [data-action="queue-edit"]');
  check(await has('.queue-edit-ta'), '点编辑出现编辑框');
  check(await js(`document.activeElement?.classList.contains('queue-edit-ta')`), '编辑框自动聚焦');
  await cmd('Input.insertText', { text: '，改 runNextQueued' });
  await shot('../out/queue-now-2-edit.png');
  await tap('[data-action="queue-edit-save"]');
  await until(() => queued(W)[0]?.text === '别排查了，直接做方案 B，改 runNextQueued', '编辑保存到服务器');
  check(!(await has('.queue-edit-ta')) && /改 runNextQueued/.test(await txt('.queue-item .queue-text')), '保存后回到排队条，显示新文字');

  // 3. 立即发送：发 inject，排队条变“插话中”，不能撤回 / 编辑
  await tap('.queue-item [data-action="queue-now"]');
  const inj = await waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject');
  check(inj.text === '别排查了，直接做方案 B，改 runNextQueued', '点立即发送：电脑端收到插话', JSON.stringify(inj));
  await until(() => has('.queue-sending'), '插话中');
  check(/发送中.*等待执行 AI 确认/.test(await txt('.queue-sending')) && !(await has('.queue-sending [data-action]')), '插话中：显示状态，没有撤回 / 编辑按钮');
  check(!/已立即发送/.test(await txt('#toasts')) && /等待执行 AI 确认/.test(await txt('.queue-state')), '回执到达前不宣称成功');
  await shot('../out/queue-now-3-sending.png');
  ev(mac, W, { kind: 'tool_result', id: 't1', ok: true, output: '12 passed' });
  ev(mac, W, { kind: 'inject', id: inj.id, ok: true });
  ev(mac, W, { kind: 'text', text: '收到，停下排查，直接改 runNextQueued。' });
  await until(async () => !(await has('.queue-item')), '送达后排队条消失');
  check(await js(`[...document.querySelectorAll('.msg.user')].some((m) => /直接做方案 B/.test(m.textContent) && m.querySelector('.now-tag')?.textContent.includes('已送达'))`), '回执后正常显示消息');
  await shot('../out/queue-now-4-delivered.png');

  // 4. 立即发送失败：放回排队，写明原因
  await type('#msg', '顺便更新文档');
  await tap('#send-btn');
  await until(() => has('.queue-item [data-action="queue-now"]'), '第二条排队');
  await tap('.queue-item [data-action="queue-now"]');
  const inj2 = await waitFor((m) => m.t === 'inject' && m.sessionId === W, 'inject 2');
  ev(mac, W, { kind: 'inject', id: inj2.id, ok: false, reason: '换了模型，要等这一轮做完再发' });
  await until(() => has('.queue-fail'), '失败原因');
  check(/换了模型/.test(await txt('.queue-fail')) && (await has('.queue-item [data-action="queue-now"]')), '失败：写明原因，可以再点立即发送');
  check(await js(`[...document.querySelectorAll('#timeline .note')].some((m) => /本轮未送达/.test(m.textContent))`), '时间线有一行提示');
  await shot('../out/queue-now-5-failed.png');

  // 5. 撤回
  await tap('.queue-item [data-action="queue-cancel"]');
  await until(() => !queued(W).length, '撤回');
  check(!(await has('.queue-item')), '撤回后排队条消失');

  // 编辑中的草稿不随停止一起清掉
  await type('#msg', '停下后再发');
  await tap('#stop-btn');
  await waitFor((m) => m.t === 'stop' && m.sessionId === W, 'stop');
  check(await js(`document.querySelector('#msg').value === '停下后再发' && document.querySelector('#send-btn').disabled`), '停止中锁定发送、保留草稿');
  ev(mac, W, { kind: 'status', state: 'stopped' });
  await until(() => has('#stop-btn[hidden]'), '确认停止');
  check(await js(`document.querySelector('#msg').value === '停下后再发' && !document.querySelector('#send-btn').disabled`), '停下后可修改草稿继续');

  // 7. 改一次窗口大小，没有报错
  await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 700, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  // 8. 未显式选模型，实际由 Codex 接手。手机和电脑右侧分栏都能插话。
  const task = (await creply({ t: 'task_create', projectId: 'mac/game', title: '核对范围', text: '核对范围' })).data.task;
  const sid = task.sessionIds[0];
  await waitFor(m => m.t === 'run' && m.sessionId === sid, '第二个工人');
  ev(mac, sid, { kind: 'status', state: 'running' });
  ev(mac, sid, { kind: 'init', model: 'gpt-6.3-astra', claudeAccountId: 'codex', claudeSessionId: 'thread', steerTurnId: 'turn-1' });
  ev(mac, sid, { kind: 'tool', name: 'Bash', id: 'cmd', input: { command: 'npm test' } });
  await until(() => sessNow(sid)?.actualModel === 'gpt-6.3-astra', 'Codex 启动');
  csend({ t: 'send', sessionId: sid, text: '请覆盖所有业务' });
  await js(`location.hash = '#/s/${sid}'`);
  await until(async () => !(await has('#toasts .toast')), '上个会话的停止提示消失');
  // 2026-12-22 方案 A：窗口变宽后事项会话留在主区整页（不再自动挪进右侧分栏）
  for (const [width, doc] of [[390, 'document'], [1280, 'document']]) {
    if (width === 1280) {
      await cmd('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
      // 电脑上“回车发送”是页面加载时按鼠标 / 触屏定的：换成电脑宽度后重新加载（以前是分栏 iframe 新加载的那份）
      await js(`location.reload(); 1`);
      await sleep(2500);
    }
    await until(() => js(`${doc}?.querySelector('#queue')?.textContent.includes('请覆盖所有业务')`), width + ' 排队区', 12000);
    await sleep(600);
    check(await js(`!!${doc}.querySelector('.queue-now') && !!${doc}.querySelector('#timeline .queue-item') && !!${doc}.querySelector('.queue-editbtn') && !!${doc}.querySelector('.queue-x')`), width + ' 待发气泡可立即发送、编辑、撤回');
    await js(`(() => {const d = ${doc}; const ta = d.querySelector('#msg'); ta.value=${width === 390 ? "'只查当前模块'" : "'先告诉我测试结果'"}; ta.dispatchEvent(new Event('input'));})()`);
    check(await js(`!${doc}.querySelector('#steer-btn') && ${doc}.querySelector('#send-btn svg') && !${doc}.querySelector('#send-btn').textContent.trim()
      && ${doc}.querySelector('#send-btn').getBoundingClientRect().right <= ${doc}.documentElement.clientWidth`), width + ' 输入后只有发送箭头，按钮未溢出');
    check(await js(`!document.querySelector('#pagecheck-bar') && !${doc}.querySelector('#pagecheck-bar') && typeof ${doc}.defaultView.queueItemHtml === 'function'`), width + ' 页面自检正常');
    await shot(`../out/queue-codex-${width}.png`);
    if (width === 1280) {
      await js(`${doc}.querySelector('#msg').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true}))`);
      check(await js(`!!${doc}.querySelector('#msg').value && !${doc}.querySelector('.queue-sending')`), 'Shift+Enter 不发送');
    }
    if (width === 390) {
      // 手机：点发送先排队，再点这一条的「立即发送」
      await tap('#send-btn');
      await until(() => js(`${doc}.querySelectorAll('#queue .queue-item [data-action="queue-now"]').length === 2`), '新消息排队');
      check(!agentMsgs.some(m => m.t === 'inject' && m.sessionId === sid), '390 点发送只排队，不插话');
      await js(`[...${doc}.querySelectorAll('#queue .queue-item')].at(-1).querySelector('[data-action="queue-now"]').click()`);
    } else await js(`${doc}.querySelector('#msg').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', metaKey:true}))`); // 电脑：⌘ + Enter 直接立即发送
    const req = await waitFor(m => m.t === 'inject' && m.sessionId === sid, '当前轮插话');
    check(req.steerTurnId === 'turn-1' && req.text === (width === 390 ? '只查当前模块' : '先告诉我测试结果'), width + ' 只发当前输入，绑定实际轮次');
    await until(() => js(`!!${doc}.querySelector('.queue-sending')`), '等待回执');
    if (width === 1280) await shot('../out/followup-desktop.png');
    check(queued(sid).length === 2 && !queued(sid)[0].now, '另一条仍排队');
    ev(mac, sid, { kind: 'inject', id: req.id, ok: true });
    await until(() => js(`${doc}.querySelectorAll('.now-tag').length === ${width === 390 ? 1 : 2} && !${doc}.querySelector('.queue-sending')`), '确认后标记插话');

  }
  ev(mac, sid, { kind: 'status', state: 'idle' });
  await waitFor(m => m.t === 'run' && m.sessionId === sid && m.text.split('\n\n（终点：')[0] === '请覆盖所有业务', '下一轮发送');
  await until(() => js(`!document?.querySelector('.queue-item') && document?.querySelector('#timeline')?.textContent.includes('请覆盖所有业务')`), '主区显示排队送达');
  check(await js(`!document.querySelector('.queue-head,#pagecheck-bar') && document.querySelectorAll('.now-tag').length === 2`), '排队送达后提示消失，不标为插话');
  check(!errs.length, '页面没有报错', JSON.stringify(errs));
} catch (err) { bad++; console.log('✘', err.message, errs.length ? JSON.stringify(errs) : ''); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
