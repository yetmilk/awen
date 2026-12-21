// 真浏览器检查（本机 Chrome，无头，390 宽触摸真点 + 1280 宽电脑网页）：添加项目入口。
// - 事项页右上「＋」：第一次有提示；点开是“新事项 / 添加项目”
// - 选电脑：离线的电脑列出来、标“离线”、点不了
// - 添加页：路径格式错（不发给电脑）、路径不存在、已经添加过、电脑中途掉线 / 重新连上、提交时掉线（中继马上报错，不等 60 秒）
// - 项目名可选：填了带给电脑，不填用文件夹名；加好后弹出“在这个项目开事项”，事项开在那台电脑上、第一句话写明项目
// - 全部会话里电脑旁带字的「＋ 项目」，离线也显示（点了说原因）；设置页「项目」组最后一行「添加项目」
// 截图写到 out/ui-add-project-*.png
// 用法（在仓库根目录）：node relay/test/ui-add-project.mjs relay（CHROME=Chrome 可执行文件路径）
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const WIN = process.platform === 'win32';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-addp-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relayOpts = { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] };
// Windows 上 npx 是 .cmd，要经过 shell；其他系统单独一个进程组，结束时整组杀掉
const relay = WIN ? spawn('npx tsx src/server.ts', { ...relayOpts, shell: true }) : spawn('npx', ['tsx', 'src/server.ts'], { ...relayOpts, detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const killRelay = () => {
  try {
    if (WIN) execSync(`taskkill /pid ${relay.pid} /T /F`, { stdio: 'ignore' });
    else process.kill(-relay.pid, 'SIGKILL'); // 整个进程组（npx 里面的 node 也杀掉）
  } catch {}
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// ---------- 假电脑：家里台式机（Windows 路径）、MacBook（/ 路径）、公司笔记本（连过一次就离线） ----------
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'projects', 'help', 'mem'];
const FS = {
  pc: { root: ['C:\\', 'D:\\'], tree: { 'C:\\': ['Users'], 'C:\\Users': [], 'D:\\': ['Code'], 'D:\\Code': ['blog', 'myapp', 'shop'], 'D:\\Code\\blog': ['src'], 'D:\\Code\\blog\\src': [], 'D:\\Code\\shop': [], 'D:\\Code\\myapp': [] } },
  mac: { root: null, tree: { '/': ['Users'], '/Users': ['me'], '/Users/me': ['code'], '/Users/me/code': ['site', 'app'], '/Users/me/code/site': [], '/Users/me/code/app': [] } },
};
const joinP = (id, a, b) => (id === 'pc' ? (a.endsWith('\\') ? a + b : `${a}\\${b}`) : a === '/' ? `/${b}` : `${a}/${b}`);
const parentP = (id, p) => {
  if (id === 'pc') { if (/^[A-Z]:\\$/.test(p)) return ''; const q = p.slice(0, p.lastIndexOf('\\')); return /^[A-Z]:$/.test(q) ? q + '\\' : q; }
  if (p === '/') return null; const i = p.lastIndexOf('/'); return i === 0 ? '/' : p.slice(0, i);
};
const projects = {
  pc: [{ id: 'myapp', name: 'myapp', path: 'D:\\Code\\myapp', isGit: true }],
  mac: [{ id: 'app', name: 'app', path: '/Users/me/code/app', isGit: true }],
};
const agentMsgs = [];
const agents = {};
const hooks = { dropOnAdd: null };
function mkAgent(id, name) {
  return new Promise((resolve) => {
    const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
    const reply = (reqId, ok, d) => a.send(JSON.stringify({ t: 'reply', reqId, ok, ...(ok ? { data: d } : { error: d }) }));
    a.onmessage = (e) => {
      const m = JSON.parse(e.data);
      agentMsgs.push({ ...m, _machine: id });
      if (m.t === 'list_dir') {
        const fsx = FS[id];
        if (!m.path) {
          if (fsx.root) return reply(m.reqId, true, { path: null, parent: null, dirs: fsx.root.map((d) => ({ name: d.slice(0, 2), path: d, isGit: false })), shortcuts: [] });
          m.path = '/';
        }
        const p = m.path === '/' ? '/' : m.path.replace(/[\\/]+$/, '') + (/^[A-Z]:$/.test(m.path.replace(/[\\/]+$/, '')) ? '\\' : '');
        if (!fsx.tree[p]) return reply(m.reqId, false, `文件夹不存在：${p}`);
        return reply(m.reqId, true, { path: p, parent: parentP(id, p), dirs: fsx.tree[p].map((n) => ({ name: n, path: joinP(id, p, n), isGit: n !== 'src' })), isGit: false, shortcuts: [] });
      }
      if (m.t === 'add_project') {
        if (hooks.dropOnAdd === id) { hooks.dropOnAdd = null; a.close(); return; } // 提交过程中掉线：不回复
        const p = m.path.replace(/[\\/]+$/, '');
        if (!FS[id].tree[p]) return reply(m.reqId, false, `文件夹不存在：${p}`);
        let pr = projects[id].find((x) => x.path.toLowerCase() === p.toLowerCase());
        if (!pr) {
          pr = { id: p.split(/[\\/]/).pop().toLowerCase(), name: m.name || p.split(/[\\/]/).pop(), path: p, isGit: true };
          projects[id].push(pr);
        }
        reply(m.reqId, true, { projectId: pr.id });
        a.send(JSON.stringify({ t: 'projects', projects: projects[id] }));
        return;
      }
      if (m.reqId && m.t !== 'sup_run') reply(m.reqId, true, {});
    };
    a.onopen = () => {
      a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: projects[id] ?? [], running: [], features: FEATURES }));
      agents[id] = a;
      setTimeout(() => resolve(a), 150);
    };
  });
}
await mkAgent('pc', '家里台式机');
await mkAgent('mac', 'MacBook');
const lap = await mkAgent('lap', '公司笔记本');
lap.close();
await sleep(300);
const waitAgent = async (pred, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) return m; await sleep(50); } return null; };

