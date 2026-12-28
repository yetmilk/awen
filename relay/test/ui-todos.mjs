// 真浏览器 + 端到端：待办（12-21 用户选电脑 A + 手机 A，同日改成智能排期的电脑 C + 手机 C：按天排，relay/src/usertodos.ts + relay/public/todos.js；排期 / 叫醒的专门测试在 ui-todoplan.mjs）。
// 1. Awen 的工具：add_todo / list_todos / update_todo / done_todo（时间按账号时区），之后每轮 Awen 输入里带着没做完的待办；
// 2. 手机：Awen 页顶上“聊天｜待你处理｜待办”三段，待办页一句话添加（明晚8点 / #项目 / @负责人）、点开底部抽屉编辑、勾完成、转成事项（话发给 Awen）；
// 3. 电脑：左栏“待办”入口（今天要办的件数），整页清单 + 右侧详情栏，删除可撤销；
// 4. 到点提醒：推送（tag td:<id>，level ask）+ 页面上弹卡片，点完成清掉推送。
// 截图：out/todos-*.png。用法（在仓库根目录）：node relay/test/ui-todos.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-todos-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300' };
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

// 东八区的“明天 20:00”
const tz8 = (dayAdd, h, m = 0) => { const n = new Date(Date.now() + 8 * 3600_000); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + dayAdd, h - 8, m); };
const ymd = (dayAdd) => { const n = new Date(Date.now() + 8 * 3600_000 + dayAdd * 864e5); return `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}-${String(n.getUTCDate()).padStart(2, '0')}`; };

