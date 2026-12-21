// 真浏览器检查（本机 Chrome，无头）：「待关闭」这个中间态砍掉了（12-21 用户定的）。
// 真起 relay + 模拟电脑：开几件事项（一件整件事做完、一件等你回答、一件在干活），在 1280 和 390 两个宽度看
// 左栏 / 手机抽屉 / Awen 聊天顶上的看板 / 全部事项页 / 事项页：页面上没有“待关闭”字样、没有脚本报错和 console 报错、没有横向溢出。
// 旧消息里还带 doneCards 的（升级前发的“做完了，要关闭吗”）：当成普通事项卡片显示，没有关闭按钮和“待关闭”标签。
// 截图写到 out/no-closing-*.png（不进 git）
// 用法（在仓库根目录）：node relay/test/ui-no-closing.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-noclose-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
fs.mkdirSync('out', { recursive: true });

// 模拟电脑
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager'];
const mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
mac.onmessage = (e) => {
  const m = JSON.parse(e.data);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
  if (m.t === 'sup_run' && m.trigger === 'manager') return mac.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
    text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
  if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (mac.onopen = r));
mac.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: FEATURES }));
await sleep(200);
const ev = (sessionId, event) => mac.send(JSON.stringify({ t: 'event', sessionId, event }));

// 网页（建事项用）
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];

// Chrome
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const dport = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10); const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const pageErrs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrs.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(1300); };
// 本页 + 右侧分栏 iframe 里的字都看
const allText = `(() => { let s = document.body.innerText; for (const f of document.querySelectorAll('iframe')) { try { s += '\\n' + f.contentDocument.body.innerText; } catch {} } return s; })()`;
const noOverflow = `(() => { const de = document.documentElement; const bad = [...document.querySelectorAll('#view, #side, .main-bar, #board, .page')].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.className); return de.scrollWidth <= innerWidth + 1 && !bad.length ? 'ok' : JSON.stringify({ sw: de.scrollWidth, w: innerWidth, bad }); })()`;
const looks = async (where) => {
  const text = await js(allText);
  check(!/待关闭/.test(text), `${where}：没有“待关闭”字样`, (text.match(/.{0,20}待关闭.{0,20}/) ?? [''])[0]);
  check(!/工人|派活/.test(text), `${where}：文案里没有“工人”“派活”`, (text.match(/.{0,20}(工人|派活).{0,20}/) ?? [''])[0]);
  const o = await js(noOverflow);
  check(o === 'ok', `${where}：没有横向溢出`, o);
};