const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const login = await post('/api/login', { username: 'admin', password: 'pw123456' });
// 当前电脑设成 MacBook：从台式机上的项目开事项时，事项要开在台式机上（不是当前电脑）
{
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  await new Promise((r) => (c.onopen = r));
  c.send(JSON.stringify({ t: 'set_current_machine', machineId: 'mac' }));
  await sleep(300);
  c.close();
}

// ---------- 浏览器 ----------
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const CHROME = process.env.CHROME || (WIN ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
fs.mkdirSync('out', { recursive: true });
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`out/ui-add-project-${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', `out/ui-add-project-${name}.png`); };
await cmd('Page.enable'); await cmd('Runtime.enable');
const mobile = async () => {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
};
await mobile();
async function tapXY(x, y) {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(700);
}
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await tapXY(r.x, r.y);
  return r;
}
async function type(sel, value) {
  await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`);
  await cmd('Input.insertText', { text: value });
  await sleep(200);
}
async function openPath(p) {
  await ev(`(() => { const e = document.querySelector('#browse-input'); e.value = ''; return 1; })()`);
  await type('#browse-input', p);
  await tap('#browse-form button[type=submit]');
  await sleep(300);
}
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };
const waitFor = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
const text = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length).map(e => e.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`);
const sheetItems = () => ev(`JSON.stringify([...document.querySelectorAll('dialog.sheet .sheet-item:not(.cancel)')].map(b => ({ t: b.innerText.replace(/\\s+/g, ' ').trim(), d: b.disabled })))`).then(JSON.parse);
const toastText = () => ev(`[...document.querySelectorAll('#toasts .toast')].map(e => e.innerText).join(' ')`);
const closeSheets = () => ev(`document.querySelectorAll('dialog.sheet').forEach(d => d.close()); 1`);

try {
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('rc_addp_tip'); location.hash = '#/tasks'; location.reload(); 1`);
  await sleep(2200);

  // ---------- A：事项页「＋」 ----------
  check(await waitFor(`!!document.querySelector('.addp-tip')`), '事项页第一次打开：「＋」下面提示“添加项目也在这里”', await text('.bar'));
  await shot('1-tasks-tip');
  await tap('[data-action="addp-plus"]');
  let items = await sheetItems();
  check(items.length === 2 && /新事项/.test(items[0].t) && /添加项目/.test(items[1].t), '点「＋」：菜单是 新事项 / 添加项目', JSON.stringify(items));
  check(!(await ev(`!!document.querySelector('.addp-tip')`)), '点过「＋」后提示不再显示');
  await shot('2-plus-menu');
  await tap('dialog.sheet .sheet-item', '添加项目');
  items = await sheetItems();
  const lapItem = items.find((x) => /公司笔记本/.test(x.t));
  check(items.length === 3 && lapItem?.d && /离线/.test(lapItem.t) && items.filter((x) => !x.d).length === 2, '选电脑：3 台都列出，离线的标“离线”、点不了', JSON.stringify(items));
  check(/在线 · 1 个项目/.test(items.find((x) => /家里台式机/.test(x.t))?.t ?? ''), '在线电脑写着项目数', JSON.stringify(items));
  await shot('3-pick-machine');
  await tap('dialog.sheet .sheet-item:disabled', '公司笔记本');
  check(await ev(`!!document.querySelector('dialog.sheet[open]')`) && /#\/tasks/.test(await ev('location.hash')), '点离线电脑：没反应（还在选电脑）');
  await tap('dialog.sheet .sheet-item', '家里台式机');
  check(await waitFor(`/#\\/add\\/pc/.test(location.hash) && !!document.querySelector('.dir-row')`), '选台式机：进入现有的添加页（逐级浏览）', await ev('location.hash'));

  // 路径格式错：网页上直接说，不发给电脑
  const nList = agentMsgs.filter((m) => m.t === 'list_dir').length;
  await openPath('projects\\blog');
  check(/路径格式不对/.test(await text('.addp-msg.err')) && /盘符/.test(await text('.addp-msg.err')), '路径格式错：说明要以盘符开头', await text('.addp-msg'));
  check(agentMsgs.filter((m) => m.t === 'list_dir').length === nList, '路径格式错：没有发给电脑');
  check((await ev(`document.querySelector('#browse-input').value`)) === 'projects\\blog', '格式错时输入框保留填的内容');
  check(!(await ev(`!!document.querySelector('.browse-foot')`)), '格式错时不显示添加按钮');
  await shot('4-bad-format');

  // 路径不存在
  await openPath('D:\\Code\\nope');
  check(await waitFor(`/文件夹不存在：D:\\\\Code\\\\nope/.test(document.querySelector('.addp-msg.err')?.innerText ?? '')`), '路径不存在：显示电脑报的原因', await text('.addp-msg'));
  check(/检查拼写/.test(await text('.addp-msg.err')), '路径不存在：告诉怎么办');
  await shot('5-not-found');

  // 已经添加过
  await openPath('D:\\Code\\myapp');
  check(await waitFor(`/已经添加过了/.test(document.querySelector('.browse-foot')?.innerText ?? '')`), '已经添加过：底栏说明是哪个项目', await text('.browse-foot'));
  check(/在「myapp」开事项/.test(await text('.browse-foot')) && !(await ev(`!!document.querySelector('[data-action="add-project"]')`)), '已经添加过：没有“添加”，改成“开事项”');
  await shot('6-already');

  // 正常的文件夹（带引号粘贴）+ 项目名
  await openPath('"D:\\Code\\blog"');
  check(await waitFor(`!!document.querySelector('#addp-name')`), '正常文件夹：底栏有“项目名”输入框');
  check(/blog（可不填，默认用文件夹名）/.test(await ev(`document.querySelector('#addp-name').placeholder`)), '项目名默认提示文件夹名');
  check(/添加「blog」/.test(await text('[data-action="add-project"]')), '不填名字：按钮写文件夹名');
  await type('#addp-name', '我的博客');
  check(/添加「我的博客」/.test(await text('[data-action="add-project"]')), '填了名字：按钮跟着变', await text('[data-action="add-project"]'));
  await shot('7-ready');

  // 填的过程中电脑掉线 → 提示、按钮变灰、填的不丢；连上后恢复
  agents.pc.close();
  check(await waitFor(`/家里台式机 断开了/.test(document.querySelector('.addp-msg.warn')?.innerText ?? '')`), '电脑中途掉线：添加页马上提示');
  check(await ev(`document.querySelector('[data-action="add-project"]').disabled`), '掉线时添加按钮变灰');
  check((await ev(`document.querySelector('#addp-name').value`)) === '我的博客', '掉线时项目名不丢');
  await shot('8-offline');
  await mkAgent('pc', '家里台式机');
  check(await waitFor(`!document.querySelector('.addp-msg.warn') && !document.querySelector('[data-action="add-project"]').disabled`), '电脑连上后：提示消失、按钮恢复');
  check((await ev(`document.querySelector('#addp-name').value`)) === '我的博客', '重新连上后项目名还在');

  // 提交时掉线：中继马上报错（不等 60 秒超时）
  hooks.dropOnAdd = 'pc';
  const t0 = Date.now();
  await tap('[data-action="add-project"]');
  check(await waitFor(`/断开了，没收到电脑的结果/.test(document.querySelector('.browse-foot')?.innerText ?? '')`, 5000), '提交时掉线：几秒内说明“断开了，没收到结果”', await text('.browse-foot'));
  check(Date.now() - t0 < 6000, `提交时掉线：${Date.now() - t0}ms 就报错（不等 60 秒）`);
  check(/项目可能没加上/.test(await text('.browse-foot')), '提交时掉线：说明可能没加上、连上后再点');
  await shot('9-drop-submit');
  await mkAgent('pc', '家里台式机');
  await waitFor(`!document.querySelector('[data-action="add-project"]')?.disabled`);

  // 正常添加
  await tap('[data-action="add-project"]');
  const add = await waitAgent((m) => m.t === 'add_project' && m._machine === 'pc' && m.name === '我的博客');
  check(add?.path === 'D:\\Code\\blog', '提交：电脑收到路径和项目名', JSON.stringify(add));
  check(await waitFor(`/已添加项目「我的博客」/.test(document.querySelector('dialog.sheet[open]')?.innerText ?? '')`), '加好了：弹出“已添加项目「我的博客」”', await text('dialog.sheet'));
  check(/#\/tasks/.test(await ev('location.hash')), '加好了：回到事项页', await ev('location.hash'));
  items = await sheetItems();
  check(/在这个项目开事项/.test(items[0]?.t ?? '') && items.some((x) => /看项目列表/.test(x.t)), '加好了：可以直接开事项、看项目列表', JSON.stringify(items));
  await shot('10-added');

  // 在这个项目开事项：事项开在台式机上（当前电脑是 MacBook），第一句话写明项目
  await tap('dialog.sheet .sheet-item', '在这个项目开事项');
  check(await waitFor(`/家里台式机 · 我的博客/.test(document.querySelector('#nt-proj-text')?.innerText ?? '')`), '新建事项页上选好了项目「家里台式机 · 我的博客」', await text('.nt-page'));
  await shot('11-task-form');
  await type('#nt-text', '首页按月归档');
  await tap('#nt-send');
  const run = await waitAgent((m) => m.t === 'sup_run' && m.role === 'lead', 8000);
  check(await waitFor(`S.tasks.some(t => t.title === '首页按月归档' && t.machineId === 'pc')`), '事项开在台式机上（项目所在的电脑，不是当前电脑 MacBook）', await ev(`JSON.stringify(S.tasks.map(t => [t.title, t.machineId]))`));
  check(/在项目「我的博客」里做：家里台式机 上的 D:\\Code\\blog/.test(run?.prompt ?? ''), '交给负责 AI 的话里写明项目和文件夹', (run?.prompt ?? '').slice(-300));
  if (run) agents[run._machine]?.send(JSON.stringify({ t: 'sup_done', roundId: run.roundId, ok: true, text: '' }));

  // 全部会话：电脑旁带字的「＋ 项目」，离线也在
  await ev(`location.hash = '#/w'; 1`); await sleep(900);
  const btns = await ev(`JSON.stringify([...document.querySelectorAll('.addp-mbtn')].map(b => ({ m: b.dataset.machine, off: b.classList.contains('off'), t: b.innerText.trim() })))`).then(JSON.parse);
  check(btns.length === 3 && btns.every((b) => b.t === '项目') && btns.find((b) => b.m === 'lap')?.off, '全部会话：每台电脑都有「＋ 项目」，离线的是灰的', JSON.stringify(btns));
  check(/我的博客/.test(await text('.msec')), '全部会话：新项目出现在台式机下面');
  await tap('.addp-mbtn[data-machine="lap"]');
  check(/公司笔记本 离线/.test(await toastText()), '点离线电脑的「＋ 项目」：说原因', await toastText());
  await shot('12-workers');

  // ---------- B：设置页「项目」组最后一行 ----------
  await ev(`location.hash = '#/settings/projects'; 1`); await sleep(1200);
  check(await waitFor(`!!document.querySelector('[data-action="addp-start"]')`), '设置页：项目组有「添加项目」');
  await tap('[data-action="addp-start"]');
  items = await sheetItems();
  check(items.length === 3, '设置页添加项目：先选电脑', JSON.stringify(items));
  await tap('dialog.sheet .sheet-item', 'MacBook');
  check(await waitFor(`/#\\/add\\/mac/.test(location.hash) && !!document.querySelector('.dir-row')`), '选 MacBook：进入添加页');
  await openPath('code\\site');
  check(/以 \/ 开头/.test(await text('.addp-msg.err')), 'Mac 上填相对路径：说明要以 / 开头', await text('.addp-msg'));
  await openPath('/Users/me/code/site');
  await waitFor(`!!document.querySelector('[data-action="add-project"]')`);
  await tap('[data-action="add-project"]');
  const add2 = await waitAgent((m) => m.t === 'add_project' && m._machine === 'mac');
  check(add2 && add2.path === '/Users/me/code/site' && !add2.name, '不填项目名：只发路径（电脑用文件夹名）', JSON.stringify(add2));
  check(await waitFor(`/已添加项目「site」/.test(document.querySelector('dialog.sheet[open]')?.innerText ?? '')`), '加好了：用文件夹名「site」');
  check(/#\/settings\/projects$/.test(await ev('location.hash')), '从设置页来的：回到设置页', await ev('location.hash'));
  await closeSheets(); await sleep(400);
  check(/site/.test(await text('.sg-list')), '设置页项目列表里出现 site');
  await shot('13-settings');

  // ---------- 电脑网页（1280 宽） ----------
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/tasks'; location.reload(); 1`); await sleep(2200);
  await ev(`document.querySelector('[data-action="addp-plus"]').click(); 1`); await sleep(500);
  items = await sheetItems();
  check(items.length === 2 && /添加项目/.test(items[1].t), '电脑网页：事项页「＋」也是 新事项 / 添加项目', JSON.stringify(items));
  await shot('14-desktop-menu');
  await ev(`[...document.querySelectorAll('dialog.sheet .sheet-item')].find(b => b.innerText.includes('添加项目')).click(); 1`); await sleep(500);
  await ev(`[...document.querySelectorAll('dialog.sheet .sheet-item')].find(b => b.innerText.includes('家里台式机')).click(); 1`); await sleep(1200);
  check(await waitFor(`!!document.querySelector('#browse-input')`), '电脑网页：进入添加页');
  await ev(`(() => { const i = document.querySelector('#browse-input'); i.value = 'D:\\\\Code\\\\shop'; document.querySelector('#browse-form').requestSubmit(); return 1; })()`);
  check(await waitFor(`!!document.querySelector('#addp-name')`), '电脑网页：添加页有项目名');
  await shot('15-desktop-add');
  check(!errors.length, '页面没有脚本报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 异常', err, log.slice(-1500));
} finally {
  chrome.kill();
  for (const a of Object.values(agents)) try { a.close(); } catch {}
  killRelay();
  await sleep(500);
  try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
