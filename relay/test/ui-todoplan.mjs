// 真浏览器 + relay：待办智能排期（12-21 用户选电脑 C + 手机 C，稿子 docs/proposals/awen-todo-plan/；
// relay/src/usertodos.ts、todowake.ts、relay/public/todos.js）。电脑端用假的（工具调用由测试代 Awen 发），真模型的端到端见 e2e-todoplan-real.mjs。
// 1. Awen 记待办带谁来干 / 前置 / 排期，plan_todos 排期、post_message 带待办卡片：聊天里出卡片，待办页周视图按天放、带理由、顶上“调了几条”能撤销；
// 2. 拖到别的天 = 你定的，Awen 再排不动它；
// 3. 和 Awen 聊这条：回到聊天，输入框上方带着待办，发出去 Awen 输入里有；待办上“聊过 ↩”跳回那条消息；
// 4. 叫醒：set_wake 到点、待办上的 wake 到点、前置做完（有变化）都会叫醒 Awen 跑一轮（不是用户的话、最后那段话不当消息发）；
// 5. 手机：日期条 + 当天的先后，点开能改排在哪天、谁来干、到点叫醒 Awen。
// 截图：out/todoplan-*.png。用法（仓库根目录）：node relay/test/ui-todoplan.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-todoplan-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300', TODO_EVENT_DELAY_MS: '600' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }, { id: 'p2', name: 'demoapp-workflow', path: '/tmp/wf', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const lastTodos = () => [...wmsgs].reverse().find((m) => m.t === 'todos')?.todos;

// 手机 App 推送通道
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const frames = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { frames.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const waitFrame = async (pred, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = frames.find(pred); if (f) return f; await sleep(30); } return null; };

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);

