// 真浏览器检查（本机 Chrome，无头）：项目 + 位置（relay/src/projreg.ts、public/projloc.js，docs/project-concept.md 第四节）。
// - 左栏「＋ 项目」新建一个没有位置的项目：左栏、项目页都有它
// - 在这个项目开事项（网页、秘书 create_task）：事项归这个项目（projectKey），工人开在普通对话（空工作目录）里，规矩照样带上
// - 「位置」标签列出文件夹和类型（git 仓库 / 多仓库文件夹 / 普通文件夹）；「挂一个文件夹」把文件夹挪进来，「移出」回到原来的分组
// - 输入框上方项目选择里有没有位置的项目；页面没有报错
// 截图写到 out/projreg-*.png（电脑 1280、手机 390）
// 用法（在仓库根目录）：node relay/test/ui-projreg.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const OUT = path.join(RELAY, '..', 'out');
fs.mkdirSync(OUT, { recursive: true });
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

// 假 agent：家里 Mac 上一个 git 仓库、一个多仓库文件夹、一个普通文件夹；公司 PC 上一个 git 仓库
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ruledoc'];
const CHAT = { id: '_chat', name: '普通对话', path: '/tmp/chat', isGit: false, chat: true };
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
const mac = await mkAgent('mac', '家里Mac', [CHAT,
  { id: 'game', name: 'game', path: '/Users/me/code/game', isGit: true, remote: 'github.com/me/game' },
  { id: 'wf', name: 'demoapp-workflow', path: '/Users/me/code/demoapp-workflow', isGit: false, multiRepo: true },
  { id: 'notes', name: 'notes', path: '/Users/me/Documents/notes', isGit: false }]);
