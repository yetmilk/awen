// 真浏览器 + 真 relay（模型的回答由测试发）：约分工、一起过规矩一句一句聊（relay/src/together.ts、relay/public/together.js）。
// 电脑端认不得 rules_review（等于没有能接话的 AI）时不开始 → 接上了才开始 → 点按钮、打字岔开、打字答都接得住 → 过完能改回原样；
// 待你处理的卡片上说这类事归谁定 → 第三次照推荐当场问放不放 → 放了进规矩 → 他改一次主意就收回；夜里不自己改规矩。
// 用法（仓库根目录）：node relay/test/ui-together.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort(), dport = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-tg-')), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const base = `http://127.0.0.1:${port}`;
let relay, log = '', ok = 0, bad = 0;
const start = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0',
      TOGETHER_IDLE_MS: '0', TOGETHER_IDLE_NEW_MS: '0', TOGETHER_TICK_MS: '300', SUPERVISOR_CONSOLIDATE_AT: '00:00', SUPERVISOR_CONSOLIDATE_WINDOW_MIN: '1440', SUPERVISOR_CONSOLIDATE_CHECK_MS: '500' } });
  for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); return; } catch { await sleep(200); } }
};
const stop = async () => { const p = relay; p.kill(); await new Promise((r) => (p.exitCode === null ? p.once('exit', r) : r())); };
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const wait = async (f, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(60)) { const v = await f(); if (v) return v; } return null; };
const login = async () => (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
await start();
await login();
const acc = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts[0].id;
await stop();
// 编的示例数据：两次照推荐选过的“换图、换字”，三次照推荐的“文案小改”，一条攒着的改动
const H = 3600_000, CLS = '官网改版｜官网换图、换字';
const row = (id, h, x) => JSON.stringify({ id, at: Date.now() - h * H, who: 'user', kind: 'decision', via: 'pending', project: '官网改版', options: ['实拍图', '插画'], recommend: '实拍图', result: 'picked', choice: '实拍图', doneAt: Date.now() - h * H + 1000, ...x });
fs.mkdirSync(path.join(data, 'decisions'), { recursive: true });
fs.writeFileSync(path.join(data, 'decisions', acc + '.jsonl'), [row('a1', 30, { question: '首页用哪张图', cls: CLS }), row('a2', 20, { question: '详情页用哪张图', cls: CLS }),
  ...[9, 8, 7].map((h, i) => row('b' + i, h, { question: '错别字改不改 ' + i }))].join('\n') + '\n');
fs.writeFileSync(path.join(data, 'together.json'), JSON.stringify({ [acc]: { legacy: true, cls: {}, pending: [{ id: 'p1', section: '通用', line: '汇报先说结论，300 字以内', replaces: ['汇报先说结论', '汇报别超过 300 字'], why: '两条说的是一件事', at: 1 }] } }));
await start();
const me = await login();
const runs = [], work = [], habits = [];
let agent, reply = null;
const FEATS = ['secretary', 'supervisor', 'lead', 'manager', 'todos', 'files', 'report_status', 'worktree', 'ruledoc', 'manager_claim', 'claim', 'accept_judge', 'sup_memory', 'awen_habits', 'rule_merge', 'rule_edit'];
const tell = (m) => agent.send(JSON.stringify(m));
async function connect(features) {
  agent?.close(); await sleep(200);
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  await new Promise((r) => (agent.onopen = r));
  agent.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'run' || m.t === 'inject') work.push(m);
    if (m.t === 'sup_reply') return void calls.get(m.reqId)?.(m);
    if (m.t === 'sup_run') {
      const done = (o) => tell({ t: 'sup_done', roundId: m.roundId, ok: true, text: typeof o === 'string' ? o : JSON.stringify(o) });
      if (m.trigger === 'voice') return done({ skip: true });
      if (m.trigger === 'habits') {
        habits.push(m.prompt);
        const o = JSON.parse(m.prompt);
        return done(o.review ? { edits: [{ op: 'delete', ids: [/\[([0-9a-f]{8})\] 12-20 前先别上线/.exec(o.rules)?.[1]], why: '日期已经过了' }], classes: [{ name: '文案小改', ids: o.decisions.filter((x) => /错别字/.test(x.question)).map((x) => x.id) }] } : { edits: [], products: [] });
      }
      if (m.trigger === 'manager') return done(m.prompt.includes('替他定') ? { action: 'continue', text: '用实拍图', reason: '放给我了', class: '官网换图、换字', for_user: { did: '活动页用实拍图', why: '这类放给我了', option: '实拍图' } } : { action: 'ask', question: 'x', options: ['实拍图', '插画'], recommended: 0, reason: '要他定', class: '官网换图、换字' });
      runs.push(m);
      if (m.trigger === 'user' && reply) return reply(m, done);
      if (m.trigger === 'user') return done('');
    }
    if (m.reqId) tell({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0 } : {} });
  };
  tell({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, running: [], bootAt: Date.now(), projects: [{ id: 'p', name: '官网改版', path: data, isGit: true }], features });
}
const calls = new Map(); let cq = 0;
const tool = (m, name, args) => new Promise((r) => { const reqId = 'c' + ++cq; calls.set(reqId, r); tell({ t: 'sup_call', roundId: m.roundId, reqId, tool: name, args }); });

