// 真浏览器检查（本机 Chrome，无头）：方案稿从交付到回看的整条路。
// 假 Codex 给出结论 JSON → 真的 runCodexTurn / prepareDeliverables 处理 → relay 存稿 → 会话页卡片和“方案稿”入口 → 刷新后照样打得开。
// 同时看 Claude Code 工人那条路（直接发 deliver 事件）、过程折叠、电脑右侧分栏。截图写到 out/artbar-*.png
// 用法（仓库根目录，agent 和 relay 都装好依赖）：node relay/test/ui-artbar.mjs relay [手机稿.html 电脑稿.html]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = path.resolve(process.argv[2] || 'relay');
const AGENT = path.resolve(RELAY, '../agent');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

// ---- 工人目录里的两份稿 ----
const work = tmp('artbar-work-');
const sample = (form) => `<!doctype html><html><head><meta charset="utf-8"><title>列表方案·${form}</title>${form === '电脑' ? '<meta name="errand-viewport" content="desktop">' : ''}</head><body><button onclick="this.textContent='点到了'">方案 A</button></body></html>`;
const html = { 手机: process.argv[3] ? fs.readFileSync(process.argv[3], 'utf8') : sample('手机'), 电脑: process.argv[4] ? fs.readFileSync(process.argv[4], 'utf8') : sample('电脑') };
for (const [k, v] of Object.entries(html)) fs.writeFileSync(path.join(work, `${k}.html`), v);

/** 真的 Codex 工人代码 + 假 codex，返回这一轮发出的全部事件 */
function codexTurn(deliverables, message) {
  const home = tmp('artbar-codex-');
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'a' } }));
  const fake = path.join(home, 'codex.mjs');
  const final = JSON.stringify({ status: 'done', message, options: [], tests: null, commit: null, deliverables });
  fs.writeFileSync(fake, `if (process.argv[2] === 'app-server') process.exit(2);
process.stdin.resume(); process.stdin.on('end', () => { for (const o of ${JSON.stringify([
    { type: 'thread.started', thread_id: 'thr-1' },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'npm test' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '两份稿画好了，正在检查' } },
    { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: final } },
    { type: 'turn.completed', usage: {} },
  ])}) console.log(JSON.stringify(o)); });`);
  const script = `const { runCodexTurn } = await import(${JSON.stringify(path.join(AGENT, 'src/codexrun.ts'))});
const { prepareDeliverables } = await import(${JSON.stringify(path.join(AGENT, 'src/deliver.ts'))});
await runCodexTurn({ cfg: { openai: { codexHome: ${JSON.stringify(home)} } }, cwd: ${JSON.stringify(work)}, model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal,
  deliver: (r) => prepareDeliverables(${JSON.stringify(work)}, 's', r), emit: (e) => console.log('EV ' + JSON.stringify(e)), cmd: { cmd: process.execPath, pre: [${JSON.stringify(fake)}] } });`;
  const out = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: AGENT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ERRAND_SECRETS_DIR: home } });
  fs.rmSync(home, { recursive: true, force: true });
  return out.split('\n').filter((l) => l.startsWith('EV ')).map((l) => JSON.parse(l.slice(3)));
}

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`;
const data = tmp('artbar-data-');
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

const got = [];
const replies = new Map();
const mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const send = (m) => mac.send(JSON.stringify(m));
mac.onmessage = (e) => { const m = JSON.parse(e.data); got.push(m); if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m); if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
await new Promise((r) => (mac.onopen = r));
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'app', name: 'app', path: '/tmp/app', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
const wait = async (pred, what) => { for (let i = 0; i < 200; i++) { const k = got.findIndex(pred); if (k >= 0) return got.splice(k, 1)[0]; await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
const event = (sessionId, ev) => send({ t: 'event', sessionId, event: ev });

const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
const cgot = [];
client.onmessage = (e) => cgot.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
let rq = 0;
const creq = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 150; i++) { const x = cgot.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回 ' + m.t); };
const arts = async (q) => (await (await fetch(`${base}/api/artifacts?${q}`, { headers: { authorization: `Bearer ${token}` } })).json()).artifacts;

const CH = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const prof = tmp('chr-');
const dport = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CH, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const frames = new Map(); const errors = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { frames.set(m.params.sessionId, m.params.targetInfo.url); cmd('Runtime.enable', {}, m.params.sessionId); }
  if (m.method === 'Target.detachedFromTarget') frames.delete(m.params.sessionId);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const raw = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
// 截图用 1 倍屏：无头 Chrome 模拟 2 倍屏时，跨进程的沙箱 iframe 在截图里只画四分之一（真机不会）
// 电脑上事项开在右侧分栏（同源 iframe）：d 是有会话页的那个文档，top 是最外面
const js = (expr) => raw(`(() => { const top = document; const d = [...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch { return null; } }).find((x) => x?.querySelector('#timeline, .task-page')) || document;
  const q = (s) => d.querySelector(s); const all = (s) => [...d.querySelectorAll(s)]; return ${expr}; })()`);
const until = async (expr, name, ms = 8000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(120)) if (await js(expr)) { check(true, name); return true; } check(false, name, await js("JSON.stringify([location.hash, q('.art-bar')?.outerHTML, d.body.innerText.slice(0, 500)])")); return false; };
const shot = async (n) => fs.writeFileSync(`out/artbar-${n}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
const visible = (s) => `(() => { const r = q('${s}')?.getBoundingClientRect(); return !!r && r.height >= 40 && r.top >= 0 && r.right <= d.defaultView.innerWidth + 1; })()`;
/** 预览器里那一份稿的页面：点第一个按钮，看画面变没变 */
const clickInside = async () => {
  for (let i = 0; i < 40; i++) {
    const src = await js("top.querySelector('.ad-viewer .ad-stage iframe')?.src");
    for (const sid of frames.keys()) if (src && (await raw('location.href', sid)) === src && (await raw('innerWidth > 0 && document.readyState', sid)) === 'complete') {
      const r = await raw("(async () => { const before = document.body.innerHTML; for (const b of [...document.querySelectorAll('button')].slice(0, 8)) { b.click(); await new Promise((r) => setTimeout(r, 120)); if (document.body.innerHTML !== before) return true; } return false; })()", sid);
      if (r) return true;
    }
    await sleep(150);
  }
  return false;
};
fs.mkdirSync('out', { recursive: true });