const pc = await mkAgent('pc', '公司PC', [CHAT, { id: 'site', name: 'site', path: 'D:\\code\\site', isGit: true, remote: 'github.com/me/site' }]);
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页（发请求、看 state）
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const lastState = () => cmsgs.filter((m) => m.t === 'state').at(-1);
const lastTasks = () => cmsgs.filter((m) => Array.isArray(m.tasks)).at(-1)?.tasks ?? [];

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
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.writeFileSync(path.join(OUT, file), Buffer.from(r.result.data, 'base64')); };
const go = async (hash) => { await js(`location.hash = ${JSON.stringify(hash)}; 1`); await sleep(900); };
const click = async (sel, ms = 500) => { const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return 0; e.click(); return 1; })()`); if (!r) throw new Error('找不到 ' + sel); await sleep(ms); };
const clickText = async (sel, re, ms = 600) => { const r = await js(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => ${re}.test(x.innerText)); if (!e) return 0; e.click(); return 1; })()`); if (!r) throw new Error('找不到 ' + sel + ' ' + re); await sleep(ms); };
const text = (sel) => js(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
const sideGroups = () => js(`JSON.stringify([...document.querySelectorAll('#side .side-pg-name')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim()))`).then(JSON.parse);
/** 左栏某个项目下面的事项标题 */
const sideTasksOf = (name) => js(`(() => { const rows = [...document.querySelectorAll('#side .side-tasks > *')]; const i = rows.findIndex((e) => e.matches('.side-pg') && e.querySelector('.side-pg-name').firstChild.textContent.trim() === ${JSON.stringify(name)}); if (i < 0) return '[]'; const out = []; for (const e of rows.slice(i + 1)) { if (e.matches('.side-pg, .side-gh, .side-gf')) break; if (e.matches('.side-t-row')) out.push(e.innerText.replace(/\\s+/g, ' ')); } return JSON.stringify(out); })()`).then(JSON.parse);

try {
  csend({ t: 'set_current_machine', machineId: 'mac' });
  await sleep(200);
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('rc_sup_project'); location.hash = '#/'; location.reload(); 1`);
  await sleep(2500);

  // ---- 新建一个没有位置的项目（左栏「＋ 项目」→ 对话框） ----
  await click('#side [data-action="ploc-new"]');
  check(await js(`!!document.querySelector('dialog.modal[open] input[name="name"]')`), '左栏「＋ 项目」弹出新建项目对话框');
  const dlg = await text('dialog.modal[open]');
  check(/先不挂文件夹/.test(dlg) && /挂电脑上的文件夹/.test(dlg), '对话框里能选“先不挂文件夹 / 挂电脑上的文件夹”', dlg);
  await shot('projreg-new-desktop.png');
  await js(`(() => { const d = document.querySelector('dialog.modal[open]'); d.querySelector('input[name="name"]').value = '写书'; d.querySelector('textarea[name="desc"]').value = '一本讲 AI 助手的书，章节草稿和资料'; d.querySelector('button[value="ok"]').click(); return 1; })()`);
  await sleep(1200);
  const groups = lastState()?.projGroups ?? [];
  const book = groups.find((g) => g.name === '写书');
  check(book && book.user && book.folders.length === 0 && /AI 助手/.test(book.desc), 'state 的 projGroups 里有新项目（用户建的、没有位置）', JSON.stringify(groups));
  const key = book?.key ?? '';
  check(await js(`location.hash`) === '#/pg/' + encodeURIComponent(key), '建好就进了这个项目的项目页', await js('location.hash'));
  check(/写书/.test(await text('.bar .title')) && /AI 助手/.test(await text('.bar .title')), '项目页标题：名字 + 简介', await text('.bar .title'));
  const tabs = await js(`JSON.stringify([...document.querySelectorAll('.pg-tab')].map((e) => e.innerText))`).then(JSON.parse);
  check(tabs.join('/') === '事项/位置/规矩/做过的事', '项目页有 事项 / 位置 / 规矩 / 做过的事', JSON.stringify(tabs));
  check(/还没有位置/.test(await text('.pg-page')), '事项标签说明：没有位置的项目事项在空工作目录里干活', (await text('.pg-page')).slice(0, 200));
  let side = await sideGroups();
  check(side.some((x) => /^写书 没有位置/.test(x)), '左栏列出这个还没有事项的项目（写着“没有位置”）', JSON.stringify(side));

  // ---- 网页上在这个项目开事项：工人开在普通对话里，事项归这个项目，规矩照样带 ----
  await creply({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：写书\n- 用第一人称写\n' });
  await click('.ploc-bar [data-action="ploc-task"]', 900);
  const hint = await text('#nt-hint');
  check(/在项目「写书」中执行（没有位置/.test(hint) && /家里Mac · 写书/.test(await text('#nt-proj-text')), '新事项页带着项目（没有位置，在当前电脑上用空工作目录）', hint + ' / ' + (await text('#nt-proj-text')));
  await js(`(() => { const ta = document.querySelector('#nt-text'); ta.value = '写第一章：AI 助手是什么'; ta.dispatchEvent(new Event('input')); document.querySelector('#nt-send').click(); return 1; })()`);
  const run1 = await waitFor((m) => m.t === 'run' && /第一章/.test(m.text), '第一章的工人');
  check(run1.projectId === '_chat', '工人开在家里Mac的普通对话里（空工作目录）', run1.projectId);
  check(/用第一人称写/.test(run1.ruleDoc ?? ''), '工人带上了这个项目的规矩', run1.ruleDoc);
  await sleep(500);
  const t1 = lastTasks().find((t) => /第一章/.test(t.title));
  check(t1?.projectKey === key && t1?.project === '写书', '事项记了项目 key 和项目名', JSON.stringify({ projectKey: t1?.projectKey, project: t1?.project }));
  mac.send(JSON.stringify({ t: 'event', sessionId: t1.sessionIds[0], event: { kind: 'status', state: 'running' } }));
  await go('#/pg/' + encodeURIComponent(key));
  check(/写第一章/.test(await text('.pg-page')), '项目页「事项」里有这件事', (await text('.pg-page')).slice(0, 200));
  check((await sideTasksOf('写书')).some((x) => /写第一章/.test(x)), '左栏这件事在「写书」组里（不落到其他）', JSON.stringify(await sideGroups()));

  // ---- 秘书 create_task 写这个项目：不拒，开在普通对话里 ----
  csend({ t: 'sup_send', text: '开事项：整理资料' });
  const r = await waitFor((m) => m.t === 'sup_run' && m.role !== 'lead' && m.trigger === 'user', 'Awen 轮');
  check(/\[u:[0-9a-f]+\] [^\n]*写书[^\n]* · 没有位置（事项在空工作目录里干活）/.test(r.prompt), "Awen 的项目列表里有没有位置的项目", (r.prompt.match(/## 项目[^#]*/) ?? [""])[0]);
  const res = await new Promise((resolve) => {
    replies.set('c1', resolve);
    mac.send(JSON.stringify({ t: 'sup_call', roundId: r.roundId, reqId: 'c1', tool: 'create_task', args: { title: '整理资料', text: '把资料整理成提纲', project: '写书' } }));
  });
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  check(res.ok, 'Awen create_task 写没有位置的项目：开成了（不再说这台电脑上没有）', JSON.stringify(res));
  const run2 = await waitFor((m) => m.t === 'run' && /提纲/.test(m.text), '整理资料的工人');
  check(run2.projectId === '_chat', 'Awen 开的事项也在普通对话里干活', run2.projectId);
  await sleep(400);
  const t2 = lastTasks().find((t) => t.title === '整理资料');
  check(t2?.projectKey === key, 'Awen 开的事项也归这个项目', JSON.stringify(t2?.projectKey));

  // 用户项目和文件夹同名：用户项目优先（家里Mac 上后来多了一个叫“写书”的文件夹）
  const macProjects = [CHAT,
    { id: 'game', name: 'game', path: '/Users/me/code/game', isGit: true, remote: 'github.com/me/game' },
    { id: 'wf', name: 'demoapp-workflow', path: '/Users/me/code/demoapp-workflow', isGit: false, multiRepo: true },
    { id: 'notes', name: 'notes', path: '/Users/me/Documents/notes', isGit: false }];
  mac.send(JSON.stringify({ t: 'projects', projects: [...macProjects, { id: 'shu', name: '写书', path: '/Users/me/shu', isGit: false }] }));
  await sleep(400);
  csend({ t: 'sup_send', text: '开事项：列目录' });
  const r4 = await waitFor((m) => m.t === 'sup_run' && m.role !== 'lead' && m.trigger === 'user', 'Awen 轮');
  const res4 = await new Promise((resolve) => { replies.set('c4', resolve); mac.send(JSON.stringify({ t: 'sup_call', roundId: r4.roundId, reqId: 'c4', tool: 'create_task', args: { title: '列目录', text: '列出章节目录', project: '写书' } })); });
  mac.send(JSON.stringify({ t: 'sup_done', roundId: r4.roundId, ok: true, text: '' }));
  const run4 = await waitFor((m) => m.t === 'run' && /章节目录/.test(m.text), '列目录的工人');
  check(res4.ok && run4.projectId === '_chat', '和文件夹同名时用户项目优先（开在普通对话，不进那个文件夹）', JSON.stringify({ ok: res4.ok, pid: run4.projectId }));
  mac.send(JSON.stringify({ t: 'projects', projects: macProjects }));
  // 没点名用户项目的事项不记 key（照旧按工人所在文件夹归组）
  const plain = await creply({ t: 'task_create', title: '修关卡', text: '修关卡', projectId: 'mac/game' });
  check(plain.ok && !plain.data.task.projectKey, '普通文件夹里开的事项不记项目 key', JSON.stringify(plain.data?.task?.projectKey));
  await waitFor((m) => m.t === 'run' && /修关卡/.test(m.text), '修关卡的工人');

  // ---- 位置标签：自动分组的项目列出文件夹和类型 ----
  const gameKey = lastState().projects.find((p) => p.id === 'mac/game').group.key;
  await go('#/pg/' + encodeURIComponent(gameKey));
  await click('.pg-tab[data-tab="位置"]', 600);
  const gameLoc = await text('.pg-page');
  check(/家里Mac/.test(gameLoc) && /\/Users\/me\/code\/game/.test(gameLoc) && /git 仓库/.test(gameLoc) && /worktree/.test(gameLoc), '位置标签：电脑、路径、类型（git 仓库，每个事项一个 worktree）', gameLoc.slice(0, 300));
  const wfKey = lastState().projects.find((p) => p.id === 'mac/wf').group.key;
  await go('#/pg/' + encodeURIComponent(wfKey));
  await click('.pg-tab[data-tab="位置"]', 600);
  check(/多仓库文件夹/.test(await text('.pg-page')), '多仓库文件夹识别出来', (await text('.pg-page')).slice(0, 200));

  // ---- 给「写书」挂一个文件夹（从已有的里选），位置标签列出它；移出后回到原来的分组 ----
  await go('#/pg/' + encodeURIComponent(key));
  await click('.pg-tab[data-tab="位置"]', 600);
  check(/还没有位置/.test(await text('.pg-page')) && /项目信息/.test(await text('.pg-page')), '没有位置时：说明一句，下面有项目信息（改名 / 删除）', (await text('.pg-page')).slice(0, 300));
  await click('[data-action="ploc-attach"]', 600);
  const items = await js(`JSON.stringify([...document.querySelectorAll('dialog.sheet[open] .sheet-item:not(.cancel)')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()))`).then(JSON.parse);
  check(items.some((x) => /^notes · 家里Mac/.test(x) && /普通文件夹/.test(x)) && items.some((x) => /^site · 公司PC/.test(x)) && items.some((x) => /添加新文件夹/.test(x)), '挂文件夹：列出各台电脑上的文件夹 + 添加新文件夹', JSON.stringify(items));
  await clickText('dialog.sheet[open] .sheet-item', '/^notes/', 1200);
  const notes = lastState().projects.find((p) => p.id === 'mac/notes');
  check(notes?.group?.key === key && notes?.group?.name === '写书', '文件夹挂到了「写书」（state 里它的组变了）', JSON.stringify(notes?.group));
  check(!(lastState().projGroups ?? []).some((g) => g.key === 'p:mac/notes'), 'notes 原来的自动分组没了');
  const bookLoc = await text('.pg-page');
  check(/\/Users\/me\/Documents\/notes/.test(bookLoc) && /普通文件夹/.test(bookLoc) && /排队/.test(bookLoc), '位置标签列出挂上的文件夹：普通文件夹（排队）', bookLoc.slice(0, 300));
  await shot('projreg-loc-desktop.png');
  side = await sideGroups();
  check(!side.some((x) => /^notes/.test(x)), '左栏没有单独的 notes 组', JSON.stringify(side));

  // 改名：项目页、左栏跟着变
  const up = await creply({ t: 'proj_reg', op: 'update', key, name: '写书计划', desc: '一本讲 AI 助手的书' });
  check(up.ok, '改名成功', JSON.stringify(up));
  await sleep(800);
  check(/写书计划/.test(await text('.bar .title')), '改名后项目页标题跟着变', await text('.bar .title'));
  check((await sideTasksOf('写书计划')).some((x) => /写第一章/.test(x)), '改名后事项还在这个项目下', JSON.stringify(await sideGroups()));
  const dup = await creply({ t: 'proj_reg', op: 'create', name: 'GAME' });
  check(!dup.ok && /已经有/.test(dup.error), '不能和已有项目重名', JSON.stringify(dup));

  // 移出
  await click(`[data-action="ploc-out"][data-folder="mac/notes"]`, 1200);
  check(lastState().projects.find((p) => p.id === 'mac/notes')?.group?.key === 'p:mac/notes', '移出后回到原来的分组', JSON.stringify(lastState().projects.find((p) => p.id === 'mac/notes')?.group));
  check(!/Documents\/notes/.test(await text('.pg-page')), '位置标签里没有它了');

  // ---- 手机 390：抽屉里有这个项目；项目页、位置标签能用；输入框上方项目选择里有它 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await go('#/');
  await click('[data-action="drawer-open"]', 700);
  side = await sideGroups();
  check(side.some((x) => /^写书计划/.test(x)), '手机抽屉里有这个项目', JSON.stringify(side));
  check(await js(`!!document.querySelector('#side [data-action="ploc-new"]')`), '手机抽屉里也有「＋ 项目」');
  await shot('projreg-drawer-mobile.png');
  await go('#/pg/' + encodeURIComponent(key));
  await click('.pg-tab[data-tab="位置"]', 600);
  const overflow = await js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
  check(!overflow, '手机上项目页不横向溢出');
  await shot('projreg-loc-mobile.png');
  check(await js(`supProjectChoices().some((p) => p.name === '写书计划')`), '输入框上方的项目选择里有没有位置的项目');

  // ---- 挂的文件夹都找不到了（电脑被移除）：不当成没有位置，开事项报原因；位置标签列出“找不到” ----
  const lab = await mkAgent('lab', '实验室PC', [CHAT, { id: 'data', name: 'labdata', path: '/data', isGit: false }]);
  await sleep(300);
  const u2 = await creply({ t: 'proj_reg', op: 'create', name: '实验', folderId: 'lab/data' });
  check(u2.ok, '新建项目时挂上文件夹', JSON.stringify(u2));
  lab.close();
  await sleep(400);
  csend({ t: 'forget_machine', machineId: 'lab' });
  await sleep(500);
  const g2 = (lastState().projGroups ?? []).find((g) => g.key === u2.data.key);
  check(g2 && !g2.folders.length && g2.missing?.[0] === 'lab/data', '电脑移除后：项目记着找不到的文件夹', JSON.stringify(g2));
  const bad2 = await creply({ t: 'task_create', title: '跑实验', text: '跑实验', projectKey: u2.data.key });
  check(!bad2.ok && /位置都不在线 \/ 找不到/.test(bad2.error), '开事项不会悄悄开在普通对话里，说明原因', JSON.stringify(bad2));
  await go('#/pg/' + encodeURIComponent(u2.data.key));
  await click('.pg-tab[data-tab="位置"]', 600);
  const lostText = await text('.pg-page');
  check(/找不到/.test(lostText) && /这台电脑已经移除了/.test(lostText) && !/还没有位置/.test(lostText), '位置标签列出找不到的文件夹（不是“没有位置”）', lostText.slice(0, 300));
  await click('[data-action="ploc-out"][data-folder="lab/data"]', 1000);
  check(!(lastState().projGroups ?? []).find((g) => g.key === u2.data.key)?.missing, '找不到的文件夹也能移出');

  // ---- 删除：事项回到原来的分组（普通对话 → 其他），不删文件 ----
  const del = await creply({ t: 'proj_reg', op: 'delete', key });
  check(del.ok && !(lastState().projGroups ?? []).some((g) => g.key === key), '删除项目', JSON.stringify(del));
  check(!pageErrs.length, '页面没有报错', pageErrs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.stack);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  chrome.kill(); relay.kill(); mac.close(); pc.close();
  process.exit(bad ? 1 : 0);
}
