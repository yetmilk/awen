// 真浏览器 + 真 relay（模型的回答由测试发）：给“替你定的”点赞（relay/public/mine.js、relay/src/decisions.ts 的 like）。
// 验收卡、结项消息、事项页三处同步；取消；赞过又验收只算一次；赞过又改主意按改主意；够三次问放不放；手机和电脑两种宽度。
// 用法（在仓库根目录）：node relay/test/ui-minelike.mjs relay（手机、电脑两份同时跑；末尾加 phone / desk 只跑一份）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = process.argv[2] || 'relay', ONLY = process.argv[3];
if (!ONLY) {
  const codes = await Promise.all(['phone', 'desk'].map((x) => new Promise((r) => spawn(process.execPath, [process.argv[1], RELAY, x], { stdio: 'inherit' }).once('exit', r))));
  process.exit(codes.some((x) => x !== 0) ? 1 : 0);
}
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort(), dport = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-minelike-')), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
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

const work = [];
let needAccept = true;
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
await new Promise((r) => (agent.onopen = r));
const tell = (m) => agent.send(JSON.stringify(m));
const QS = [
  { q: '价目表用两列还是三列？', options: ['两列', '三列'], say: '用三列', class: '页面排版', for_user: { did: '价目表排成三列', why: '你说过想一屏看全', option: '三列' } },
  { q: '首页大图用实拍还是插画？', options: ['实拍', '插画'], say: '用实拍', class: '配图', for_user: { did: '首页大图用实拍照片', why: '家具看实物更有说服力', option: '实拍' } },
];
let turn = QS[0];
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'run' || m.t === 'inject') work.push(m);
  if (m.t === 'sup_run') {
    const done = (o) => tell({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(o) });
    if (m.trigger === 'accept') return done(needAccept ? { need: true, kind: 'check', basis: RULE } : { need: false, reason: '不用' });
    if (m.trigger === 'voice') return done({ title: '做完了', text: '页面已经上线。' });
    if (m.trigger === 'manager') return done(turn ? { action: 'continue', text: turn.say, reason: '照他说过的', class: turn.class, for_user: turn.for_user } : { action: 'done', summary: '页面做好了', reason: '核对过' });
  }
  if (m.reqId && m.t !== 'sup_reply') tell({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0 } : {} });
};
const RULE = '你替我做过决定的，做完必须我验收看过才结项';
tell({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, running: [], bootAt: Date.now(), projects: [{ id: 'p', name: '官网改版', path: data, isGit: true }], features: ['secretary', 'supervisor', 'lead', 'manager', 'todos', 'files', 'report_status', 'worktree', 'ruledoc', 'manager_claim', 'claim', 'accept_judge'] });
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`), msgs = [];
web.onmessage = (e) => msgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let q = 0;
const request = async (m) => { const reqId = 'q' + ++q; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 300; i++) { const r = msgs.find((x) => x.t === 'reply' && x.reqId === reqId); if (r) { if (!r.ok) throw Error(r.error); return r.data; } await sleep(25); } throw Error('没回复 ' + m.t); };
const wait = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(60)) { const v = f(); if (v) return v; } return null; };
await request({ t: 'mem_set', text: `# 通用\n- ${RULE}\n` });
const ev = (sessionId, event) => tell({ t: 'event', sessionId, event });
/** 一件事从开做到做完，中间问几次、Awen 都替他定了 */
async function story(title, qs = QS) {
  const { task } = await request({ t: 'task_create', title, text: '价目表最好一屏就能看完', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await wait(() => work.some((m) => m.sessionId === sid));
  for (const x of qs) {
    turn = x;
    const n = work.length;
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'report', status: 'needs_decision', text: x.q, options: x.options, brief: { context: '两种都做好了。', tradeoffs: ['好读', '看得全'], recommend: x.options[0], why: '稳妥' } });
    ev(sid, { kind: 'result', ok: true, summary: '' });
    ev(sid, { kind: 'status', state: 'idle' });
    if (!(await wait(() => work.slice(n).some((m) => m.sessionId === sid && JSON.stringify(m).includes(x.say))))) throw Error('Awen 没替他定');
  }
  turn = null;
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '页面做好了，已经上线。' });
  ev(sid, { kind: 'result', ok: true, summary: '' });
  ev(sid, { kind: 'status', state: 'idle' });
  return { id: task.id, sid };
}
const taskNow = (id) => msgs.filter((m) => m.t === 'tasks').at(-1)?.tasks.find((t) => t.id === id);
const pendingNow = (sid) => msgs.filter((m) => m.t === 'session' && m.session.id === sid).at(-1)?.session.pending;
const cls = (name) => msgs.filter((m) => m.t === 'classes').at(-1)?.classes.find((c) => c.name === name);
const recs = (id) => { const m = new Map(); for (const l of fs.readFileSync(path.join(data, 'decisions', acc + '.jsonl'), 'utf8').trim().split('\n')) { const r = JSON.parse(l); m.set(r.id, r); } return [...m.values()].filter((r) => r.who === 'awen' && r.taskId === id && r.via === 'pending'); };
const text = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
/** 真点：按按钮中间的位置派发鼠标事件 */
async function tap(sel) {
  const p = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
  if (!p) throw Error('没有 ' + sel);
  for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  return p;
}
const btn = (box, id) => `${box} .mine-like[data-id="${id}"]`;
const pressed = (sel) => `document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-pressed')`;
const noOverflow = `document.documentElement.scrollWidth <= innerWidth`;