try {
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game' });
    const t = c.data?.task ?? c.task;
    if (!t) throw new Error('建事项失败 ' + JSON.stringify(c));
    const sid = t.sessionIds[0];
    ev(sid, { kind: 'status', state: 'running' });
    return { id: t.id, sid, report: async (r) => { ev(sid, { kind: 'report', ...r }); ev(sid, { kind: 'result', ok: true, durationMs: 1000, turns: 1, summary: r.text }); ev(sid, { kind: 'status', state: 'idle' }); await sleep(300); } };
  };
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);

  const done = await mkTask('导出报表格式');
  await done.report({ status: 'done', goalDone: true, text: '导出报表格式做完了' });
  const ask = await mkTask('通知免打扰时段');
  await ask.report({ status: 'needs_decision', text: '晚上 10 点后，紧急提醒也静音吗？', options: ['保留紧急提醒', '全部静音'] });
  const run = await mkTask('首页加载提速');
  await sleep(1500);
  const td = lastTasks().find((t) => t.id === done.id);
  check(td?.status === 'closed' && !td.done, '整件事做完：直接收尾关掉，不挂“待关闭”', JSON.stringify(td && { status: td.status, done: td.done }));

  // ---------- 电脑 1280 ----------
  await go('#/');
  check(await js(`!!document.querySelector('#side .side-tasks')`), '电脑：左栏在');
  check(!(await js(`!!document.querySelector('#side [data-g="ready"], [data-action^="done-"], .close-ask, .dcards')`)), '电脑：左栏没有「待关闭」分组和关闭按钮');
  await looks('电脑 · Awen 聊天 + 左栏');
  await js(`document.querySelector('#board .board-bar')?.click(); 1`); await sleep(400);
  check(!(await js(`!!document.querySelector('#board [class*="t-done"]')`)), '电脑：看板展开后没有做完待关闭组');
  await looks('电脑 · 看板展开');
  await shot('out/no-closing-desk-chat.png');
  // 升级前发过的“做完了，要关闭吗”：渲染成普通事项卡片
  const legacy = await js(`(() => { const h = supMsgHtml({ kind: 'sup_msg', seq: 99999, ts: Date.now(), title: '「导出报表格式」做完了，要关闭吗？', text: '「导出报表格式」做完了，要关闭吗？\\n\\n导出报表格式做完了', detail: '导出报表格式做完了', doneCards: [${JSON.stringify(done.id)}], taskCards: [${JSON.stringify(done.id)}] }); const d = document.createElement('div'); d.innerHTML = h; return JSON.stringify({ text: d.innerText || d.textContent, tcard: !!d.querySelector('[data-tcard]'), btn: !!d.querySelector('[data-action^="done-"]') }); })()`).then(JSON.parse);
  check(legacy.tcard && !legacy.btn && !/待关闭/.test(legacy.text), '旧消息里的 doneCards：普通事项卡片，没有关闭按钮和“待关闭”标签', JSON.stringify(legacy));
  await go('#/tasks');
  check(await js(`!!document.querySelector('.task-home')`), '电脑：全部事项页打开了');
  await looks('电脑 · 全部事项');
  await shot('out/no-closing-desk-tasks.png');
  await js(`(() => { const b = document.querySelector('.task-home .tclosed'); b?.click(); return 1; })()`); await sleep(500);
  check(await js(`document.querySelector('.task-home').innerText.includes('导出报表格式')`), '电脑：做完的在“已完成”里');
  await looks('电脑 · 全部事项（展开已完成）');
  for (const [t, name] of [[done, '已关闭的事项'], [ask, '等你回答的事项'], [run, '在干活的事项']]) {
    await go('#/t/' + t.id);
    await sleep(600);
    await looks(`电脑 · ${name}页`);
  }
  await shot('out/no-closing-desk-task.png');

  // ---------- 手机 390 ----------
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`); await sleep(3000);
  await looks('手机 · Awen 聊天');
  await js(`document.querySelector('#board .board-bar')?.click(); 1`); await sleep(400);
  await looks('手机 · 看板展开');
  await shot('out/no-closing-phone-chat.png');
  await js(`document.querySelector('#board .board-bar')?.click(); 1`); await sleep(300);
  await js(`document.querySelector('.dr-btn')?.click(); 1`); await sleep(600);
  check(await js(`document.body.classList.contains('drawer-open')`), '手机：抽屉打开了');
  check(!(await js(`!!document.querySelector('#side [data-g="ready"], [data-action^="done-"]')`)), '手机：抽屉里没有「待关闭」分组和关闭按钮');
  await js(`document.querySelector('#side [data-action=side-grp][data-g=closed]')?.click(); 1`); await sleep(400);
  await looks('手机 · 抽屉（展开已完成）');
  await shot('out/no-closing-phone-drawer.png');
  await js(`document.elementFromPoint(370, 500).click(); 1`); await sleep(600);
  await go('#/tasks');
  await looks('手机 · 全部事项');
  await shot('out/no-closing-phone-tasks.png');
  for (const [t, name] of [[done, '已关闭的事项'], [ask, '等你回答的事项'], [run, '在干活的事项']]) {
    await go('#/t/' + t.id);
    await sleep(600);
    await looks(`手机 · ${name}页`);
  }
  await shot('out/no-closing-phone-task.png');
  check(!pageErrs.length, '页面没有脚本报错 / console 报错', pageErrs.join('\n'));
} catch (err) { bad++; console.log('✘', err.stack, '\n', log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
const exited = new Promise((resolve) => chrome.once('exit', resolve));
chrome.kill(); relay.kill(); mac.close(); client.close();
await exited;
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