const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${me.token}`), msgs = [];
let sup;
web.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (m.t === 'state') sup = m.supervisor?.id ?? sup; };
await new Promise((r) => (web.onopen = r));
let q = 0;
const request = async (m) => { const reqId = 'q' + ++q; web.send(JSON.stringify({ ...m, reqId })); const r = await wait(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId)); if (!r?.ok) throw Error(r?.error ?? '没回复 ' + m.t); return r.data; };
const doc = async () => (await request({ t: 'mem_get' })).text;
const DOC = '# 通用\n- 汇报先说结论\n- 汇报别超过 300 字\n- 12-20 前先别上线\n- 官网截图发手机版的（12-22）\n- 每周日 20:00 一起过一遍规矩，没什么可过的就不叫我。\n';
await request({ t: 'mem_set', text: DOC });
const chat = () => msgs.filter((m) => m.t === 'events' && m.sessionId === sup).flatMap((m) => m.events);

const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const wsUrl = await wait(async () => { try { return (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} });
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let n = 0; const pend = new Map(), errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++n; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = (x, ms = 10000) => wait(() => js(x), ms);
const shot = async (f) => { await sleep(500); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/' + f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
const LAST = `[...document.querySelectorAll('#timeline .sup-msg[data-tg]:not(.tg-gone):not(.tg-done)')].at(-1)`;
const lastText = () => js(`${LAST}?.innerText ?? ''`);
const shown = async (re, name) => check(await wait(async () => re.test(await lastText())), name, await lastText());
const tap = (label) => js(`(() => { const b = [...${LAST}.querySelectorAll('.sup-opts button')].find((x) => x.innerText.trim() === ${JSON.stringify(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
const size = async (w, h, mobile) => { await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile }); };
const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; location.reload(); 1`); await sleep(1500); };
process.on('exit', () => { if (bad) console.log(log.slice(-2500)); });
try {
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await size(390, 844, true);
  await cmd('Page.navigate', { url: base + '/' }); await sleep(700);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(me.token)}); 1`);
  await go('#/');
  await connect(FEATS);
  await sleep(3000);
  check(!chat().some((e) => e.together), '没有能接话的 AI 时不开始');
  check(!runs.some((r) => r.trigger === 'consolidate') && (await doc()) === DOC.trim(), '夜里不自己整理规矩了');
  await connect([...FEATS, 'rules_review']);
  await shown(/第一次一起过一遍规矩[\s\S]*一共 5 条/, 'AI 接上了才开始：先看一遍再开口');
  check(habits.length === 1 && JSON.parse(habits[0]).review === true, '开始前只看了一遍');
  await shot('together-open-phone.png');
  await tap('开始');
  await shown(/第 1 条，共 5 条[\s\S]*最近新记了 1 条[\s\S]*官网截图发手机版的/, '新记的合着问');
  await tap('一起留着');
  await shown(/这 2 条想合成一条[\s\S]*两条说的是一件事/, '想改的附上原文和理由');
  check(await js(`document.querySelectorAll('.tg-done').length === 2`), '答过的收成一行');
  check((await doc()).includes('汇报别超过 300 字'), '没点头前没动规矩');
  await shot('together-edit-phone.png');
  // 不按套路来：说别的事
  const send = (t) => js(`request({ t: 'sup_send', text: ${JSON.stringify(t)} }, 15000).then(() => 1, () => 0)`);
  reply = async (m, done) => { reply = null; await tool(m, 'post_message', { text: '官网昨晚没报错，一切正常。' }); await tool(m, 'rules_review', { action: 'show' }); done(''); };
  let seen = runs.length;
  await send('先等下，官网昨晚有没有报错？');
  check(await wait(() => runs.slice(seen).some((r) => /正在和用户一起过规矩[\s\S]*现在问的是：第 2 句/.test(r.prompt))), '岔开话题：Awen 知道现在问到哪');
  check(await until(`(() => { const t = document.querySelector('#timeline'); const all = [...t.querySelectorAll('.sup-msg:not([hidden])')]; return all.at(-1).innerText.includes('想合成一条') && all.some((x) => x.innerText.includes('一切正常')); })()`), '先回他问的，再把刚才那条放回最下面');
  check(await js(`[...document.querySelectorAll('#timeline .sup-msg:not([hidden])')].filter((x) => x.innerText.includes('想合成一条')).length === 1`), '同一条只显示一份');
  // 不点按钮，打字改
  let res;
  reply = async (m, done) => { reply = null; res = await tool(m, 'rules_review', { action: 'answer', text: '汇报先说结论，短一点，300 字左右' }); await tool(m, 'post_message', { text: '按你说的改了。' }); done(''); };
  await send('合可以，但写成 300 字左右，别写死');
  await shown(/想删掉[\s\S]*12-20 前先别上线[\s\S]*日期已经过了/, '打字答也落进去，说完接着问下一条');
  check(res?.ok && (await doc()).includes('汇报先说结论，短一点，300 字左右') && !(await doc()).includes('汇报别超过'), '写进规矩的是他说的那句', JSON.stringify(res));
  await tap('删掉');
  await shown(/「文案小改」你连着 3 次都同意我的/, '旧的决定归了类，够次数的问放不放');
  await tap('你直接定');
  await shown(/多久一起过一次/, '第一次过完问多久一次');
  await tap('隔周日 20:00');
  await shown(/过完了，都记进规矩了/, '收尾');
  const after = await doc();
  check(/# 项目：官网改版\n- 文案小改，Awen 直接定。/.test(after) && after.includes('隔周日 20:00 一起过') && !after.includes('12-20 前'), '结果都在规矩里', after);
  check(await js(`document.documentElement.scrollWidth <= innerWidth`), '手机没有横向溢出');
  await shot('together-end-phone.png');
  await size(1280, 800, false); await go('#/sup');
  check(await until(`document.querySelectorAll('.tg-done').length >= 6 && !!${LAST}`), '电脑上重新打开：答过的一样收着');
  await shot('together-end-desk.png');
  await tap('改回原样');
  check(await wait(async () => (await doc()) === DOC.trim()), '改回原样：规矩和过之前一模一样', await doc());

  // ---- 待你处理的卡片 ----
  const ev = (sessionId, event) => tell({ t: 'event', sessionId, event });
  const story = async (title, question, ask) => {
    const { task } = await request({ t: 'task_create', title, text: title, projectId: 'mac/p', machineId: 'mac' });
    const sid = task.sessionIds[0];
    await wait(() => work.some((m) => m.sessionId === sid));
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'report', status: 'needs_decision', text: question, options: ['实拍图', '插画'], brief: { context: '两张都做好了。', tradeoffs: ['真实', '活泼'], recommend: '实拍图', why: '和首页一致' } });
    ev(sid, { kind: 'result', ok: true, summary: '' }); ev(sid, { kind: 'status', state: 'idle' });
    if (ask) await wait(() => msgs.some((m) => m.t === 'session' && m.session.id === sid && m.session.pending?.cls));
    return { id: task.id, sid };
  };
  const a = await story('活动页改图', '活动页用哪张图？', true);
  await go('#/needs');
  check(await until(`!!document.querySelector('[data-dcard="${a.sid}"]')`) && !(await js(`document.querySelector('.tg-line') || /还在问你/.test(document.querySelector('.needs-page').innerText)`)), '卡片上不写归谁定');
  await shot('together-card-desk.png');
  await size(390, 844, true); await go('#/needs'); await until(`!!document.querySelector('[data-dcard]')`); await shot('together-card-phone.png');
  await js(`[...document.querySelectorAll('[data-dcard="${a.sid}"] button')].find((b) => b.innerText.trim() === '实拍图').click()`);
  check(await until(`/连着 3 次都同意我的[\\s\\S]*官网换图、换字/.test(document.querySelector('.tg-offer')?.innerText)`), '第三次照推荐选完，当场问放不放');
  check(await js(`typeof needsCount !== 'function' || needsCount() === 0`), '不算件数、不加红点');
  await shot('together-offer-phone.png');
  await js(`document.querySelector('[data-tg-give="1"]').click()`);
  check(await wait(async () => (await doc()).includes('官网换图、换字，Awen 直接定。')), '点了放：写进规矩');
  check(await until(`!document.querySelector('.tg-offer')`), '问完就收起来');

  // ---- 放了以后改一次就收回 ----
  const b = await story('详情页改图', '替他定：详情页用哪张图？', false);
  check(await wait(() => work.some((m) => m.sessionId === b.sid && JSON.stringify(m).includes('用实拍图'))), '放了的这类 Awen 直接定');
  ev(b.sid, { kind: 'status', state: 'running' });
  const { items } = await request({ t: 'mine', op: 'open', taskId: b.id });
  await request({ t: 'mine', op: 'change', taskId: b.id, id: items[0].id, text: '用插画' });
  check(await wait(async () => (await doc()).includes('官网换图、换字，先问我。')), '改一次主意：规矩里收回来了');
  await go('#/');
  check(await until(`/这类我先收回来，下次先问你/.test(document.querySelector('#timeline')?.innerText)`), '聊天里说一声');
  await shot('together-back-phone.png');
  await js(`[...document.querySelectorAll('.sup-opts button')].find((x) => x.innerText.includes('只改这次')).click()`);
  check(await wait(async () => (await doc()).includes('官网换图、换字，Awen 直接定。')), '点只改这次：还是 Awen 定');
  check(!errs.length, '页面没有报错', errs);
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`${ok} 通过 ${bad} 失败`);
chrome.kill(); relay.kill(); agent?.close();
setTimeout(() => process.exit(bad ? 1 : 0), 500);