process.on('exit', () => { if (bad) console.log(log.slice(-1500)); });
try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  for (const [name, w, h, mobile] of [['phone', 390, 844, true], ['desk', 1280, 800, false]].filter((x) => x[0] === ONLY)) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    needAccept = true;
    const a = await story('价目表页 ' + name);
    check(await wait(() => pendingNow(a.sid)?.options?.includes('验收通过')), `${name}：做完停下等他验收`);
    await cmd('Page.navigate', { url: base + '/' }); await sleep(700); await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
    await js(`location.hash = '#/needs'; location.reload(); 1`);
    const card = `[data-dcard="${a.sid}"]`, [x, y] = recs(a.id);
    check(await until(`document.querySelectorAll('${card} .mine-like').length === 2`), `${name}：验收卡上每一条旁边一个赞`, await text(card));
    const base0 = cls('页面排版')?.n ?? 0;
    const p = await tap(btn(card, x.id));
    check(p.w >= 44 && p.h >= 44, `${name}：点得准（44×44）`);
    check(await until(`${pressed(btn(card, x.id))} === 'true' && ${pressed(btn(card, y.id))} === 'false'`) && (await js('location.hash')).startsWith('#/needs'), `${name}：只赞了这一条，没有跳走`);
    check(await wait(() => recs(a.id)[0].like && !recs(a.id)[0].like.off && cls('页面排版')?.n === base0 + 1) && !cls('配图')?.n, `${name}：日志记上、只那一类加一次`, JSON.stringify(cls('页面排版')));
    check(!!pendingNow(a.sid)?.options?.includes('验收通过'), `${name}：点赞不影响验收卡`);
    check(await js(noOverflow), `${name}：没有横向溢出`);
    await sleep(400); await shot(`minelike-card-${name}.png`);
    // 事项页
    await js(`location.hash = '#/t/${a.id}'`);
    await until(`!!document.querySelector('.mine-bar .mine-line')`);
    await js(`document.querySelector('.mine-bar .mine-line').click()`);
    check(await until(`${pressed(btn('#mine-dlg', x.id))} === 'true' && ${pressed(btn('#mine-dlg', y.id))} === 'false'`), `${name}：事项页的列表里同步显示已赞`, await text('#mine-dlg'));
    await sleep(400); await shot(`minelike-task-${name}.png`);
    await tap(btn('#mine-dlg', x.id));
    check(await wait(() => recs(a.id)[0].like?.off && cls('页面排版')?.n === base0), `${name}：再点一下取消，计数撤回`, JSON.stringify(cls('页面排版')));
    // 连着点三下（前一下还没回来）：以最后一次为准
    for (let i = 0; i < 3; i++) await tap(btn('#mine-dlg', x.id));
    check(await until(`${pressed(btn('#mine-dlg', x.id))} === 'true'`) && await wait(() => !recs(a.id)[0].like.off && cls('页面排版')?.n === base0 + 1), `${name}：连着快点，最后是赞着就算赞、只算一次`);
    await js(`document.querySelector('#mine-dlg .mine-go[data-id="${x.id}"]').click()`);
    check(await until(`${pressed(btn('.mine-bar.on', x.id))} === 'true'`), `${name}：看这一条的时候顶上也是已赞`, await text('.mine-bar'));
    check(await js(noOverflow), `${name}：顶上那行没有溢出`);
    await sleep(400); await shot(`minelike-spot-${name}.png`);
    if (mobile) {
      await js(`location.hash = '#/needs'`); await until(`!!document.querySelector('${card} .mine-like')`);
      const n1 = cls('页面排版')?.n;
      await js(`[...document.querySelectorAll('${card} .pcard-actions button')].find((b) => b.textContent.includes('验收通过')).click()`);
      check(await wait(() => taskNow(a.id)?.status === 'closed'), '验收通过：结项');
      check(await wait(() => recs(a.id)[0].outcome === 'confirmed' && cls('配图')?.n === 1) && n1 === 1 && cls('页面排版')?.n === 1, '赞过又验收通过：只算一次；没赞的那条按验收算一次', JSON.stringify([cls('页面排版'), cls('配图')]));
    } else {
      // 赞过又改主意
      await js(`document.querySelector('.mine-bar [data-mine=one]').click()`);
      await until(`!!document.querySelector('#mine-dlg [data-mine=pick]')`);
      await js(`document.querySelector('#mine-dlg [data-mine=pick]').click()`);
      await js(`document.querySelector('#mine-dlg .mine-f').requestSubmit()`);
      check(await wait(() => recs(a.id)[0].outcome === 'overturned'), '赞过又改主意：记成推翻');
      check(await wait(() => !recs(a.id)[0].like && cls('页面排版')?.n === 0) && await until(`!document.querySelector('.mine-like[data-id="${x.id}"]') && /你改过了/.test(document.querySelector('.mine-bar')?.innerText)`), '以改主意为准：赞没了、连着的次数断了', JSON.stringify(cls('页面排版')));
      const err = await request({ t: 'mine', op: 'like', taskId: a.id, id: x.id, on: true }).then(() => '', (e) => e.message);
      check(/已经改过/.test(err), '改过的那条不能再赞', err);
    }
    // 不用验收的：结项消息
    needAccept = false;
    const b = await story('联系页 ' + name);
    check(await wait(() => taskNow(b.id)?.status === 'closed'), `${name}：直接结项`);
    await js(`location.hash = '#/sup'`);
    const box = '#sup-chat .sup-msg .mine-box', [bx, by] = recs(b.id);
    check(await until(`document.querySelectorAll('.mine-like[data-task="${b.id}"]').length === 2`), `${name}：结项消息里每条一个赞`);
    await sleep(500);
    await tap(btn(box, by.id));
    check(await wait(() => recs(b.id)[1].like) && await until(`${pressed(btn(box, by.id))} === 'true'`), `${name}：在结项消息里点赞`);
    await sleep(400); await shot(`minelike-result-${name}.png`);
    await js('location.reload(); 1'); await sleep(800);
    check(await until(`${pressed(btn(box, by.id))} === 'true' && ${pressed(btn(box, bx.id))} === 'false'`), `${name}：刷新以后还在`);
    // 别处取消了，开着的聊天跟着变
    await request({ t: 'mine', op: 'like', taskId: b.id, id: by.id, on: false });
    check(await until(`${pressed(btn(box, by.id))} === 'false'`), `${name}：别的设备上取消，这边跟着变`);
    await request({ t: 'mine', op: 'like', taskId: b.id, id: by.id, on: true });
    await js(`location.hash = '#/t/${b.id}'`); await until(`!!document.querySelector('.mine-bar .mine-line')`);
    await js(`document.querySelector('.mine-bar .mine-line').click()`);
    check(await until(`${pressed(btn('#mine-dlg', by.id))} === 'true'`), `${name}：结项以后事项页里也是已赞`);
    await js(`document.querySelector('#mine-dlg').close()`);
  }
  if (ONLY === 'phone') {
  // 够三次：在待你处理里问；取消一个就收回去
  const c = await story('关于页', [QS[1]]); await wait(() => taskNow(c.id)?.status === 'closed');
  const [cx] = recs(c.id);
  await request({ t: 'mine', op: 'like', taskId: c.id, id: cx.id, on: true });
  check(await wait(() => cls('配图')?.offer), '连着认可够三次：问放不放', JSON.stringify(cls('配图')));
  await js(`location.hash = '#/needs'`);
  check(await until(`/都同意我的[\\s\\S]*以后我直接定/.test(document.querySelector('.tg-offer')?.innerText)`), '「待你处理」里问要不要以后交给她');
  await request({ t: 'mine', op: 'like', taskId: c.id, id: cx.id, on: false });
  check(await wait(() => !cls('配图')?.offer) && await until(`!document.querySelector('.tg-offer')`), '取消那个赞：不问了', JSON.stringify(cls('配图')));
  // 没替他定过的：没有这块
  const z = await story('没有要定的', []); await wait(() => taskNow(z.id)?.status === 'closed');
  await js(`location.hash = '#/sup'`); await sleep(1200);
  check(!(await js(`!!document.querySelector('.mine-like[data-task="${z.id}"], .mine-go[data-task="${z.id}"]')`)), '没替他定过的没有这块，也没有赞');
  }
  check(!errs.length, '页面没有脚本错误', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.stack, log.slice(-1200)); }
console.log(`\n${ok} 通过，${bad} 失败`);
agent.close(); web.close(); chrome.kill(); await stop();
for (const d of [data, prof]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
