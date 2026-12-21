// 真浏览器检查（本机 Chrome，无头）：事项页标题下面那行小字（几个工人 · 几个在跑 / 在等回答 · 多久前有动静；都停了标橙色），
// 点了在原地展开工人列表（标题 + 状态；电脑 · 项目；最后在做什么 · 时间），很多工人时多的收起来、已归档的单独收起；电脑离线；
// 点工人进会话，会话页能回到事项。手机和电脑两种宽度。
// 截图写到 out/task-workers-*.png
// 用法（在仓库根目录）：node relay/test/ui-task-workers.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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

// 假 agent：家里 Mac（一直在线）、公司 PC（中途下线）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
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
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
const pc = await mkAgent('pc', '公司PC', 'site');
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
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

try {
  // 空事项：工人栏也在，说还没有工人
  const c0 = await creply({ t: 'task_create', title: '空事项', lead: true, text: '先聊聊' });
  const E = c0.data?.task?.id ?? c0.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === E, '空事项第一轮');
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));

  const c = await creply({ t: 'task_create', title: '做登录页', lead: true, text: '做登录页' });
  const A = c.data?.task?.id ?? c.task?.id;
  r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  const mk = async (proj, text) => (await creply({ t: 'create_session', projectId: proj, text, taskId: A })).data.session.id;
  const W = {};
  W.run = await mk('mac/game', '改登录页样式');
  W.ask = await mk('mac/game', '选登录方式');
  W.done = await mk('mac/game', '修按钮颜色');
  W.off = await mk('pc/site', '官网加登录入口');
  W.arch = await mk('mac/game', '早期试验');
  for (let i = 1; i <= 3; i++) W['idle' + i] = await mk('mac/game', `小任务 ${i}`);
  await sleep(300);
  ev(mac, W.run, { kind: 'status', state: 'running' });
  ev(mac, W.run, { kind: 'text', text: '正在改登录页的输入框和按钮布局' });
  ev(mac, W.ask, { kind: 'report', status: 'needs_decision', text: '用手机验证码还是密码登录？\n两种都能做', options: ['验证码', '密码'] });
  ev(mac, W.ask, { kind: 'status', state: 'idle' });
  ev(mac, W.done, { kind: 'report', status: 'done', text: '按钮颜色改成品牌色了，测试通过' });
  ev(mac, W.done, { kind: 'status', state: 'idle' });
  ev(mac, W.done, { kind: 'text', text: '按钮颜色已经改好' });
  for (const k of ['arch', 'idle1', 'idle2', 'idle3']) {
    ev(mac, W[k], { kind: 'report', status: 'done', text: `${k} 做完了` });
    ev(mac, W[k], { kind: 'status', state: 'idle' });
    csend({ t: 'ack_done', sessionIds: [W[k]] }); // 你点过“知道了”：空闲
  }
  ev(pc, W.off, { kind: 'text', text: '入口加在右上角了' });
  ev(pc, W.off, { kind: 'report', status: 'done', text: '官网入口加好了' });
  ev(pc, W.off, { kind: 'status', state: 'idle' });
  await sleep(300);
  csend({ t: 'archive', sessionIds: [W.arch], archived: true });
  pc.close(); // 公司 PC 下线
  await sleep(500);

  const sum = () => js(`(() => { const b = __doc().querySelector('.bar .tw-sum'); return b ? JSON.stringify({ text: b.innerText.replace(/\\s+/g, ' ').trim(), stall: b.classList.contains('stall'), open: b.getAttribute('aria-expanded') }) : '{}'; })()`).then(JSON.parse);
  const shift = (min) => js(`(() => { const w = __win(); const real = w.Date.__real ?? (w.Date.__real = w.Date.now); w.Date.now = () => real() + ${min} * 60000; w.renderTask(w.route().id); return 1; })()`);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${E}'; location.reload(); 1`);
    await sleep(3500); // 电脑上还要等右侧分栏里那份加载
    let x = await sum();
    check(x.text?.startsWith('还没有工人') && !x.stall, `${name}：没有工人的事项，标题下面写“还没有工人”`, JSON.stringify(x));
    await shift(45);
    x = await sum();
    check(!x.stall, `${name}：还没有工人的，没动静也不标“都停了”`, JSON.stringify(x));
    await shift(0);

    await js(`location.hash = '#/t/${A}'; 1`);
    await sleep(2500);
    x = await sum();
    check(x.text.startsWith('7 个工人 · 1 个在跑') && !x.text.includes('等回答') && !x.stall && x.open === 'false', `${name}：事项工人的请求不显示为待用户回答`, JSON.stringify(x));
    check(await js(`(() => { const b = __doc().querySelector('.bar .tw-sum-text'); return b.scrollWidth <= b.clientWidth; })()`), `${name}：那行小字放得下，没被截断`);
    check(await js(`__doc().querySelector('#task-workers').hidden`), `${name}：默认收起`);
    check(await js(`(() => { const b = __doc().querySelector('.bar').getBoundingClientRect(); return b.height < 80 && !!__doc().querySelector('.bar .title .tw-sum'); })()`), `${name}：那行小字在顶栏标题下面，顶栏没变高`);
    await shot(`out/task-workers-${name}-closed.png`);

    // 点开：原地展开，再点收起
    await js(`__doc().querySelector('.bar .tw-sum').click(); 1`);
    await sleep(300);
    const lay = await js(`(() => { const p = __doc().querySelector('#task-workers'), c = __doc().querySelector('.task-page'), b = __doc().querySelector('.bar'); const r = p.getBoundingClientRect(), q = c.getBoundingClientRect(); return JSON.stringify({ shown: !p.hidden, below: Math.abs(r.top - b.getBoundingClientRect().bottom) < 2, above: r.bottom <= q.top + 1, panelH: r.height, chatH: q.height, vh: innerHeight }); })()`).then(JSON.parse);
    check(lay.shown && lay.below && lay.above, `${name}：点了在顶栏下面原地展开`, JSON.stringify(lay));
    check(lay.panelH <= lay.vh * 0.56 + 1 && lay.chatH > 100, `${name}：展开的列表最多半屏多一点，聊天区还在`, JSON.stringify(lay));
    const rows = JSON.parse(await js(`JSON.stringify([...__doc().querySelectorAll('#task-workers > .tw-list > a.tw')].map((a) => ({ t: a.querySelector('.tw-top b').textContent, st: a.querySelector('.tw-st').textContent, where: a.querySelector('.tw-where').textContent, act: a.querySelector('.tw-act').textContent.replace(/\\s+/g, ' ').trim() })))`));
    check(rows.length === 5, `${name}：先列 5 个`, rows.length);
    const asking = rows.find(row => row.t === '选登录方式');
    check(asking?.st === '已交事项负责 AI' && asking.act.includes('见事项聊天'), `${name}：工人问题归事项负责 AI`, JSON.stringify(asking));
    check(rows[0]?.t === '改登录页样式' && rows[0].st === '运行中' && rows[0].where === '家里Mac · game' && rows[0].act.startsWith('正在改登录页'), `${name}：标题 + 状态；电脑 · 项目；最后在做什么（中文短摘要，不带“最近：”）`, JSON.stringify(rows[0]));
    const all = JSON.parse(await js(`JSON.stringify([...__doc().querySelectorAll('#task-workers a.tw')].map((a) => [a.querySelector('.tw-top b').textContent, a.querySelector('.tw-st').textContent, a.querySelector('.tw-where').textContent, a.querySelector('.tw-act').textContent]))`));
    const done = all.find((y) => y[0] === '修按钮颜色');
    // 手机那一轮打开过这个会话（看过就不再是“做完了”）：电脑这一轮至少还显示它最后说的话
    check(done && (name === 'mobile' ? done[1] === '做完了' && done[3].includes('总结：按钮颜色改成品牌色') : done[3].includes('按钮颜色')), `${name}：做完的显示最后的总结`, JSON.stringify(done));
    const off = all.find((y) => y[0] === '官网加登录入口');
    check(off && off[2] === '公司PC · site（离线）', `${name}：电脑离线的注明离线`, JSON.stringify(off));
    check(await js(`__doc().querySelector('#task-workers details[data-key^="wm:"] > summary')?.textContent.includes('再显示 2 个')`), `${name}：多的收在“再显示 2 个”里`);
    check(await js(`(() => { const d = __doc().querySelector('#task-workers details[data-key^="wa:"]'); return !!d && !d.open && d.querySelector('summary').textContent.includes('已归档 1 个') && d.textContent.includes('早期试验'); })()`), `${name}：已归档的单独收起`);
    await shot(`out/task-workers-${name}-open.png`);

    // 数据变了：小字和列表跟着更新、保持展开
    ev(mac, W.idle1, { kind: 'status', state: 'running' });
    await sleep(400);
    x = await sum();
    check(x.text.includes('2 个在跑') && x.open === 'true' && !(await js(`__doc().querySelector('#task-workers').hidden`)), `${name}：工人状态变了，小字跟着更新、列表保持展开`, JSON.stringify(x));
    ev(mac, W.idle1, { kind: 'report', status: 'done', text: '又做完了' });
    ev(mac, W.idle1, { kind: 'status', state: 'idle' });
    await sleep(150);
    csend({ t: 'ack_done', sessionIds: [W.idle1] });
    await sleep(200);
    await js(`__doc().querySelector('.bar .tw-sum').click(); 1`);
    await sleep(200);
    check(await js(`__doc().querySelector('#task-workers').hidden && __doc().querySelector('.bar .tw-sum').getAttribute('aria-expanded') === 'false'`), `${name}：再点收起`);

    // 有工人在跑：时间过了很久也不算“都停了”
    await shift(45);
    x = await sum();
    check(!x.stall && x.text.includes('1 个在跑'), `${name}：有工人在跑，就不算都停了`, JSON.stringify(x));
    await shift(0);

    // 点工人进会话；会话页上有“事项：做登录页”，点了回到事项
    if (mobile) {
    await js(`location.hash = '#/s/${W.ask}'; 1`);
    await sleep(1000);
    check(await js(`!document.querySelector('#pending-box,[data-action="pending-opt"],#s-pin:not([hidden])') &&
      document.querySelector('#s-pill')?.innerText.includes('事项负责 AI') &&
      !document.querySelector('#timeline').innerText.includes('需要你决定')`), '手机：事项工人不直接要求用户决定');
    await js(`history.back(); 1`);
    await sleep(900);
    await js(`__doc().querySelector('.bar .tw-sum').click(); 1`);
    await sleep(300);
    await js(`[...__doc().querySelectorAll('#task-workers a.tw')].find((a) => a.textContent.includes('改登录页样式')).click(); 1`);
    await sleep(900);
    check(await js(`location.hash`) === `#/s/${W.run}`, `${name}：点工人进到它的会话`);
    const link = await js(`(() => { const a = __doc().querySelector('#s-task'); return a && !a.hidden ? a.textContent : ''; })()`);
    check(link.includes('做登录页'), `${name}：会话页显示所属事项`, link);
    await shot(`out/task-workers-${name}-session.png`);
    const n0 = await js(`history.length`);
    await js(`__doc().querySelector('#s-task').click(); 1`);
    await sleep(900);
    check(await js(`location.hash`) === `#/t/${A}` && (await js(`history.length`)) === n0, `${name}：点“回到事项”后退回事项页（不叠历史）`);
    await js(`__doc().querySelector('.bar .tw-sum').click(); 1`); // 收起，下一轮从默认开始
    // 直接打开会话（比如从推送）：返回键回到事项页
    await js(`history.replaceState(null, '', '#/s/${W.done}'); location.reload(); 1`);
    await sleep(1800);
    await js(`__doc().querySelector('.bar .back').click(); 1`);
    await sleep(900);
    check(await js(`location.hash`) === `#/t/${A}`, `${name}：直接打开的工人会话，返回到它的事项`, await js(`location.hash`));
    } else {
      // 电脑：点工人在右侧分栏里换成它的会话（public/panel.js），分栏顶上的标签高亮它；不再有“回到事项”
      await js(`__doc().querySelector('.bar .tw-sum').click(); 1`);
      await sleep(300);
      await js(`[...__doc().querySelectorAll('#task-workers a.tw')].find((a) => a.textContent.includes('改登录页样式')).click(); 1`);
      await sleep(1200);
      check(await js(`location.hash`) === `#/~/s/${W.run}` && (await js(`__win().location.hash`)) === `#/s/${W.run}`, `${name}：点工人在右侧分栏里打开它的会话`, await js(`location.hash`));
      check(await js(`document.querySelector('#tpanel .tp-tab.on')?.getAttribute('href') === '#/s/${W.run}' && !!document.querySelector('#view #sup-chat')`), `${name}：分栏标签高亮这个工人，主区还是 Awen`);
      await shot(`out/task-workers-${name}-session.png`);
      await js(`document.querySelector('#tpanel .tp-tab[href="#/t/${A}"]').click(); 1`);
      await sleep(900);
      check(await js(`location.hash`) === `#/~/t/${A}`, `${name}：点“负责 AI”标签回到事项`, await js(`location.hash`));
      await js(`__doc().querySelector('.bar .tw-sum').click(); 1`);
    }
  }

  // 电脑右侧分栏打开原始工人报告，不出现决策卡、选项、悬浮提示或加载错误。
  await js(`location.hash = '#/~/s/${W.ask}'; 1`);
  await sleep(1600);
  check(await js(`!!__pf() && !__doc().querySelector('#pagecheck-bar,#pending-box,[data-action="pending-opt"],#s-pin:not([hidden])') &&
    __doc().querySelector('.r-needs_decision')?.innerText.includes('由事项负责 AI 处理') &&
    !__doc().querySelector('#timeline').innerText.includes('需要你决定')`), '电脑：分栏内保留原报告，工人不直接问用户，脚本加载完整');
  await js(`location.hash = '#/~/t/${A}'; 1`);
  await sleep(1300);

  // 都停了：工人和负责 AI 都不在跑、40 分钟没动静 → 橙色
  ev(mac, W.run, { kind: 'report', status: 'done', text: '样式改好了' });
  ev(mac, W.run, { kind: 'status', state: 'idle' });
  await sleep(400);
  await shift(40);
  let x = await sum();
  check(x.stall && x.text === '都停了 · 40 分钟没动静', '都停了 · 40 分钟没动静（标橙色）', JSON.stringify(x));
  check(await js(`getComputedStyle(__doc().querySelector('.bar .tw-sum')).color !== getComputedStyle(__doc().querySelector('.bar .title')).color`), '“都停了”换了颜色');
  await shot('out/task-workers-desktop-stall.png');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  await shot('out/task-workers-mobile-stall.png');
  await shift(10);
  x = await sum();
  check(!x.stall && x.text === '7 个工人 · 10 分钟前有动静', '没到 30 分钟不算都停了', JSON.stringify(x));
  // 只有一件要说的时候带上时间：“2 个工人 · 1 个在跑 · 3 分钟前有动静”
  csend({ t: 'dismiss_pending', sessionId: W.ask });
  ev(mac, W.idle2, { kind: 'status', state: 'running' });
  await sleep(400);
  x = await sum();
  check(x.text === '7 个执行 AI · 1 个在跑 · 10 分钟前有动静' || /^7 个执行 AI · 1 个在跑 · \d+ 分钟前有动静$/.test(x.text), '只有一件要说时带上多久前有动静', JSON.stringify(x));
  ev(mac, W.idle2, { kind: 'report', status: 'done', text: 'ok' });
  ev(mac, W.idle2, { kind: 'status', state: 'idle' });
  await sleep(300);
  // 负责 AI 在等你回答：不算“都停了”，写明在等你
  csend({ t: 'lead_send', taskId: A, text: '请在事项里问我登录方式' });
  // 工人做完时负责 AI 已经开了一轮（worker）：先把它跑完，你的话再开一轮
  for (;;) {
    r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI 这一轮', 8000);
    if (r.trigger === 'user') break;
    mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  }
  await new Promise((res) => { const reqId = 'say1'; const h = (e) => { const m = JSON.parse(e.data); if (m.reqId === reqId) { mac.removeEventListener('message', h); res(m); } }; mac.addEventListener('message', h); mac.send(JSON.stringify({ t: 'sup_call', reqId, roundId: r.roundId, tool: 'say', args: { text: '登录方式定哪个？', awaitUser: true } })); });
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  await sleep(500);
  await shift(60);
  x = await sum();
  check(!x.stall && x.text.includes('等你回答'), '负责 AI 在等你回答：不算都停了，写明等你回答', JSON.stringify(x));
  // 事项做完了：不标橙色
  await creply({ t: 'task_status', taskId: A, status: 'closed' });
  await sleep(400);
  await shift(120);
  x = await sum();
  check(!x.stall && x.text.startsWith('已完成'), '事项已完成：写“已完成”，不标橙色', JSON.stringify(x));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
