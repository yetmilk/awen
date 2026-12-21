// 真浏览器检查（本机 Chrome，无头）：按项目分（relay/src/projgroup.ts、public/projside.js、public/projpage.js）。
// 同一个仓库在两台电脑上算一个项目；左栏 / 手机抽屉按项目分组；项目页 事项 / 规矩（你定的 / Awen 记的）/ 做过的事。
// 截图写到 out/projgroup-*.png
// 用法（在仓库根目录）：node relay/test/ui-projgroup.mjs relay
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
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: proj, running: [], features: FEATURES }));
  return a;
};
// 同一个仓库在两台电脑上名字不同（game / 游戏项目），另一个仓库 site 只在公司 PC 上
const mac = await mkAgent('mac', '家里Mac', [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true, remote: 'github.com/me/game' }]);
const pc = await mkAgent('pc', '公司PC', [{ id: 'g2', name: '游戏项目', path: '/tmp/g2', isGit: true, remote: 'github.com/me/game' }, { id: 'site', name: 'site', path: '/tmp/site', isGit: true, remote: 'github.com/me/site' }]);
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
const side = () => js(`JSON.stringify((() => { const out = []; for (const e of document.querySelectorAll('#side .side-tasks > *')) { if (e.matches('.side-gh, .side-gf')) out.push({ h: e.innerText.replace(/\\s+/g, ' ').trim(), rows: [], tags: [] }); else if (e.matches('.side-t-row')) { out.at(-1).rows.push(e.querySelector('a.side-t').getAttribute('href').slice(4)); out.at(-1).tags.push(e.querySelector('.side-tag')?.innerText ?? ''); } } return out; })())`).then(JSON.parse);
const grp = async (name) => (await side()).find((x) => x.h.startsWith(name)) ?? { h: '', rows: [], tags: [] };
const swipe = async (x1, x2, y = 420) => { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (x1 + x2) / 2, y: y + 2 }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x2, y: y + 3 }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(450); };
const opened = () => js(`document.body.classList.contains('drawer-open')`);

try {
  const mkTask = async (title, projectId, a) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId });
    const t = c.data?.task ?? c.task;
    if (!t) throw new Error('建事项失败 ' + JSON.stringify(c));
    ev(a, t.sessionIds[0], { kind: 'status', state: 'running' });
    return t;
  };
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);

  // 网页收到的项目带上了组：两台电脑上的 game 是一组
  const projects = cmsgs.filter((m) => Array.isArray(m.projects)).at(-1)?.projects ?? [];
  const gk = (id) => projects.find((p) => p.id === id)?.group?.key;
  check(gk('mac/game') && gk('mac/game') === gk('pc/g2') && gk('pc/site') !== gk('mac/game'), '同一个仓库在两台电脑上算一个项目', JSON.stringify(projects.map((p) => [p.id, p.group])));

  const a = await mkTask('关卡编辑器加撤销', 'mac/game', mac);
  const b = await mkTask('手柄震动反馈', 'pc/g2', pc);
  const c = await mkTask('首页换新图', 'pc/site', pc);
  await sleep(1200);

  // 左栏：按项目分组，同一个仓库的两件事在一组里
  const groups = await js(`JSON.stringify([...document.querySelectorAll('#side .side-pg-name')].map((e) => e.firstChild.textContent.trim()))`).then(JSON.parse);
  check(groups.length === 2 && groups.includes('game') && groups.includes('site'), '左栏按项目分成两组（game、site）', JSON.stringify(groups));
  const inGame = await js(`(() => { const rows = [...document.querySelectorAll('#side .side-tasks > *')]; const i = rows.findIndex((e) => e.matches('.side-pg') && /game/.test(e.innerText)); const out = []; for (const e of rows.slice(i + 1)) { if (e.matches('.side-pg, .side-gh, .side-gf')) break; if (e.matches('.side-t-row')) out.push(e.innerText.replace(/\\s+/g, ' ')); } return JSON.stringify(out); })()`).then(JSON.parse);
  check(inGame.length === 2 && inGame.some((x) => /撤销/.test(x)) && inGame.some((x) => /震动/.test(x)), 'game 组里有两台电脑上的两件事', JSON.stringify(inGame));
  const counts = await js(`document.querySelector('#side .side-pg-name small')?.innerText ?? ''`);
  check(/进行中 \d/.test(counts), '组标题写着“进行中 N”', counts);

  // 收起一组再展开（记在这台设备上）
  await click('#side .side-pg-chev');
  const shut = await js(`localStorage.getItem('awen.sideShut') ?? ''`);
  check(/game|site/.test(shut), '收起的项目记下来了', shut);
  await click('#side .side-pg-chev');

  // 项目页：三个标签
  await go('#/pg/' + encodeURIComponent(gk('mac/game')));
  const title = await js(`document.querySelector('.bar .title')?.innerText ?? ''`);
  check(/game/.test(title) && /家里Mac/.test(title) && /公司PC/.test(title), '项目页标题写着项目名和两台电脑', title);
  const tabs = await js(`JSON.stringify([...document.querySelectorAll('.pg-tab')].map((e) => e.innerText))`).then(JSON.parse);
  check(tabs.join('/') === '事项/位置/规矩/做过的事', '项目页有 事项 / 位置 / 规矩 / 做过的事', JSON.stringify(tabs));
  const pageText = await js(`document.querySelector('.pg-page')?.innerText ?? ''`);
  check(/撤销/.test(pageText) && /震动/.test(pageText) && !/首页换新图/.test(pageText), '事项标签只列这个项目的事', pageText.slice(0, 200));

  // 规矩：你写的和 Awen 记的分开
  await creply({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：game\n- 默认终点：提 MR\n- 改关卡先截图（12-17）\n' });
  await click('.pg-tab[data-tab="规矩"]', 1200);
  const rules = await js(`[...document.querySelectorAll('.pg-card')].map((e) => e.innerText).join('\\n---\\n')`);
  check(/你定的[\s\S]*默认终点：提 MR[\s\S]*Awen 记的[\s\S]*改关卡先截图/.test(rules), '规矩标签：你定的 / Awen 记的分开', rules.slice(0, 300));

  // 做过的事：关掉一件就出现
  csend({ t: 'task_status', taskId: a.id, status: 'closed', reqId: 'x1' });
  await sleep(600);
  await click('.pg-tab[data-tab="做过的事"]', 800);
  const log2 = await js(`document.querySelector('.pg-log')?.innerText ?? ''`);
  check(/关卡编辑器加撤销/.test(log2), '做过的事：已关闭的事项一行一件', log2);
  await shot(path.join(RELAY, '..', 'out', 'projgroup-page.png'));

  // 手机：抽屉里也是按项目分
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await go('#/');
  await click('[data-action="drawer-open"]', 600);
  const mob = await js(`JSON.stringify([...document.querySelectorAll('#side .side-pg-name')].map((e) => e.firstChild.textContent.trim()))`).then(JSON.parse);
  check(mob.includes('game') && mob.includes('site'), '手机抽屉里按项目分', JSON.stringify(mob));
  await shot(path.join(RELAY, '..', 'out', 'projgroup-drawer.png'));
  check(!pageErrs.length, '页面没有报错', pageErrs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.stack);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  chrome.kill(); relay.kill(); mac.close(); pc.close();
  process.exit(bad ? 1 : 0);
}
