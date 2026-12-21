// 真浏览器检查（本机 Chrome，无头）：左栏事项分组（方案 A“折叠”）和手机上的左栏抽屉（public/sidedrawer.js）。
// 电脑：需要你一直列着，下面按项目分（项目组里是进行中的），已完成收成一行；整件事做完的直接收尾进「已完成」（没有「待关闭」了）；搜索能找到已完成的。
// 手机：顶上的秘书 / 事项取消标签，当前电脑与 ☰ 同行，保留状态条；抽屉平时不占宽度，点 ☰ / 右滑展开，点空白 / 左滑 / 返回键 / 点进事项收起。
// 截图写到 out/sidebar-live-*.png
// 用法（在仓库根目录）：node relay/test/ui-sidedrawer.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（一直在线）、公司 PC（中途下线）
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
    if (m.t === 'sup_run' && m.trigger === 'manager') return a.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
      text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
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

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const dport = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10); const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const pageErrs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
// 无头 Chrome 只改了左栏时可能给的是旧画面：截图前先等两帧、用 captureBeyondViewport 强制重画
const shot = async (file) => { await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(1100); };
const click = async (sel, ms = 400) => { const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 0; e.click(); return 1; })()`); if (!r) throw new Error('找不到 ' + sel); await sleep(ms); };
/** 左栏读成 [{ h: 分组名, n, rows: [标题], tags }] */
const side = () => js(`JSON.stringify((() => { const out = []; for (const e of document.querySelectorAll('#side .side-tasks > *')) { if (e.matches('.side-gh, .side-gf, .side-pg')) out.push({ h: e.innerText.replace(/\\s+/g, ' ').trim(), rows: [], tags: [] }); else if (e.matches('.side-t-row')) { out.at(-1).rows.push(e.querySelector('a.side-t').getAttribute('href').slice(4)); out.at(-1).tags.push(e.querySelector('.side-tag')?.innerText ?? ''); } } return out; })())`).then(JSON.parse);
const grp = async (name) => (await side()).find((x) => x.h.startsWith(name)) ?? { h: '', rows: [], tags: [] };
const swipe = async (x1, x2, y = 420) => { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (x1 + x2) / 2, y: y + 2 }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x2, y: y + 3 }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(450); };
const opened = () => js(`document.body.classList.contains('drawer-open')`);
const sideRight = () => js(`Math.round(document.querySelector('#side').getBoundingClientRect().right)`);

try {
  // 整件事完成才传 goalDone，单轮结束仍在进行中
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game' });
    const t = c.data?.task ?? c.task;
    if (!t) throw new Error('建事项失败 ' + JSON.stringify(c));
    const sid = t.sessionIds[0];
    ev(mac, sid, { kind: 'status', state: 'running' });
    return { id: t.id, sid, report: async (r) => { ev(mac, sid, { kind: 'report', ...r }); ev(mac, sid, { kind: 'result', ok: true, durationMs: 1000, turns: 1, summary: r.text }); ev(mac, sid, { kind: 'status', state: 'idle' }); await sleep(250); } };
  };
  // 先打开网页（看板第一次用时把现有的都算看过），再造事项
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);

  const old = [];
  for (const title of ['旅行相册整理', '更换应用图标']) { const t = await mkTask(title); await t.report({ status: 'done', goalDone: true, text: title + '弄好了' }); old.push(t.id); await sleep(150); csend({ t: 'task_status', taskId: t.id, status: 'closed', reqId: 'x' + t.id }); }
  const ready = [];
  for (const title of ['导出报表格式', '登录页加验证码']) { const t = await mkTask(title); await t.report({ status: 'done', goalDone: true, text: title + '做完了' }); ready.push(t.id); }
  const run = await mkTask('首页加载提速');
  const ask = await mkTask('通知免打扰时段，标题很长很长看会不会把标签挤掉');
  await ask.report({ status: 'needs_decision', text: '晚上 10 点后，紧急提醒也静音吗？', options: ['保留紧急提醒', '全部静音'] });
  await sleep(1200);

  // ---------- 电脑 ----------
  let need = await grp('需要你');
  check(need.rows[0] === ask.id && need.tags[0] === '待答复', '电脑：等你回答的在「需要你」最前，标“待答复”', JSON.stringify(await side()));
  check(ready.every((id) => !need.rows.includes(id)), '电脑：做完的不留在「需要你」', JSON.stringify(need));
  check(!(await side()).some((x) => /待关闭/.test(x.h)) && !(await js(`document.querySelector('#side').innerText.includes('待关闭')`)), '电脑：左栏没有「待关闭」分组', JSON.stringify(await side()));
  check((await grp('game')).rows.join() === run.id && /进行中 1/.test((await grp('game')).h), '电脑：在干活的在项目「game」下，写着进行中 1', JSON.stringify(await side()));
  let cl = await grp('已完成');
  check(/^已完成 ?4/.test(cl.h) && !cl.rows.length, '电脑：做完的直接收尾进「已完成」，收成一行、写着几件', JSON.stringify(cl));
  await click('#side [data-action=side-grp][data-g=closed]');
  cl = await grp('已完成');
  check(ready.every((id) => cl.rows.includes(id)), '电脑：点开「已完成」，刚做完的在里面', JSON.stringify(cl));
  await click(`#side a.side-t[href="#/t/${ready[0]}"]`, 1500);
  check(await js(`(() => { const d = document.querySelector('#tpanel iframe')?.contentDocument; return !!d?.defaultView.AwenDrawer && !d.querySelector('.dr-btn, #pagecheck-bar') && !document.querySelector('#pagecheck-bar'); })()`), '电脑：已打开的右侧分栏正常加载，没有菜单按钮或加载错误提示');
  await shot('out/sidebar-live-desk.png');
  await click('#side [data-action=side-grp][data-g=closed]');
  await click('#side .side-search');
  await js(`(() => { const q = document.querySelector('#pal-q'); q.value = '相册'; q.dispatchEvent(new Event('input')); return 1; })()`);
  check(/旅行相册整理 · 已完成/.test(await js(`document.querySelector('#pal-list').innerText.replace(/\\s+/g, ' ')`)), '电脑：搜索能找到已完成的事项', await js(`document.querySelector('#pal-list').innerText`));
  await js(`document.querySelector('dialog.palette').close(); 1`);
  check(await js(`(() => { const s = document.querySelector('#side'); return s.scrollWidth <= s.clientWidth && s.querySelector('.side-foot').getBoundingClientRect().bottom <= innerHeight; })()`), '电脑：左栏没有撑宽，设置仍在底部');

  // ---------- 手机 ----------
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`); await sleep(3000);
  check(await js(`!document.querySelector('.mtabs, .mtab') && ['.main-bar .cur-mbar .cur-mchip', '#board .board-bar', '.dr-btn'].every((s) => { const b = document.querySelector('#view ' + s)?.getBoundingClientRect(); return b && b.width > 0 && b.right <= innerWidth; })`), '手机：无双标签，菜单和当前电脑同排，状态条可见');
  check(!(await opened()) && (await sideRight()) <= 0 && (await js(`document.querySelector('#view').getBoundingClientRect().width === innerWidth`)), '手机：侧边栏默认收起，不占宽度');
  await shot('out/sidebar-live-phone-closed.png');
  await click('.dr-btn', 500);
  check((await opened()) && (await sideRight()) > 300, '手机：点 ☰ 展开');
  check((await grp('需要你')).rows[0] === ask.id && /^已完成 ?4/.test((await grp('已完成')).h), '手机：侧边栏内容和电脑同一套分组', JSON.stringify(await side()));
  check(await js(`[...document.querySelectorAll('#side .side-t-row')].every((e) => e.getBoundingClientRect().height >= 44 && e.scrollWidth <= e.clientWidth + 1)`), '手机：每行至少 44 高，标签没被挤出去');
  check(await js(`(() => { const b = document.querySelector('#side .side-tag').getBoundingClientRect(); return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('a.side-t'); })()`), '手机：点状态标签也能打开事项');
  await shot('out/sidebar-live-phone-open.png');
  await click('#side [data-action=side-grp][data-g=closed]');
  check((await opened()) && (await grp('已完成')).rows.length === 4, '手机：点开分组不会收起侧边栏');
  await js(`document.elementFromPoint(370, 500).click(); 1`); await sleep(500);
  check(!(await opened()) && (await sideRight()) <= 0, '手机：点旁边空白收起');
  check(await js(`!document.querySelector('#side').innerHTML && !document.querySelector('#view').inert`), '手机：收起后清掉内容，页面恢复可点');
  await swipe(60, 260); check(await opened(), '手机：向右滑展开');
  await swipe(260, 60); check(!(await opened()), '手机：向左滑收起');
  await swipe(200, 215); check(!(await opened()), '手机：轻轻一碰不展开');
  await click('.dr-btn'); check(await js(`window.errandHandleBack ? (errandHandleBack(), !document.body.classList.contains('drawer-open') && location.hash === '#/') : false`), '手机 App：返回键先收起侧边栏，不离开页面');
  await sleep(400);
  await click('.dr-btn', 500);
  if (!(await grp('已完成')).rows.length) await click(`#side [data-action=side-grp][data-g=closed]`);
  await click(`#side a.side-t[href="#/t/${old[0]}"]`, 1300);
  check(!(await opened()) && (await js(`location.hash`)) === '#/t/' + old[0], '手机：点进旧事项，侧边栏自己收起');
  check((await js(`document.querySelector('.dr-n:not([hidden])')?.textContent`)) === '1', '手机：事项页的 ☰ 上有需要你的件数', await js(`document.querySelector('#view .bar').innerText`));
  check(await js(`!!document.querySelector('#view .back')`), '手机：事项页的返回键还在');
  await shot('out/sidebar-live-phone-task.png');
  await js(`history.back(); 1`); await sleep(1200);
  check((await js(`location.hash || '#/'`)) === '#/', '手机：返回回到 Awen');
  for (const h of ['#/', '#/tasks']) { await go(h); await cmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true }); await sleep(400); check(await js(`(() => { const b = document.querySelector('#view .main-bar'), t = [...b.querySelectorAll('.cur-mbar, .icon-btn')]; return !b.querySelector(".mtabs") && t.length >= 3 && b.scrollWidth <= b.clientWidth && t.every((x) => x.scrollWidth <= x.clientWidth); })()`), '360 宽：顶栏没有挤出屏幕 ' + h); await shot(`out/sidebar-live-360${h === '#/' ? '' : '-tasks'}.png`); }
  await click('.dr-btn', 500);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(900);
  check(!(await opened()) && (await js(`!document.querySelector('#view').inert && document.querySelector('#side').getBoundingClientRect().width > 200`)), '窗口变宽：抽屉状态清掉，左栏照常显示');
  check(!pageErrs.length, '页面没有脚本报错', pageErrs.join('\n'));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
const exited = new Promise((resolve) => chrome.once('exit', resolve));
chrome.kill(); relay.kill();
await exited;
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
