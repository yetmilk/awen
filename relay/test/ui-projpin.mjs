// 真浏览器检查（本机 Chrome，无头）：左栏 / 手机抽屉里项目常驻（public/projloc.js 的 plocSideRows）。
// 没有在做的事项的项目（按文件夹自动认的也算）照样列着、排在有事项的下面、写“没有在做的”；
// 项目行尾的 ＋ 在这个项目开事项；文件夹都在离线电脑上的项目标“电脑离线”。
// 截图写到 out/projpin-*.png
// 用法（在仓库根目录）：node relay/test/ui-projpin.mjs relay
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
// 家里 Mac：game、site、notes（普通文件夹）；公司 PC：old（只在它上面，之后下线）
const mac = await mkAgent('mac', '家里Mac', [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true, remote: 'github.com/me/game' }, { id: 'site', name: 'site', path: '/tmp/site', isGit: true, remote: 'github.com/me/site' }, { id: 'notes', name: 'notes', path: '/tmp/notes', isGit: false }]);
// 公司 PC 上还有一个同名的 game（没有远程地址，会被分成另一组）：左栏也只列一次
const pc = await mkAgent('pc', '公司PC', [{ id: 'old', name: 'old', path: '/tmp/old', isGit: true, remote: 'github.com/me/old' }, { id: 'game2', name: 'game', path: '/tmp/game2', isGit: true }]);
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
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);

  const c = await creply({ t: 'task_create', title: '关卡编辑器加撤销', text: '关卡编辑器加撤销', projectId: 'mac/game' });
  const t = c.data?.task ?? c.task;
  ev(mac, t.sessionIds[0], { kind: 'status', state: 'running' });
  await sleep(1200);

  /** 左栏项目行：[{ name, small, plus, off }] */
  const rows = () => js(`JSON.stringify([...document.querySelectorAll('#side .side-tasks .side-pg')].map((e) => ({ name: e.querySelector('.side-pg-name').firstChild.textContent.trim(), small: e.querySelector('.side-pg-name small')?.innerText ?? '', plus: !!e.querySelector('.ploc-plus'), off: !!e.querySelector('.ploc-off') })))`).then(JSON.parse);
  let r = await rows();
  const names = r.map((x) => x.name);
  check(names[0] === 'game' && /在跑/.test(r[0].small), '有事项的项目在最上面', JSON.stringify(r));
  check(['site', 'notes', 'old'].every((n) => names.includes(n)), '没有事项的项目也常驻（自动认的也算）', JSON.stringify(names));
  check(names.filter((n) => n === 'game').length === 1, '同名的项目（另一台电脑上分成另一组的 game）只列一次', JSON.stringify(names));
  check(r.slice(1).every((x) => x.small === '没有在做的'), '空项目写“没有在做的”', JSON.stringify(r));
  check(r.every((x) => x.plus), '每个项目行尾都有 ＋', JSON.stringify(r));
  check(!r.some((x) => x.off), '电脑都在线时没有“电脑离线”', JSON.stringify(r));
  const op = await js(`getComputedStyle(document.querySelector('#side .ploc-plus')).opacity`);
  check(op === '0', '电脑上 ＋ 平时藏着（鼠标移上去才出来）', op);

  // 公司 PC 下线：old 还在，标“电脑离线”
  pc.close();
  await sleep(1200);
  r = await rows();
  const old = r.find((x) => x.name === 'old');
  check(old && old.off, '电脑离线的项目照样列着、标“电脑离线”', JSON.stringify(r));
  check(!r.find((x) => x.name === 'site')?.off, '在线电脑上的项目不标离线', JSON.stringify(r));
  check(r.filter((x) => x.name === 'game').length === 1 && !r.find((x) => x.name === 'game').off, '同名项目一台在线一台离线：只列一次、不标离线', JSON.stringify(r));
  await shot(path.join(RELAY, '..', 'out', 'projpin-side.png'));

  // 点 site 的 ＋：到新事项页，带着项目 site
  await click('#side .side-pg[data-g*="site"] .ploc-plus', 1200);
  const hash = await js(`location.hash`);
  const hint = await js(`(__doc().querySelector('#nt-hint')?.innerText ?? '') + ' / ' + (__doc().querySelector('#nt-proj-text')?.innerText ?? '')`);
  check(hash === '#/t/new' && /在项目「site」中执行/.test(hint) && /site/.test(hint.split(' / ')[1]), '点 ＋ 到新事项页、带着这个项目', hash + ' ' + hint);

  // 手机抽屉：一样常驻，行尾 ⋯ 一直显示（新建事项和项目详情都在 ⋯ 菜单里）
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await go('#/');
  await click('[data-action="drawer-open"]', 600);
  r = await rows();
  check(['game', 'site', 'notes', 'old'].every((n) => r.some((x) => x.name === n)), '手机抽屉里项目也常驻', JSON.stringify(r));
  const mop = await js(`getComputedStyle(document.querySelector('#side .side-pg-more')).opacity`);
  check(Number(mop) > 0, '手机上 ⋯ 一直显示', mop);
  await shot(path.join(RELAY, '..', 'out', 'projpin-drawer.png'));
  check(!pageErrs.length, '页面没有报错', pageErrs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.stack);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  chrome.kill(); relay.kill(); mac.close(); try { pc.close(); } catch {}
  process.exit(bad ? 1 : 0);
}
