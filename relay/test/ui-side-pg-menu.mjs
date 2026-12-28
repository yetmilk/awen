// 真浏览器检查（本机 Chrome，无头）：侧边栏项目行改点击展开/收起，项目详情进右侧「⋯」更多菜单。
// 覆盖电脑端（1280x800，hover 露出 ＋ / ⋯、点 ⋯ 弹出锚定上下文菜单）和手机端（390x844，行尾 ⋯ 弹底部 sheet）。
// 截图写到 out/side-pg-menu-*.png
// 用法（在仓库根目录）：node relay/test/ui-side-pg-menu.mjs relay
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

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: proj, running: [], features: FEATURES }));
  return a;
};

const mac = await mkAgent('mac', '家里Mac', [
  { id: 'awen', name: 'Awen', path: '/tmp/awen', isGit: true, remote: 'github.com/me/awen' },
  { id: 'wf', name: 'demoapp-workflow', path: '/tmp/wf', isGit: true, remote: 'github.com/me/demoapp-workflow' },
]);
const pc = await mkAgent('pc', '公司PC', [
  { id: 'gtag', name: 'GrolliaTag', path: '/tmp/gtag', isGit: true, remote: 'github.com/me/gtag' },
]);
await sleep(200);
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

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
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrs.push(m.params.args.map((x) => x.value ?? x.description).join(' '));
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(1000); };
const click = async (sel, ms = 400) => { const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 0; e.click(); return 1; })()`); if (!r) throw new Error('找不到 ' + sel); await sleep(ms); };

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3000);

  const mkTask = async (title, projectId, a, waiting = false) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId });
    const t = c.data?.task ?? c.task;
    ev(a, t.sessionIds[0], { kind: 'status', state: 'running' });
    if (waiting) {
      ev(a, t.sessionIds[0], { kind: 'report', status: 'waiting', waitingFor: '等 CI 构建', text: '正在等 CI' });
      ev(a, t.sessionIds[0], { kind: 'status', state: 'idle' });
    }
    return t;
  };
  await mkTask('侧边栏项目交互优化', 'mac/awen', mac);
  await mkTask('发版锁检查', 'mac/wf', mac);
  await mkTask('灰度验证等待', 'mac/wf', mac, true);
  pc.close(); // 让 GrolliaTag 呈离线空项目状态
  await sleep(1200);

  const pgTasks = (name) => js(`(() => {
    const rows = [...document.querySelectorAll('#side .side-tasks > *')];
    const i = rows.findIndex((e) => e.matches('.side-pg') && e.querySelector('.side-pg-name').firstChild.textContent.trim() === ${JSON.stringify(name)});
    if (i < 0) return 'null';
    const out = [];
    let empty = '';
    for (const e of rows.slice(i + 1)) {
      if (e.matches('.side-pg, .side-gh, .side-gf')) break;
      if (e.matches('.side-t-row')) out.push(e.innerText.replace(/\\s+/g, ' '));
      if (e.matches('.side-pg-empty')) empty = e.innerText.trim();
    }
    return JSON.stringify({ key: rows[i].dataset.g, exp: rows[i].querySelector('.side-pg-toggle')?.getAttribute('aria-expanded'), rows: out, empty });
  })()`).then(JSON.parse);

  // ---------- 电脑端 ----------
  check((await js(`document.querySelectorAll('#side .side-pg a[href^="#/pg/"]').length`)) === 0, '电脑：项目行不再直接用 <a> 跳转项目详情');
  let awen = await pgTasks('Awen');
  check(awen.rows.length === 1 && awen.exp === 'true', '电脑：Awen 默认展开，下面有 1 条事项', JSON.stringify(awen));

  // 点项目名：收起而不是跳转进项目详情
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-name`, 350);
  check((await js(`location.hash || '#/'`)) === '#/', '电脑：点击项目名不跳转进项目详情', await js(`location.hash`));
  awen = await pgTasks('Awen');
  check(awen.rows.length === 0 && awen.exp === 'false', '电脑：点击项目名收起该项目的事项列表', JSON.stringify(awen));

  // 再点项目名：展开回来
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-name`, 350);
  awen = await pgTasks('Awen');
  check(awen.rows.length === 1 && awen.exp === 'true', '电脑：再次点击项目名展开事项列表', JSON.stringify(awen));

  // 空项目（GrolliaTag）：点击项目名不跳转，展开柔和空提示，再点收起
  let gtag = await pgTasks('GrolliaTag');
  check(gtag.exp === 'false' && !gtag.empty, '电脑：空项目 GrolliaTag 默认收起且无空提示行', JSON.stringify(gtag));
  await click(`#side .side-pg[data-g=${JSON.stringify(gtag.key)}] .side-pg-name`, 350);
  check((await js(`location.hash || '#/'`)) === '#/', '电脑：点击空项目名不跳转进项目详情', await js(`location.hash`));
  gtag = await pgTasks('GrolliaTag');
  check(gtag.exp === 'true' && /没有在做的事项/.test(gtag.empty), '电脑：点击空项目展开“没有在做的事项”提示', JSON.stringify(gtag));
  await click(`#side .side-pg[data-g=${JSON.stringify(gtag.key)}] .side-pg-name`, 350);
  gtag = await pgTasks('GrolliaTag');
  check(gtag.exp === 'false' && !gtag.empty, '电脑：再次点击空项目收起提示', JSON.stringify(gtag));

  // 电脑端未 hover 时 ＋ 和 ⋯ 隐藏，左栏无横向溢出
  const deskIdle = await js(`JSON.stringify({ plus: getComputedStyle(document.querySelector('#side .ploc-plus')).opacity, more: getComputedStyle(document.querySelector('#side .side-pg-more')).opacity, ovf: document.querySelector('#side').scrollWidth > document.querySelector('#side').clientWidth })`).then(JSON.parse);
  check(deskIdle.plus === '0' && deskIdle.more === '0' && !deskIdle.ovf, '电脑：默认态 ＋ 与 ⋯ 隐藏、左栏无横向溢出', JSON.stringify(deskIdle));

  // 点 ⋯ 打开电脑端锚定菜单（不是手机底部 sheet）
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-more`, 300);
  const deskMenu = await js(`JSON.stringify((() => {
    const m = document.querySelector('.pg-menu');
    const r = m?.getBoundingClientRect();
    return {
      has: !!m,
      sheet: !!document.querySelector('dialog.sheet[open]'),
      rowOpen: !!document.querySelector('#side .side-pg.menu-open'),
      items: [...(m?.querySelectorAll('.pg-menu-item') ?? [])].map((e) => e.innerText.trim()),
      inView: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    };
  })())`).then(JSON.parse);
  check(deskMenu.has && !deskMenu.sheet && deskMenu.rowOpen && deskMenu.inView, '电脑：点 ⋯ 弹出锚定上下文菜单（非底部 sheet）且在视口内', JSON.stringify(deskMenu));
  check(deskMenu.items.includes('项目详情') && deskMenu.items.includes('在这个项目开事项'), '电脑：⋯ 菜单包含“项目详情”和“在这个项目开事项”', JSON.stringify(deskMenu.items));
  await shot(path.join(RELAY, '..', 'out', 'side-pg-menu-desk-menu.png'));

  // 点菜单里的「项目详情」：关闭菜单并进入项目详情页
  await click('.pg-menu-item[data-i="0"]', 900);
  check(!(await js(`!!document.querySelector('.pg-menu')`)) && (await js(`location.hash`)) === '#/pg/' + encodeURIComponent(awen.key).replace(/~/g, '%7E'), '电脑：点 ⋯ › 项目详情 正常进入项目详情页并关闭菜单', await js(`location.hash`));
  check(/Awen/.test(await js(`document.querySelector('.bar .title')?.innerText ?? ''`)), '电脑：项目详情页标题正确');

  // 空项目也能通过 ⋯ › 项目详情 进入项目页
  await go('#/');
  await click(`#side .side-pg[data-g=${JSON.stringify(gtag.key)}] .side-pg-more`, 300);
  await click('.pg-menu-item[data-i="0"]', 900);
  check((await js(`location.hash`)) === '#/pg/' + encodeURIComponent(gtag.key).replace(/~/g, '%7E'), '电脑：空项目通过 ⋯ › 项目详情 进入项目详情页', await js(`location.hash`));

  // Esc 关闭电脑端菜单
  await go('#/');
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-more`, 300);
  await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });
  await sleep(200);
  check(!(await js(`!!document.querySelector('.pg-menu')`)), '电脑：按 Esc 关闭项目更多菜单');

  // ---------- 手机端 ----------
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2800);
  await click('[data-action="drawer-open"]', 600);

  const mobLayout = await js(`JSON.stringify((() => {
    const side = document.querySelector('#side');
    const pgs = [...side.querySelectorAll('.side-pg')];
    return {
      ovf: side.scrollWidth > side.clientWidth + 1,
      minH: Math.min(...pgs.map((e) => Math.round(e.getBoundingClientRect().height))),
      plusHidden: pgs.every((e) => !e.querySelector('.ploc-plus') || getComputedStyle(e.querySelector('.ploc-plus')).display === 'none'),
      moreVis: pgs.every((e) => { const b = e.querySelector('.side-pg-more'); const r = b?.getBoundingClientRect(); return b && Number(getComputedStyle(b).opacity) > 0 && r.width >= 34 && r.height >= 38; }),
      rowOvf: pgs.some((e) => e.scrollWidth > e.clientWidth + 1),
    };
  })())`).then(JSON.parse);
  check(!mobLayout.ovf && !mobLayout.rowOvf && mobLayout.minH >= 44 && mobLayout.plusHidden && mobLayout.moreVis, '手机：项目行 >=44px、无溢出、行尾只显大热区 ⋯ 不挤占项目名', JSON.stringify(mobLayout));
  await shot(path.join(RELAY, '..', 'out', 'side-pg-menu-phone-drawer.png'));

  // 手机点项目名：收起事项，抽屉不关、不跳进项目详情
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-name`, 400);
  check((await js(`document.body.classList.contains('drawer-open')`)) && (await js(`location.hash || '#/'`)) === '#/', '手机：点项目名不关抽屉、不跳详情');
  awen = await pgTasks('Awen');
  check(awen.rows.length === 0 && awen.exp === 'false', '手机：点项目名收起项目下事项', JSON.stringify(awen));
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-name`, 400);
  awen = await pgTasks('Awen');
  check(awen.rows.length === 1 && awen.exp === 'true', '手机：再点项目名展开项目下事项', JSON.stringify(awen));

  // 手机点空项目名（GrolliaTag）：不关抽屉、不跳详情、展开柔和提示
  await click(`#side .side-pg[data-g=${JSON.stringify(gtag.key)}] .side-pg-name`, 400);
  gtag = await pgTasks('GrolliaTag');
  check((await js(`document.body.classList.contains('drawer-open')`)) && (await js(`location.hash || '#/'`)) === '#/' && gtag.exp === 'true' && /没有在做的事项/.test(gtag.empty), '手机：点空项目不跳详情、展开空提示', JSON.stringify(gtag));

  // 手机点 ⋯：弹出底部 Action Sheet，抽屉仍在后方
  await click(`#side .side-pg[data-g=${JSON.stringify(awen.key)}] .side-pg-more`, 500);
  const mobSheet = await js(`JSON.stringify((() => {
    const d = document.querySelector('dialog.sheet[open]');
    return {
      open: !!d,
      drawerStillOpen: document.body.classList.contains('drawer-open'),
      title: d?.querySelector('.sheet-title')?.innerText.trim() ?? '',
      items: [...(d?.querySelectorAll('.sheet-group .sheet-item') ?? [])].map((e) => e.innerText.replace(/\\s+/g, ' ').trim()),
    };
  })())`).then(JSON.parse);
  check(mobSheet.open && mobSheet.drawerStillOpen && mobSheet.title === 'Awen', '手机：点 ⋯ 弹出底部菜单且标题为项目名', JSON.stringify(mobSheet));
  check(mobSheet.items.some((x) => /项目详情/.test(x)) && mobSheet.items.some((x) => /在这个项目开事项/.test(x)), '手机：⋯ 菜单有“项目详情”和“在这个项目开事项”', JSON.stringify(mobSheet.items));
  await shot(path.join(RELAY, '..', 'out', 'side-pg-menu-phone-sheet.png'));

  // 点「项目详情」：抽屉收起，进入项目详情页
  await click('dialog.sheet[open] .sheet-group .sheet-item[data-i="0"]', 1000);
  check(!(await js(`document.body.classList.contains('drawer-open')`)) && (await js(`location.hash`)) === '#/pg/' + encodeURIComponent(awen.key).replace(/~/g, '%7E'), '手机：点 ⋯ › 项目详情 收起抽屉并进入项目详情页', await js(`location.hash`));

  // 手机再点 ⋯ › 在这个项目开事项：进入新事项页且带该项目
  await go('#/');
  await click('[data-action="drawer-open"]', 500);
  const wf = await pgTasks('demoapp-workflow');
  await click(`#side .side-pg[data-g=${JSON.stringify(wf.key)}] .side-pg-more`, 500);
  await click('dialog.sheet[open] .sheet-group .sheet-item[data-i="1"]', 1100);
  const ntHash = await js(`location.hash`);
  const ntHint = await js(`(__doc().querySelector('#nt-hint')?.innerText ?? '') + ' / ' + (__doc().querySelector('#nt-proj-text')?.innerText ?? '')`);
  check(ntHash === '#/t/new' && /demoapp-workflow/.test(ntHint) && !(await js(`document.body.classList.contains('drawer-open')`)), '手机：点 ⋯ › 在这个项目开事项 带着项目进入新事项页', ntHash + ' ' + ntHint);

  check(!pageErrs.length, '全程页面没有脚本和控制台报错', pageErrs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.stack);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  chrome.kill(); relay.kill(); mac.close(); try { pc.close(); } catch {}
  process.exit(bad ? 1 : 0);
}