try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  // ---- 新架构：事项直接绑定一个会话，Codex 交稿 ----
  const c = await creq({ t: 'task_create', title: '事项列表方案', text: '出手机、电脑两份稿', projectId: 'mac/app' });
  const T = c.data?.task?.id ?? c.task?.id;
  const W = (await wait((m) => m.t === 'run', '执行会话开始')).sessionId;
  const titleOf = (k) => /<title>([^<]*)/.exec(html[k])[1];
  const evs = codexTurn([{ path: '手机.html', title: titleOf('手机'), caption: '三个方案可切换' }, { path: '电脑.html', title: null, caption: null }], '两份稿都做好了，可以点开比较');
  check(evs.map((e) => e.kind).join() === 'init,notice,tool,tool_result,text,deliver,report,result' || evs.some((e) => e.kind === 'deliver'), 'Codex 结论里的稿变成 deliver 事件', evs.map((e) => e.kind).join());
  event(W, { kind: 'status', state: 'running' });
  for (const e of evs) event(W, e);
  event(W, { kind: 'status', state: 'idle' });
  await sleep(500);
  const list = await arts(`session=${W}`);
  check(list.length === 2 && list.every((a) => a.taskId === T && a.pair), 'relay 存了两份、归到这个事项、手机和电脑配成一对', JSON.stringify(list.map((a) => [a.title, a.form, !!a.pair])));

  for (const [name, width, height, mobile] of [['phone', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await cmd('Page.navigate', { url: `${base}/?w=${name}` });
    await sleep(700);
    await raw(`localStorage.setItem('rc_token', ${JSON.stringify(token)}); location.hash = '#/t/${T}'; location.reload(); 1`);
    await until("all('.deliver .art-slot .ad-card:not(.ad-missing)').length === 2", `${name}：对话里两张稿件卡片`);
    await until("q('.run-toggle')?.getAttribute('aria-expanded') === 'false' && !q('.steps').offsetHeight && all('.deliver .ad-card').every((x) => x.offsetHeight > 0)", `${name}：过程收起时稿件仍然露着`);
    await until(visible('.art-bar'), `${name}：顶部有“方案稿”入口`);
    check(await js("/手机 v1 · 电脑 v1/.test(q('.art-bar').textContent) && !d.querySelector('#pagecheck-bar') && !top.querySelector('#pagecheck-bar')"), `${name}：入口写明两种形态，页面没报没加载完整`, await js("q('.art-bar').textContent"));
    await sleep(900);
    await shot(`${name}-session`);
    await js("(q('.art-bar').click(), 1)");
    await until("!!top.querySelector('.ad-viewer .ad-stage iframe')", `${name}：点入口直接打开预览`);
    check(await clickInside(), `${name}：稿里的按钮点得动`);
    await shot(`${name}-viewer`);
    await raw('history.back(); 1');
    await until("!top.querySelector('.ad-viewer') && !!q('.art-bar')", `${name}：返回后还在会话`);
    await cmd('Page.reload');
    await sleep(500);
    await until(`${visible('.art-bar')} && all('.deliver .ad-card:not(.ad-missing)').length === 2`, `${name}：刷新后入口和卡片都在`);
  }

  // ---- 又来新稿：入口只换成最新的那一套（Claude Code 工人也是发这个事件）----
  event(W, { kind: 'deliver', items: [{ kind: 'html', name: 'b.html', title: '另一套', html: sample('手机') }] });
  await until("/^方案稿另一套手机 v1$/.test(q('.art-bar').textContent)", '来了另一套稿，入口不刷新就换成它');
  await sleep(20);
  event(W, { kind: 'deliver', items: [{ kind: 'html', name: '手机.html', title: titleOf('手机'), caption: '改了间距', html: html.手机 + '<!-- 2 -->' }] });
  await until("/手机 v2 · 电脑 v1/.test(q('.art-bar').textContent) && !/另一套/.test(q('.art-bar').textContent)", '原来那套出了 v2，入口换回它');
  await shot('desktop-latest');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Page.reload');
  await until(`${visible('.art-bar')} && /手机 v2/.test(q('.art-bar').textContent)`, '手机刷新后入口还是最新的');
  await js("(q('.art-bar').click(), 1)");
  await until("/\\/2\\?s=/.test(top.querySelector('.ad-viewer iframe')?.src)", '点一下直接打开最新的 v2，不出列表');
  await raw('history.back(); 1');
  await sleep(300);
  const id = (await arts(`task=${T}`)).find((a) => a.versions.length === 2).id;
  const note = await (await fetch(`${base}/api/artifacts/${id}/notes`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ v: 2, items: [{ note: '字大一点', selector: 'button' }] }) })).json();
  client.send(JSON.stringify({ t: 'lead_send', taskId: T, text: note.text }));
  check((await wait((m) => m.t === 'run' && m.sessionId === W && m.text.includes('字大一点'), '意见回到会话')).sessionId === W, '稿上的意见发回原执行会话');

  await sleep(500);
  check(!errors.length, '页面和稿件没有脚本报错', errors.slice(0, 3).join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close(); client.close();
await sleep(400);
for (const d of [data, prof, work]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
