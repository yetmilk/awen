// node relay/test/ui-replytime.mjs relay — 执行 AI 的回复顶上有「名字 + 时间」（app.js workerReply）。临时 relay + 模拟电脑，不连模型。
// 历史回复直接写进临时数据目录的事件文件里（改 ts）。截图写到 out/replytime-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
let log = '', ok = 0, bad = 0, relay, chrome, mac;
const check = (c, name, extra) => { if (c === true) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const boot = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(150); } }
  throw new Error('relay 没起来 ' + log.slice(-1500));
};
const msgs = [];
const connect = async () => {
  mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  mac.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (m.reqId && m.t !== 'sup_run') mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (mac.onopen = r));
  mac.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'site', name: '官网改版', path: '/tmp/site', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now'] }));
  await sleep(200);
};
const waitRun = async () => { for (let i = 0; i < 200; i++) { const k = msgs.findIndex((m) => m.t === 'run'); if (k >= 0) return msgs.splice(k, 1)[0]; await sleep(30); } throw new Error('等不到 run'); };
try {
  await boot(); await connect();
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let url;
  for (let i = 0; i < 80 && !url; i++) { try { const dp = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10); url = (await (await fetch(`http://127.0.0.1:${dp}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(150); }
  const cdp = new WebSocket(url); await new Promise((r) => (cdp.onopen = r));
  let cid = 0; const pend = new Map();
  cdp.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
  const js = async (x) => { const r = (await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result; return r?.exceptionDetails ? 'ERR ' + r.exceptionDetails.exception?.description : r?.result?.value; };
  const page = (x) => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title')) || document;
    const q = s => d.querySelector(s), vis = s => [...d.querySelectorAll(s)].filter(e => e.getClientRects().length); return ${x} })()`);
  const until = async (x, name) => { for (let i = 0; i < 60; i++) { if (await page(x) === true) return check(true, name); await sleep(100); } check(false, name, JSON.stringify(await page("q('#timeline')?.innerText.slice(-900)"))); };
  const shot = async (f) => fs.writeFileSync(`out/replytime-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  const size = (w, h, mobile) => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
  fs.mkdirSync('out', { recursive: true });
  await size(390, 844, true);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
  await until("!!q('#nt-project')?.value", '新事项页打开');
  const send = (id, t, btn) => page(`(() => { const el = q('${id}'); el.value = '${t}'; el.dispatchEvent(new Event('input', { bubbles: true })); q('${btn}').click(); return true; })()`);
  await send('#nt-text', '首页的横幅换成新的那张', '#nt-send');
  const W = (await waitRun()).sessionId;
  const ev = (event) => mac.send(JSON.stringify({ t: 'event', sessionId: W, event }));
  const init = () => { ev({ kind: 'status', state: 'running' }); ev({ kind: 'init', claudeSessionId: W, model: 'claude-sonnet-4-6' }); };
  const end = (summary, okk = true) => { ev({ kind: 'result', ok: okk, durationMs: 8000, turns: 2, summary }); ev({ kind: 'status', state: 'idle' }); };
  const again = async (t) => { await until("!!q('#s-pill') && !q('#working')", '空闲'); await send('#msg', t, '#send-btn'); await waitRun(); init(); };
  // 1 中间进度 + 声明 + 之后的正文；2 只有 result；3 出错断掉；4 被停下；5 只有完成声明和总结
  init();
  ev({ kind: 'text', text: '先看一下首页现在的横幅' });
  ev({ kind: 'tool', id: 'a', name: 'Bash', input: { command: 'ls' } });
  ev({ kind: 'tool_result', id: 'a', ok: true, output: 'ok' });
  await until("vis('#timeline > .progress').length === 1 && !vis('#timeline > .progress > .sup-who').length", '干活途中的进度不加抬头');
  ev({ kind: 'report', status: 'waiting', text: '横幅换好了，等你看一眼' });
  await until("vis('#timeline > .r-done > .sup-who time').length === 1 && q('#timeline > .r-done .md-body').innerText.includes('横幅换好了')", '只有状态声明时显示声明的时间');
  ev({ kind: 'text', text: '横幅已经换成新的那张，手机和电脑都看过，没有变形。等你看一眼再上线。' });
  end('');
  await until("vis('#timeline > .r-done > .sup-who time').length === 1 && q('#timeline > .r-done .md-body').innerText.includes('手机和电脑都看过')", '最终回复有抬头');
  await again('颜色再深一点'); end('颜色调深了一档。');
  await until("vis('#timeline > .r-done > .sup-who time').length === 2", '只在 result 里的总结也有时间');
  await again('按钮也换一下'); ev({ kind: 'text', text: '先改样式' }); ev({ kind: 'text', text: '按钮样式改到一半' }); end('连接断开', false);
  await until("vis('#timeline > .progress > .sup-who').length === 1 && q('#timeline > .progress.tail').innerText.includes('改到一半')", '出错断掉：只有最后一段有抬头');
  await again('接着改'); ev({ kind: 'text', text: '接着改按钮' }); ev({ kind: 'status', state: 'stopped' });
  await until("vis('#timeline > .progress.tail').length === 2", '被停下：最后一段有抬头');
  await again('现在呢'); ev({ kind: 'report', status: 'done', text: '按钮也换好了，和横幅是一个色系。' }); end('按钮也换好了，和横幅是一个色系。');
  await until("vis('#timeline > .r-done').length === 3", '最后一轮有回复');

  // 改历史事件的时间，重启临时 relay 再看
  mac.close(); await sleep(300); relay.kill(); await sleep(600);
  const find = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => x.isDirectory() ? find(path.join(d, x.name)) : [path.join(d, x.name)]);
  const file = find(data).find((f) => f.endsWith('.jsonl') && fs.readFileSync(f, 'utf8').includes('手机和电脑都看过'));
  const evs = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const now = Date.now(), old = new Date(now - 3 * 864e5); old.setHours(9, 5, 0, 0);
  const cut = evs.findIndex((e) => e.kind === 'user' && e.text.includes('颜色再深'));
  // 第一轮挪到三天前，每个事件隔一分钟：回复的时间必须是那段正文自己的，不是这一轮开始或结束的
  evs.slice(0, cut).forEach((e, i) => { e.ts = old.getTime() + i * 60000; });
  const want = evs.find((e) => e.kind === 'text' && e.text.includes('手机和电脑都看过')).ts;
  for (const e of evs) if (e.text === '颜色调深了一档。' || e.summary === '颜色调深了一档。') delete e.ts;
  fs.writeFileSync(file, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await boot(); await connect();
  const d = new Date(want), hh = `${d.getMonth() + 1}/${d.getDate()}`;
  const views = [['phone', 390, 844, true], ['desktop', 1280, 820, false]];
  for (const [name, w, h, mobile] of views) for (const dark of [false, true]) {
    const tag = `${name}${dark ? '-dark' : ''}`;
    await size(w, h, mobile);
    await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
    await cmd('Page.reload'); await sleep(900);
    await until(`(t => t === d.defaultView.eval('fmtClock(${want})') && t.startsWith('${hh} '))(vis('#timeline > .r-done > .sup-who time')[0]?.textContent)`, `${tag} 历史回复：带日期，取正文自己的时间`);
    check(await page("(r => r.length === 3 && !r[1].querySelector('time') && r[1].querySelector('.sup-who').textContent === 'Awen' && !/^\\d+\\//.test(r[2].querySelector('time').textContent))(vis('#timeline > .r-done'))"), `${tag} 缺时间只写名字；今天的只写钟点`);
    check(await page("vis('#timeline > .progress > .sup-who').length === 2 && d.documentElement.scrollWidth <= d.documentElement.clientWidth"), `${tag} 收起的进度没有抬头，不横向溢出`);
    await page("(q('#timeline').scrollTop = 0, 1)"); await sleep(150); await shot(tag + '-top');
    await page("(q('#timeline').scrollTop = 1e6, 1)"); await sleep(150); await shot(tag);
    await page("(q('.run-toggle').click(), 1)");
    check(await page("vis('#timeline > .progress').some(e => e.innerText.includes('先看一下') ) && vis('#timeline > .progress > .sup-who').length === 2"), `${tag} 展开过程：中间进度仍不加抬头`);
  }
  // 复制 / 引用
  await page("(d.defaultView.copyText = t => { d.__copied = t; }, vis('#timeline > .r-done')[0].querySelector('[data-qa=copy]').click(), 1)");
  check(await page("d.__copied?.startsWith('横幅已经换成') && !d.__copied.includes('Awen')"), '复制不带抬头', await page('d.__copied'));
  await page("(vis('#timeline > .r-done')[0].querySelector('[data-qa=reply]').click(), 1)");
  await until("q('.qbar-in span')?.textContent.startsWith('横幅已经换成')", '引用回复不带抬头');
} catch (err) { bad++; console.log('✘', err.stack, log.slice(-800)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome?.kill(); relay?.kill(); mac?.close();
await sleep(400);
for (const x of [data, prof]) fs.rmSync(x, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
