// 真浏览器 + 真 relay（模型的回答由测试发）：“我替你定的”跟着事项走（relay/src/mine.ts、relay/public/mine.js）。
// 执行 AI 交稿来问 → Awen 替他定 → 干了很多步 → 做完等验收：验收卡上列出替他定了什么；点一条跳到会话里当时的位置、交互稿点得开；
// 当场改主意 → 当他的话交给执行 AI；不用验收的事项在结项消息下面列；事项页顶上一行随时能查。
// 待办页加一条：先说“收到，Awen 看看放哪天”，那条下面显示“Awen 在看放哪天…”，排好了就换成理由。
// 用法（在仓库根目录）：node relay/test/ui-mine.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort(), dport = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mine-')), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const base = `http://127.0.0.1:${port}`;
let relay, log = '';
async function start() {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', TODO_ADD_DELAY_MS: '1500' } });
  for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); return; } catch { await sleep(200); } }
}
const stop = async () => { const p = relay; p.kill(); await new Promise((r) => (p.exitCode === null ? p.once('exit', r) : r())); };
let ok = 0, bad = 0;
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
await start();
const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const acc = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts[0].id;

const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 60 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let n = 0; const pend = new Map(), errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++n; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (x, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(120)) if (await js(x)) return true; return false; };
const shot = async (f) => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/' + f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };

const RULE = '你替我做过决定的，做完必须我验收看过才结项';
const runs = [], work = [], judged = [];
let needAccept = true;
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (agent.onopen = r));
const tell = (m) => agent.send(JSON.stringify(m));
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'run' || m.t === 'inject') work.push(m);
  if (m.t === 'sup_run') {
    const done = (o) => tell({ t: 'sup_done', roundId: m.roundId, ok: true, text: typeof o === 'string' ? o : JSON.stringify(o) });
    if (m.trigger === 'accept') { judged.push(JSON.parse(m.prompt)); return done(needAccept ? { need: true, kind: 'check', basis: RULE } : { need: false, reason: '最近很少推翻' }); }
    if (m.trigger === 'voice') return done({ title: '做完了', text: '价目表页已经上线。' });
    if (m.trigger === 'manager') {
      const p = m.prompt;
      if (p.includes('两列还是三列') && !p.includes('价目表页做好了') && !p.includes('换域名')) return done({ action: 'continue', text: '用三列', reason: '他想一屏看全', class: '页面排版', for_user: { did: '价目表排成三列', why: '你说过想一屏看全', option: '三列' } });
      return done({ action: p.includes('价目表页做好了') ? 'done' : 'none', summary: '价目表页做好了', reason: '核对过' });
    }
    runs.push(m);
  }
  if (m.reqId && m.t !== 'sup_reply') tell({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0 } : {} });
};
tell({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, running: [], bootAt: Date.now(), projects: [{ id: 'p', name: '官网改版', path: data, isGit: true }], features: ['secretary', 'supervisor', 'lead', 'manager', 'todos', 'files', 'report_status', 'worktree', 'ruledoc', 'manager_claim', 'claim', 'accept_judge'] });
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`), msgs = [];
web.onmessage = (e) => msgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let q = 0;
const request = async (m) => { const reqId = 'q' + ++q; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 300; i++) { const r = msgs.find((x) => x.t === 'reply' && x.reqId === reqId); if (r) { if (!r.ok) throw Error(r.error); return r.data; } await sleep(25); } throw Error('没回复 ' + m.t); };
const wait = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(60)) { const v = f(); if (v) return v; } return null; };
await request({ t: 'mem_set', text: `# 通用\n- ${RULE}\n` });
const ev = (sessionId, event) => tell({ t: 'event', sessionId, event });
const draft = (title, color) => ({ kind: 'html', name: title + '.html', title, caption: '价目表两种排法', html: `<!doctype html><title>${title}</title><body style="font:20px sans-serif;background:${color}"><h1>价目表</h1><button onclick="this.textContent='点到了'">试一下</button>` });
/** 一件事从开做到做完：中间交稿问一次、Awen 替他定，之后又干了很多步（要翻好几页才看得到当时） */
async function story(title, half = false) {
  const { task } = await request({ t: 'task_create', title, text: '价目表最好一屏就能看完', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await wait(() => work.some((m) => m.sessionId === sid));
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'deliver', items: [draft('价目表 · 手机', '#eef6f0'), draft('价目表 · 电脑', '#f6f0e4')] });
  ev(sid, { kind: 'report', status: 'needs_decision', text: '价目表用两列还是三列？', options: ['两列', '三列'], brief: { context: '两种排法都做好了，一共 12 款家具。', tradeoffs: ['字大、好读，但要翻两屏', '一屏看得全，字小一号'], recommend: '两列', why: '好读' } });
  ev(sid, { kind: 'result', ok: true, summary: '' });
  ev(sid, { kind: 'status', state: 'idle' });
  const n = work.length;
  if (!(await wait(() => work.slice(n - 1).some((m) => m.sessionId === sid && JSON.stringify(m).includes('用三列'))))) throw Error('Awen 没替他定');
  ev(sid, { kind: 'status', state: 'running' });
  if (half) return { id: task.id, sid };
  for (let i = 0; i < 420; i++) { ev(sid, { kind: 'text', text: `第 ${i + 1} 步：对齐价格和单位。` }); if (i % 20 === 19) await sleep(10); }
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '价目表页做好了，已经上线。' });
  ev(sid, { kind: 'result', ok: true, summary: '' });
  ev(sid, { kind: 'status', state: 'idle' });
  return { id: task.id, sid };
}
const taskNow = (id) => msgs.filter((m) => m.t === 'tasks').at(-1)?.tasks.find((t) => t.id === id);
const pendingNow = (sid) => msgs.filter((m) => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
const text = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
/** 当时交的稿子在不在屏幕上方 */
const atSpot = `(() => { const tl = document.querySelector('#timeline'), d = [...tl?.querySelectorAll('.msg.deliver') ?? []].at(-1); if (!d) return false; const y = d.getBoundingClientRect().top - tl.getBoundingClientRect().top; return y > -30 && y < 120; })()`;

process.on('exit', () => { if (bad) console.log(log.slice(-1500)); });
try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  for (const [name, w, h, mobile] of [['phone', 390, 844, true], ['desk', 1280, 800, false]]) {
    needAccept = true;
    const a = await story('价目表页 ' + name);
    check(await wait(() => pendingNow(a.sid)?.options?.includes('验收通过')), `${name}：做完停下等他验收`);
    const j = judged.at(-1);
    check(j.decided?.length === 1 && j.decided[0].did === '价目表排成三列' && j.recent.decided >= 1, `${name}：判断要不要验收时，Awen 看得到这件事里替他定过什么、最近被推翻几件`, JSON.stringify([j.decided, j.recent]));
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: base + '/' }); await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/needs'; location.reload(); 1`);
    check(await until(`/这件事里我替你定了 1 件[\\s\\S]*价目表排成三列[\\s\\S]*你说过想一屏看全[\\s\\S]*有交互稿/.test(document.querySelector('[data-dcard="${a.sid}"]')?.innerText)`), `${name}：验收卡上列出替他定了什么、为什么、有没有交互稿`, await text('.needs-page'));
    check(await until(`/「页面排版」还没放给我/.test(document.querySelector('[data-dcard="${a.sid}"] .mine-go')?.innerText ?? '')`), `${name}：标出这类事还没放给她`, await text('.mine-box'));
    check(judged.at(-1).decided[0].owner === '这类还没放给你' && judged.at(-1).decided[0].class === '页面排版', `${name}：判断时她看得到这类事归谁定`);
    await shot(`mine-open-${name}.png`);
    check(!/这周/.test(await text('.needs-page')), `${name}：不再有“这周我替你定了”`);
    await shot(`mine-card-${name}.png`);
    await js(`document.querySelector('[data-dcard="${a.sid}"] .mine-go').click()`);
    check(await until(`${atSpot} && document.querySelectorAll('.ad-card:not(.ad-missing)').length >= 2`, 20000), `${name}：点一下跳到当时交稿来问的位置（中间隔着四百多条）`, await js(`location.hash + ' ' + document.querySelector('#timeline')?.scrollTop`));
    await sleep(3000);
    check(await js(atSpot), `${name}：稿子撑开以后还停在那儿`);
    check(await js(`[...document.querySelectorAll('#timeline .msg')].some((m) => m.innerText.includes('价目表用两列还是三列') && m.getBoundingClientRect().height > 0)`), `${name}：当时问的那句也在`);
    check(/当时我替你定的[\s\S]*价目表排成三列[\s\S]*打开交互稿[\s\S]*回去验收/.test(await text('.mine-bar')), `${name}：顶上写着替他定的是哪条`, await text('.mine-bar'));
    check(await js(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('.mine-bar').getBoundingClientRect().right <= innerWidth + 1`), `${name}：没有横向溢出`);
    await shot(`mine-spot-${name}.png`);
    await js(`document.querySelector('.mine-bar [data-mine=draft]').click()`);
    check(await until(`[...document.querySelectorAll('iframe')].some((f) => f.getBoundingClientRect().height > 300) && document.body.innerText.includes('价目表 · ${mobile ? '手机' : '电脑'}')`), `${name}：交互稿直接点得开（开的是这种设备那一份）`);
    await sleep(600); await shot(`mine-draft-${name}.png`);
    await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(500);
    await js(`document.querySelector('.mine-bar [data-mine=back]').click()`);
    check(await until(`location.hash.startsWith('#/needs') && !!document.querySelector('[data-dcard="${a.sid}"] .mine-go')`), `${name}：“回去验收”回到验收卡`, await js('location.hash'));
    await sleep(400);
    if (mobile) {
      // 看完没问题：验收通过直接结项，无额外交代默认静默收尾，不在主聊天重复发交差
      await js(`[...document.querySelectorAll('[data-dcard="${a.sid}"] .pcard-actions button')].find((b) => b.textContent.includes('验收通过')).click()`);
      check(await wait(() => taskNow(a.id)?.status === 'closed'), '看完点验收通过：事项结项');
      await sleep(300);
      const r = msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).find((x) => x.kind === 'sup_msg' && x.result === a.id);
      check(!r, '验收通过无额外交代：主聊天不重复发结项消息', JSON.stringify(r));
    } else {
      await js(`document.querySelector('[data-dcard="${a.sid}"] .mine-go').click()`);
      await until(atSpot, 20000);
      await js(`document.querySelector('.mine-bar [data-mine=one]').click()`);
      check(await until(`['两种排法都做好了', '价目表最好一屏就能看完', '一屏看得全，字小一号', '✓ 三列'].every((x) => document.querySelector('#mine-dlg')?.innerText.includes(x))`), '看选项：背景、他说过的话、每个选项的后果都在，选的打勾', await text('#mine-dlg'));
      await sleep(300); await shot('mine-options-desk.png');
      await js(`document.querySelector('#mine-dlg [data-mine=pick]').click()`);
      check(await until(`/改成「两列」？/.test(document.querySelector('#mine-dlg').innerText)`), '点别的选项：先问一句再改');
      const n = work.length;
      await js(`document.querySelector('#mine-dlg .mine-f').requestSubmit()`);
      const got = await wait(() => work.slice(n).find((m) => m.sessionId === a.sid));
      check(got && /改主意：两列/.test(JSON.stringify(got)) && /价目表用两列还是三列/.test(JSON.stringify(got)), '改主意直接交给这件事的执行 AI，带着原来定的那条', JSON.stringify(got)?.slice(0, 400));
      check(await wait(() => !pendingNow(a.sid)) !== null && taskNow(a.id)?.status !== 'closed', '这次验收作废、事项接着做，没有结项');
      check(await until(`/你改过了[\\s\\S]*两列/.test(document.querySelector('.mine-bar')?.innerText)`), '那条标成你改过了', await text('.mine-bar'));
      const last = fs.readFileSync(path.join(data, 'decisions', acc + '.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.who === 'awen' && r.taskId === a.id && r.kind === 'decision').at(-1);
      check(last.outcome === 'overturned', '决策日志记成被推翻', JSON.stringify(last));
    }

    // 不用验收的：结项消息下面列出来，点了一样跳过去
    needAccept = false;
    const b = await story('联系页 ' + name);
    check(await wait(() => taskNow(b.id)?.status === 'closed'), `${name}：Awen 判断不用验收的直接结项`);
    await js(`location.hash = '#/sup'`);
    const box = `[...document.querySelectorAll('#sup-chat .sup-msg .mine-box')].at(-1)`;
    check(await until(`/替你定了 1 件[\\s\\S]*价目表排成三列/.test(${box}?.innerText)`), `${name}：结项消息下面写着替你定了什么`, await js(`document.querySelector('#sup-chat')?.innerText.slice(-500)`));
    await sleep(500); await shot(`mine-result-${name}.png`);
    await js(`${box}.querySelector('.mine-go').click()`);
    check(await until(`${atSpot} && /${b.id}|${b.sid}/.test(location.hash)`, 20000), `${name}：从结项消息点过去也落在当时的位置`);
    if (!mobile) {
      // 并排对照开着：右边分栏是另一份页面，点聊天里的那条，分栏里跳过去
      await js(`location.hash = '#/~/t/${a.id}'`); await sleep(1500);
      await js(`${box}.querySelector('.mine-go').click()`);
      const inPanel = (x) => `(() => { const f = [...document.querySelectorAll('iframe')].find((f) => f.src.includes('embed=1')); const document_ = f?.contentDocument; if (!document_) return false; return ((document) => ${x})(document_); })()`;
      check(await until(inPanel(atSpot) + ` && ${inPanel(`/价目表排成三列/.test(document.querySelector('.mine-bar.on')?.innerText)`)}`, 20000), 'desk：并排对照开着时，在右边分栏里跳到当时的位置', await js('location.hash'));
      await shot('mine-panel-desk.png');
    }
    await js(`location.hash = '#/sup'`); await sleep(500);
    await js(`location.hash = '#/t/${b.id}'`);
    check(await until(`/我替你定的\\s*1 件/.test(document.querySelector('.mine-bar .mine-line')?.innerText)`), `${name}：事项页顶上一行随时能查`, await text('.mine-bar'));
    await sleep(500); await shot(`mine-task-${name}.png`);
    await js(`document.querySelector('.mine-bar .mine-line').click()`);
    check(await until(atSpot, 20000), `${name}：从事项页点也跳得到`);
    await js(`document.querySelector('.mine-bar [data-mine=back]').click()`);
    check(await until(`(() => { const tl = document.querySelector('#timeline'); return tl.scrollHeight - tl.scrollTop - tl.clientHeight < 120; })()`), `${name}：返回回到最新`);
  }

  // 会话里又有别的问题等着定：改旧的那条会把新的这张卡撤掉，先不让改，卡片原样留着
  const c = await story('关于页', true);
  ev(c.sid, { kind: 'report', status: 'needs_decision', text: '要不要换域名？', options: ['换', '不换'] });
  ev(c.sid, { kind: 'result', ok: true, summary: '' });
  ev(c.sid, { kind: 'status', state: 'idle' });
  check(await wait(() => pendingNow(c.sid)?.text?.includes('换域名')), '又问了一件，等着定');
  const [it] = (await request({ t: 'mine', op: 'list', taskId: c.id })).items;
  const no = await request({ t: 'mine', op: 'change', taskId: c.id, id: it.id, text: '两列' }).then(() => '', (err) => err.message);
  check(/还有别的问题等着定/.test(no) && pendingNow(c.sid)?.text?.includes('换域名'), '这时改旧的那条：说清楚先定完再改，新问题的卡还在', no);

  await js(`location.hash = '#/todo'`); await until(`!!document.querySelector('#td-qa')`);
  await js(`document.querySelector('#td-qa').focus()`);
  await cmd('Input.insertText', { text: '问供应商要新报价' });
  await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  check(await until(`/Awen 在看放哪天/.test(document.body.innerText)`), '刚加的待办：显示“Awen 在看放哪天…”', await js(`document.body.innerText.slice(0,400)`));
  await shot('mine-todo.png');
  for (let i = 0; i < 60 && !JSON.stringify(runs).includes('问供应商要新报价'); i++) await sleep(150);
  check(JSON.stringify(runs).includes('问供应商要新报价'), '几秒内就叫醒 Awen 来排');
  check(!errs.length, '页面没有脚本错误', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.stack, log.slice(-1200)); }
console.log(`\n${ok} 通过，${bad} 失败`);
agent.close(); web.close(); chrome.kill(); await stop();
for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