const tz8 = (dayAdd, h, m = 0) => { const n = new Date(Date.now() + 8 * 3600_000); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + dayAdd, h - 8, m); };
const ymd = (dayAdd) => { const n = new Date(Date.now() + 8 * 3600_000 + dayAdd * 864e5); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`; };
const sup = (pred) => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).reverse().find((e) => e.kind === 'sup_msg' && pred(e));
try {
  // 1. Awen 记待办、排期、出卡片
  wsend({ t: 'sup_send', text: '周一例会：小林明天中午前交 3.2 测试报告；发版范围我周三前定，等他报告；官网首页文案让 AI 先出一版' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const d = await call(r1.roundId, 'add_todo', { title: '小林交 3.2 测试报告', lane: 'other', who: '小林', at: `${ymd(1)} 12:00`, chase: '小林，3.2 的测试报告明天中午前能给我吗？' });
  const c = await call(r1.roundId, 'add_todo', { title: '定 App 3.2 发版范围', lane: 'ok', after: [d.data?.todo.id] });
  const b = await call(r1.roundId, 'add_todo', { title: '官网首页文案初稿', lane: 'ai', est: 20 });
  const D1 = d.data.todo.id, C1 = c.data.todo.id, B1 = b.data.todo.id;
  const pl = await call(r1.roundId, 'plan_todos', { items: [{ id: B1, day: ymd(0), order: 0, why: 'AI 能直接写，早上先开' }, { id: D1, day: ymd(1), order: 0, why: '明天中午到期' }, { id: C1, day: ymd(2), order: 0, why: '等小林的报告，后天定' }], capacity: 4, note: '按例会排了一遍' });
  check(pl.ok && pl.data.changed === 3, 'plan_todos：排了 3 条', JSON.stringify(pl));
  const pm = await call(r1.roundId, 'post_message', { title: '记下 3 条，排好了', todos: [B1, D1, C1], handled: [] });
  check(pm.ok, 'post_message 带待办卡片', JSON.stringify(pm));
  const badCard = await call(r1.roundId, 'post_message', { title: 'x', todos: ['td-nope'] });
  check(!badCard.ok && /都不存在/.test(badCard.error), '卡片里写不存在的待办：报错');
  done(r1.roundId);
  await sleep(400);
  const todos1 = lastTodos() ?? [];
  check(todos1.find((x) => x.id === C1)?.after?.[0] === D1 && todos1.find((x) => x.id === B1)?.lane === 'ai', '前置、谁来干存上了');
  check(todos1.every((x) => x.chatSeq > 0), '记下的待办都带着来源那条聊天', JSON.stringify(todos1.map((x) => x.chatSeq)));
  const meta1 = [...wmsgs].reverse().find((m) => m.t === 'todos')?.meta;
  check(meta1?.capacity === 4 && meta1?.last?.changes?.length === 3, '网页收到排期信息（一天几件、上次调了几条）', JSON.stringify(meta1));

  // 电脑：聊天卡片
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.td-ccard [data-td-row="${C1}"]')`, '聊天里出待办卡片');
  check(await ev(`(() => { const c = document.querySelector('.td-ccard'); return c.textContent.includes('3 条') && c.textContent.includes('等别人 · 小林') && c.textContent.includes('要你拍板') && !!c.querySelector('[data-td-convert="${B1}"]') && !!c.querySelector('[data-td-copy="${D1}"]'); })()`), '卡片：谁来干、AI 那条能开事项、等别人那条能复制催办话术', await ev(`document.querySelector('.td-ccard')?.textContent`));
  await sleep(300);
  await shot('out/todoplan-desk-chatcard.png');
  // 卡片上勾完成 → 表里勾上；再改回
  await click(`.td-ccard [data-td-ck="${B1}"]`);
  await sleep(700);
  check((lastTodos() ?? []).find((x) => x.id === B1)?.done === true, '在聊天卡片上勾完成');
  await until(`document.querySelector('.td-ccard [data-td-row="${B1}"]')?.classList.contains('done')`, '卡片跟着变成做完');
  wsend({ t: 'todo', op: 'done', id: B1, done: false, reqId: 'x1' });
  await sleep(300);

  // 待办页：周视图
  await click('.side-link.td-side');
  await until(`!!document.querySelector('.td-week [data-td-drop="0"] [data-td-row="${B1}"]') && !!document.querySelector('.td-week [data-td-drop="1"] [data-td-row="${D1}"]') && !!document.querySelector('.td-week [data-td-drop="2"] [data-td-row="${C1}"]')`, '周视图：每条放在 Awen 排的那天');
  check(await ev(`document.querySelectorAll('.td-week .td-dayc').length === 6 && document.querySelector('.td-week [data-td-drop="later"] .td-dh').textContent.includes('以后')`), '今天起 5 天 + 以后 · 没排上');
  check(await ev(`document.querySelector('[data-td-drop="0"] .td-cap').textContent.includes('1/4 件')`), '每天的承载量按 Awen 设的一天 4 件', await ev(`document.querySelector('[data-td-drop="0"] .td-cap')?.textContent`));
  check(await ev(`document.querySelector('[data-td-row="${C1}"]').textContent.includes('等「小林交 3.2 测试报告」') && document.querySelector('[data-td-row="${C1}"]').textContent.includes('等小林的报告，后天定')`), '卡片上有前置和排的理由');
  check(await ev(`document.querySelector('.td-banner')?.textContent.includes('调了 3 条') && document.querySelector('.td-banner').textContent.includes('按例会排了一遍')`), '顶上：Awen 调了 3 条', await ev(`document.querySelector('.td-banner')?.textContent`));
  await sleep(300);
  await shot('out/todoplan-desk-week.png');
  // 拖到别的天：你定的
  await ev(`(() => { const dt = new DataTransfer(); const src = document.querySelector('[data-td-drag="${C1}"]'); src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); const col = document.querySelector('[data-td-drop="3"] .td-cards'); col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })); col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); return 1; })()`);
  await sleep(600);
  const c2 = (lastTodos() ?? []).find((x) => x.id === C1);
  check(c2?.plan?.day === ymd(3) && c2.plan.by === 'user', '拖到别的天：存成你定的', JSON.stringify(c2?.plan));
  check(await ev(`!!document.querySelector('[data-td-drop="3"] [data-td-row="${C1}"]') && document.querySelector('[data-td-row="${C1}"]').textContent.includes('你定的')`), '卡片挪过去并标“你定的”');
  // 详情：谁来干、排在哪天、叫醒 Awen、催办话术、回到那段聊天
  await click(`[data-td-row="${D1}"] .td-bd`);
  await until(`document.getElementById('td-detail')?.classList.contains('on') && !!document.querySelector('#td-detail [data-td-lane="other"].on')`, '详情：谁来干选的是等别人');
  check(await ev(`!!document.querySelector('#td-detail [data-td-copy="${D1}"]') && !!document.querySelector('#td-detail [data-td-jump]') && !!document.querySelector('#td-detail [data-td-wake="h1"]:not([disabled])')`), '详情：催办话术能复制、能回到那段聊天、能设提前 1 小时叫醒 Awen');
  await click('#td-detail [data-td-wake="h1"]');
  await sleep(500);
  const dw = (lastTodos() ?? []).find((x) => x.id === D1)?.wake;
  check(dw && dw.at === tz8(1, 11), '设了提前 1 小时叫醒 Awen', JSON.stringify(dw));
  await sleep(300);
  await shot('out/todoplan-desk-detail.png');

  // Awen 再排：你定的不动；撤销
  wsend({ t: 'todo', op: 'replan', reqId: 'rp1' });
  const r2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '让 Awen 重新排：叫起 Awen');
  check(JSON.stringify(r2).includes('帮我把待办重新排一下') && JSON.stringify(r2).includes('用户自己定的'), '“重新排”作为你的话交给 Awen，输入里标着你定的', JSON.stringify(r2).slice(0, 300));
  const pl2 = await call(r2.roundId, 'plan_todos', { items: [{ id: C1, day: ymd(1) }, { id: D1, day: ymd(0), order: 1, why: '早点催' }] });
  check(pl2.ok && pl2.data.kept?.[0] === C1 && pl2.data.changed === 1, '你定的那条 Awen 改不动（kept）', JSON.stringify(pl2));
  done(r2.roundId);
  await until(`!!document.querySelector('[data-td-drop="0"] [data-td-row="${D1}"]') && document.querySelector('.td-banner')?.textContent.includes('调了 1 条')`, '重新排完：页面跟着变，顶上换成这次调的');
  await click('[data-td-undoplan]');
  await sleep(600);
  check((lastTodos() ?? []).find((x) => x.id === D1)?.plan?.day === ymd(1), '撤销：回到上一次的日子');

  // 3. 和 Awen 聊这条
  await click(`[data-td-row="${C1}"] .td-bd`);
  await sleep(300);
  await click(`#td-detail [data-td-talk="${C1}"]`);
  await until(`!!document.querySelector('#sup-chat footer.composer > .td-tbar') && document.querySelector('.td-tbar').textContent.includes('定 App 3.2 发版范围')`, '和 Awen 聊这条：回到聊天，输入框上方带着这条待办');
  await sleep(300);
  await shot('out/todoplan-desk-talk.png');
  await ev(`(() => { const t = document.getElementById('msg'); t.value = '这条你觉得怎么推进？'; t.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await click('#sup-chat [data-action="sup-send"]');
  const r3 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '聊这条：Awen 轮');
  check(JSON.stringify(r3).includes(`用户在待办 ${C1}`) && JSON.stringify(r3).includes('和 Awen 聊这条'), 'Awen 输入里带着是哪条待办', JSON.stringify(r3).slice(-600));
  await call(r3.roundId, 'post_message', { title: '先等报告，我先拉个表', todos: [C1] });
  done(r3.roundId);
  await sleep(500);
  check(!(await ev(`!!document.querySelector('.td-tbar')`)), '发出去后引用条收起');
  check(await ev(`[...document.querySelectorAll('#sup-chat .msg.user')].some((m) => m.querySelector('.td-qref')?.textContent.includes('定 App 3.2 发版范围'))`), '你的消息上标着“关于待办”');
  const talkSeq = (lastTodos() ?? []).find((x) => x.id === C1)?.talkSeqs?.[0];
  check(talkSeq > 0, '待办上记下聊过的那条消息', JSON.stringify((lastTodos() ?? []).find((x) => x.id === C1)));
  // 跳回去
  await click('.side-link.td-side');
  await sleep(500);
  await until(`!!document.querySelector('[data-td-row="${C1}"]')`, '回到待办页');
  if (!(await ev(`!!document.querySelector('#td-detail [data-td-ed="${C1}"]')`))) await click(`[data-td-row="${C1}"] .td-bd`);
  await sleep(300);
  await click(`#td-detail [data-td-jump="${talkSeq}"]`);
  await until(`!!document.querySelector('#sup-chat .msg.q-flash[data-seq="${talkSeq}"]')`, '“和 Awen 聊过”跳回那条消息并高亮');

  // 4. 叫醒
  wsend({ t: 'sup_send', text: '十秒后叫醒你自己，看下待办' });
  const r4 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '挂定时：Awen 轮');
  const at = new Date(Date.now() + 8 * 3600_000 + 60_000);
  const sw = await call(r4.roundId, 'set_wake', { at: `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-${String(at.getUTCDate()).padStart(2, '0')} ${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`, note: '看看小林的报告到了没' });
  const sw2 = await call(r4.roundId, 'set_wake', { daily: '09:00', kind: 'todo', note: '早上过一遍待办' });
  check(sw.ok && sw2.ok, 'set_wake：某个时间 / 每天几点', JSON.stringify([sw, sw2]));
  const lw = await call(r4.roundId, 'list_wakes', {});
  check(lw.ok && lw.data.wakes.length === 2, 'list_wakes 列得出来');
  const bw = await call(r4.roundId, 'set_wake', { daily: '9点', note: 'x' });
  check(!bw.ok && /HH:MM/.test(bw.error), 'set_wake 写错格式报错');
  done(r4.roundId);
  await sleep(400);
  check(([...wmsgs].reverse().find((m) => m.t === 'todos')?.meta?.wakes ?? []).length === 2, '网页拿到挂着的叫醒');
  await click('.side-link.td-side');
  await sleep(500);
  await click('[data-td-wakes]');
  await until(`document.getElementById('td-layer')?.dataset.kind === 'wakes' && document.getElementById('td-layer').textContent.includes('每天 09:00') && document.getElementById('td-layer').textContent.includes('早上过一遍待办')`, '“Awen 什么时候来看”列出她挂的叫醒');
  await sleep(300);
  await shot('out/todoplan-desk-wakes.png');
  await click('#td-layer [data-td-close]');
  // 前置做完 → 有变化 → 叫醒（攒 0.6 秒）
  wsend({ t: 'todo', op: 'done', id: D1, done: true, reqId: 'dn1' });
  const r5 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '前置做完：叫醒 Awen', 8000);
  const p5 = JSON.stringify(r5);
  check(p5.includes('叫醒你来看待办') && p5.includes('小林交 3.2 测试报告」做完了') && p5.includes('用户没有发消息'), '前置做完：叫醒 Awen，输入里写明是变化、不是用户的话', p5.slice(0, 600));
  agent.send(JSON.stringify({ t: 'sup_done', roundId: r5.roundId, ok: true, text: '看过了，不用调' }));
  await sleep(600);
  check(!sup((e) => e.text?.includes('看过了，不用调')), '叫醒那一轮最后那段话不当消息发到聊天');
  // 待办上的 wake 到点：把 C1 的 wake 设到 1 秒后
  wsend({ t: 'todo', op: 'update', id: C1, patch: { wake: { at: Date.now() + 1000, note: '' } }, reqId: 'wk1' });
  const r6 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '待办上的叫醒到点', 8000);
  check(JSON.stringify(r6).includes(`待办 ${C1}「定 App 3.2 发版范围」到点`), '待办上设的叫醒到点：叫醒 Awen', JSON.stringify(r6).slice(0, 500));
  await call(r6.roundId, 'post_message', { title: '发版范围的材料备好了', todos: [C1] });
  done(r6.roundId);
  await sleep(500);
  check(!!sup((e) => e.title === '发版范围的材料备好了' && e.todoCards?.[0] === C1), '叫醒那一轮用 post_message 说的话照常发');

  // 5. 手机
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/todo'; location.reload(); 1`);
  await sleep(2200);
  await until(`document.querySelectorAll('.td-strip button').length === 6 && document.querySelector('.td-strip button.on')?.textContent.startsWith('今天')`, '手机：顶上日期条，默认今天');
  check(await ev(`!!document.querySelector('.td-row[data-td-row="${B1}"] [data-td-talk="${B1}"]')`), '手机：每条右边有“和 Awen 聊”');
  await sleep(300);
  await shot('out/todoplan-phone-today.png');
  await click('.td-strip [data-td-day="3"]');
  await until(`!!document.querySelector('.td-row[data-td-row="${C1}"]')`, '点周几：看那天的（你拖过去的那条在）');
  await click(`.td-row[data-td-row="${C1}"] .td-bd`);
  await until(`document.getElementById('td-layer')?.classList.contains('on') && !!document.querySelector('#td-layer [data-td-pin]')`, '手机：点开底部弹出，能改排在哪天');
  await sleep(400);
  await shot('out/todoplan-phone-sheet.png');
  await click(`#td-layer [data-td-pin="${ymd(4)}"]`);
  await sleep(500);
  check((lastTodos() ?? []).find((x) => x.id === C1)?.plan?.day === ymd(4), '手机：点“排在哪天”就改了（你定的）');
  await click('#td-layer [data-td-close]');
  await click('.ask-seg [data-asktab="chat"]');
  await sleep(800);
  await until(`!!document.querySelector('.td-ccard')`, '手机聊天里也有待办卡片');
  await sleep(300);
  await shot('out/todoplan-phone-chat.png');
  check(fs.existsSync(path.join(data, 'todowakes')), '叫醒存盘 DATA_DIR/todowakes');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