try {
  // 1. Awen 用工具记待办（用户贴了会议纪要）
  wsend({ t: 'sup_send', text: '周一例会记一下待办：跟小何对工单权限明晚 8 点前；音效外包报价小郑负责' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const a1 = await call(sec.roundId, 'add_todo', { title: '跟小何对一下工单系统后台权限', at: `${ymd(1)} 20:00`, remind: true, project: 'demoapp-workflow', from: '周一例会' });
  const a2 = await call(sec.roundId, 'add_todo', { title: 'mygame 音效外包报价', who: '小郑', project: 'mygame', from: '周一例会' });
  const a3 = await call(sec.roundId, 'add_todo', { title: '电脑端安装包签名证书续期', at: `${ymd(-1)} 18:00` });
  check(a1.ok && a1.data.todo.at === `${ymd(1)} ${['日', '一', '二', '三', '四', '五', '六'].map((d) => '周' + d)[new Date(tz8(1, 20)).getUTCDay()]} 20:00` && a2.ok && a3.ok, 'add_todo：时间按账号时区（东八区）', JSON.stringify([a1, a2]));
  const bad1 = await call(sec.roundId, 'add_todo', { title: 'x', at: '明晚' });
  check(!bad1.ok && /认不出/.test(bad1.error), 'add_todo：认不出的时间报错，不乱存');
  const l1 = await call(sec.roundId, 'list_todos', {});
  check(l1.ok && l1.data.total === 3, 'list_todos 查得到', JSON.stringify(l1.data));
  await call(sec.roundId, 'post_message', { title: '记好了，3 条进了待办' });
  done(sec.roundId);
  await sleep(300);
  check(lastTodos()?.length === 3, '网页收到整张表（todos 广播）');
  const T1 = a1.data.todo.id, T2 = a2.data.todo.id, T3 = a3.data.todo.id;

  // 下一轮 Awen 输入里带着没做完的待办
  wsend({ t: 'sup_send', text: '我今天还有啥要办的' });
  const sec2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第二轮');
  const p2 = JSON.stringify(sec2);
  check(p2.includes('用户的待办') && p2.includes(T1) && p2.includes('小郑 负责'), '每轮 Awen 输入里带着没做完的待办（id、时间、负责人）', p2.slice(0, 400));
  await call(sec2.roundId, 'post_message', { title: '今天就一件过期的证书续期' });
  done(sec2.roundId);

  // 2. 手机
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.ask-seg.t4 [data-asktab="todo"]')`, '手机 Awen 页顶上四段：聊天｜待你处理｜待办｜收件箱（12-21 收件箱定稿手机 A）');
  check(await ev(`document.querySelector('.ask-seg [data-asktab="todo"] .td-n')?.textContent === '1'`), '待办标签上是今天要办 / 过期的件数（1）', await ev(`document.querySelector('.ask-seg')?.outerHTML`));
  await shot('out/todos-phone-chat.png');
  const fits = (sel) => `(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((a) => a.offsetParent); return els.length > 0 && els.every((a) => { const sp = a.querySelector('span'); const r = sp.getBoundingClientRect(), lh = parseFloat(getComputedStyle(sp).lineHeight) || parseFloat(getComputedStyle(sp).fontSize) * 1.6; return a.scrollWidth <= a.clientWidth + 1 && r.height <= lh + 1 && sp.scrollWidth <= sp.clientWidth + 1; }); })()`;
  check(await ev(`document.querySelector('.ask-seg [data-asktab="todo"] span').textContent === '待办'`), '手机顶栏第三段叫“待办”（四段时缩短，和“待你处理”分开）');
  check(await ev(fits('.ask-seg a')), '390 宽：三段标签都不折行、不溢出', await ev(`[...document.querySelectorAll('.ask-seg a')].map((a) => a.textContent + ':' + a.scrollWidth + '/' + a.clientWidth + ' h' + a.querySelector('span').getBoundingClientRect().height).join(' ')`));
  const hl = await ev('history.length');
  await click('.ask-seg [data-asktab="todo"]');
  await until(`location.hash === '#/todo' && !!document.querySelector('.td-row[data-td-row="${T3}"]')`, '点过去：待办（今天那天，过期的也在今天）');
  check(await ev('history.length') === hl, '标签之间切换不叠历史');
  check(await ev(`(() => { const b = [...document.querySelectorAll('.td-strip button')].map((x) => x.firstChild.textContent); return b.length === 6 && b[0] === '今天' && b[1] === '明天' && b[5] === '以后'; })()`) && await ev(`document.querySelector('.td-row[data-td-row="${T3}"]').textContent.includes('排的日子过了')`), '按天排：顶上日期条（今天…以后），过期的放今天并标出来');
  check(await ev(`document.querySelector('.ask-seg.t4.t [data-asktab="todo"]').classList.contains('on')`), '标签切到待办');
  // 一句话添加
  await ev(`(() => { const i = document.getElementById('td-qa'); i.value = '后天 15:30 跟林小雨对提审材料 #demoapp @林小雨'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check(await ev(`document.getElementById('td-qh').textContent.includes('15:30') && document.getElementById('td-qh').textContent.includes('demoapp-workflow') && document.getElementById('td-qh').textContent.includes('林小雨 负责')`), '打字时预览解析出的时间、项目、负责人', await ev(`document.getElementById('td-qh').textContent`));
  await ev(`document.getElementById('td-qa').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); 1`);
  await sleep(500);
  const added = (lastTodos() ?? []).find((x) => /提审材料/.test(x.title));
  check(added && added.title === '跟林小雨对提审材料' && added.project === 'demoapp-workflow' && added.who === '林小雨' && added.remind === true && added.at === tz8(2, 15, 30), '回车添加：存进去的标题、项目、负责人、时间、提醒都对', JSON.stringify(added));
  await until(`!!document.querySelector('.td-row[data-td-row="${added?.id}"]')`, '新加的那条出现在清单里');
  await sleep(500);
  await shot('out/todos-phone-list.png');
  // 点开底部抽屉编辑（没时间的在“以后”那天）
  await click('.td-strip [data-td-day="later"]');
  await sleep(200);
  await click(`.td-row[data-td-row="${T2}"] .td-bd`);
  await until(`document.getElementById('td-layer')?.classList.contains('on') && !!document.querySelector('#td-layer [data-td-ed="${T2}"]')`, '点开：底部弹出编辑');
  await ev(`(() => { const t = document.querySelector('#td-layer .td-no'); t.value = '小郑下周给报价，先问两家'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(900);
  check((lastTodos() ?? []).find((x) => x.id === T2)?.note === '小郑下周给报价，先问两家', '改备注：停手就存上', JSON.stringify((lastTodos() ?? []).find((x) => x.id === T2)));
  await click(`#td-layer [data-td-when="tonight"]`);
  await sleep(500);
  const t2 = (lastTodos() ?? []).find((x) => x.id === T2);
  check(t2?.at && t2.remind === true && new Date(t2.at).getMinutes() === 0, '点“今晚 8 点”：定了时间、开了提醒', JSON.stringify(t2));
  await sleep(300);
  await shot('out/todos-phone-sheet.png');
  // 转成事项
  await click(`#td-layer [data-td-convert="${T2}"]`);
  await until(`document.getElementById('td-layer')?.dataset.kind === 'td-cv' && !!document.getElementById('td-say')`, '转成事项：弹出要发给 Awen 的话');
  check(await ev(`document.getElementById('td-say').value.includes('音效外包报价') && document.getElementById('td-cvp').value === 'mygame'`), '话里预填了标题和备注，项目带上', await ev(`document.getElementById('td-say').value`));
  await sleep(400);
  await shot('out/todos-phone-convert.png');
  await click(`[data-td-convert-go="${T2}"]`);
  const sec3 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '转成事项：Awen 被叫起来');
  check(JSON.stringify(sec3).includes('音效外包报价') && JSON.stringify(sec3).includes(`待办 id：${T2}`), '这段话作为用户的话交给 Awen（带待办 id）');
  await sleep(300);
  check(!!(lastTodos() ?? []).find((x) => x.id === T2)?.convertAt, '待办上记下“交给 Awen 了”');
  const ct = await call(sec3.roundId, 'create_task', { title: '音效外包报价', text: '问两家音效外包报价', project: 'mygame' });
  await sleep(300);
  check(ct.data?.taskId && (lastTodos() ?? []).find((x) => x.id === T2)?.taskId === ct.data.taskId, 'Awen 在这一轮开了事项：系统按话里的待办 id 自动关联上', JSON.stringify((lastTodos() ?? []).find((x) => x.id === T2)));
  const lk = await call(sec3.roundId, 'update_todo', { id: T2, taskId: ct.data?.taskId });
  check(lk.ok && /音效外包报价/.test(lk.data.todo.task), 'update_todo 也能关联事项', JSON.stringify(lk));
  done(sec3.roundId);
  await click('.td-strip [data-td-day="0"]');
  await until(`!!document.querySelector('.td-row[data-td-row="${T2}"] .td-task[href^="#/t/"]')`, '清单上这条显示事项号（今晚 8 点，在今天）');
  // 勾完成
  await click(`.td-row[data-td-row="${T3}"] [data-td-ck]`);
  await sleep(800);
  check((lastTodos() ?? []).find((x) => x.id === T3)?.done === true, '勾完成：存上了');
  check(await ev(`!document.querySelector('.td-list .td-row[data-td-row="${T3}"]') || document.querySelector('.td-row[data-td-row="${T3}"]').classList.contains('done')`), '勾掉的那条挪到已完成');

  // 3. 电脑
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.side-link.td-side')`, '电脑：左栏有“待办”入口');
  check(await ev(`(() => { const a = document.querySelector('.side-link.ask-side'), b = document.querySelector('.side-link.td-side'); return !!a && a.nextElementSibling === b; })()`), '“待办”就在“待你处理”下面');
  check(await ev(`getComputedStyle(document.querySelector('.ask-seg')).display === 'none'`), '电脑不显示手机的三段标签');
  check(await ev(`document.querySelector('.side-link.td-side span').textContent === '待办 / 备忘录'`), '电脑左栏入口叫“待办 / 备忘录”');
  check(await ev(fits('.side-link.td-side, .side-link.ask-side')), '1280 宽：左栏入口不折行、不溢出', await ev(`(() => { const a = document.querySelector('.side-link.td-side'); return a.outerHTML + ' ' + a.scrollWidth + '/' + a.clientWidth; })()`));
  await click('.side-link.td-side');
  await until(`location.hash === '#/todo' && !!document.querySelector('.td-root.desk .td-qadd') && document.querySelector('.side-link.td-side').classList.contains('active')`, '电脑：点入口换成待办整页（顶上快速添加）');
  await click(`[data-td-row="${T1}"] .td-bd`);
  await until(`document.getElementById('td-detail')?.classList.contains('on') && !!document.querySelector('#td-detail [data-td-ed="${T1}"]')`, '点一条：右侧详情栏');
  await sleep(500);
  await shot('out/todos-desk.png');
  // 转成事项弹窗（居中）
  await click(`#td-detail [data-td-convert="${T1}"]`);
  await until(`document.getElementById('td-layer')?.classList.contains('center')`, '电脑：转成事项是居中的弹窗');
  await sleep(400);
  await shot('out/todos-desk-convert.png');
  await click('#td-layer [data-td-close]');
  // 删除可撤销
  await click(`[data-td-row="${added.id}"] .td-bd`);
  await sleep(300);
  await ev(`document.querySelector('#td-detail [data-td-del="${added.id}"]').click(); 1`);
  await sleep(500);
  check(!(lastTodos() ?? []).some((x) => x.id === added.id), '删除：表里没了');
  await ev(`[...document.querySelectorAll('.toast .toast-act')].find((b) => b.textContent === '撤销')?.click(); 1`);
  await sleep(500);
  check((lastTodos() ?? []).some((x) => x.id === added.id && x.who === '林小雨'), '撤销删除：原样回来');

  // 4. 到点提醒
  wsend({ t: 'sup_send', text: '两秒后提醒我喝水' });
  const sec4 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第四轮');
  const soon = new Date(Date.now() + 8 * 3600_000 + 60_000);
  const a4 = await call(sec4.roundId, 'add_todo', { title: '喝水', at: `${ymd(0)} 00:00`, remind: true });
  await call(sec4.roundId, 'update_todo', { id: a4.data.todo.id, at: new Date(Date.now() + 1500).toISOString() });
  done(sec4.roundId);
  const T4 = a4.data.todo.id;
  const push = await waitFrame((f) => f.t === 'push' && f.tag === 'td:' + T4, 6000);
  check(push && push.level === 'ask' && /喝水/.test(push.title), '到点：推送到手机（level ask）', JSON.stringify(push));
  await until(`document.getElementById('td-notif')?.classList.contains('on') && document.getElementById('td-notif').textContent.includes('喝水')`, '页面开着：弹出提醒卡片');
  await sleep(500);
  await shot('out/todos-desk-remind.png');
  check(!(await waitFrame((f) => f.t === 'push' && f.tag === 'td:' + T4 && f !== push, 1200)), '同一个时间点只提醒一次');
  await click('#td-notif [data-td-nf="done"]');
  await sleep(600);
  check((lastTodos() ?? []).find((x) => x.id === T4)?.done === true, '在提醒卡片上点完成');
  check(!!(await waitFrame((f) => f.t === 'clear' && f.tag === 'td:' + T4)), '完成了：手机上的提醒推送清掉');
  void soon;

  // relay 重启后还在（存盘）
  check(fs.existsSync(path.join(data, 'usertodos')), '存在 DATA_DIR/usertodos');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
