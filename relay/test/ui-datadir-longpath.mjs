// 真浏览器检查（本机 Chrome，无头）：数据目录页的 Windows 路径过长提示（relay/public/datadir.js ddPathOverflow）+ 迁移记到服务器（datadirlog.ts）。
// 起因（12-15 LAPTOP-K4D2CFPH）：数据目录在 C:\Users\lenovo\AppData\Roaming\Errand\agent-home，Unity 工程里深的文件 + 工作目录前缀超过 260，
// 工作目录建不出来；一次迁移打断了工人，服务器上查不到迁到哪、成没成。
// 假电脑端（桩）的 datadir_status 带 pathTails（电脑端在 Windows 上算的“数据目录后面那一截”长度）。手机 390 / 电脑 1280 各走一遍，截图存 out/datadir-long-*.png。
// 用法（在仓库根目录）：node relay/test/ui-datadir-longpath.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const GB = 1024 ** 3;

// ---- 假电脑端（桩）：Windows 笔记本，数据目录在 AppData 下（路径深），E 盘空间多 ----
const FEATURES = ['lead', 'supervisor', 'files', 'report_status', 'worktree', 'self_update', 'disk', 'datadir'];
const DEEP = 'Assets/ArtAsset/动画/Grruzam Powerful Sword Animation(Great Sword, Katana)/Animation/M_Big_Sword/1_Movements/12__Turn_in_place/Inplace/M_Big_Sword@Turn_in_place_Idle_to_Jog_A.FBX.meta';
const TAIL = 1 + 2 + 1 + 'mygame'.length + 1 + 16 + 1 + DEEP.length; // \wt\mygame\<16>\<文件>（agent/src/longpath.ts pathTail）
const HOME = 'C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home';
const ST = {
  dataDir: HOME, worktreeDir: HOME + '\\wt', dataBytes: 13.5 * GB, worktreeBytes: 0,
  canMigrate: true, migrating: false, prevDataDirs: [], runningWorkers: 0,
  volumes: [{ path: 'C:\\', label: 'Windows-SSD', freeBytes: 14.6 * GB, totalBytes: 199 * GB, system: true, current: true }, { path: 'D:\\', label: 'Data', freeBytes: 125 * GB, totalBytes: 274 * GB }, { path: 'E:\\', label: '新加卷', freeBytes: 200 * GB, totalBytes: 931 * GB }],
  pathTails: [{ projectId: 'mygame', project: 'MyGame', tail: TAIL, longest: DEEP }],
};
const got = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const reply = (reqId, ok, d) => a.send(JSON.stringify({ t: 'reply', reqId, ok, ...(ok ? { data: d } : { error: d }) }));
a.onmessage = async (e) => {
  const m = JSON.parse(e.data); got.push(m);
  if (m.t === 'datadir_status') return reply(m.reqId, true, ST);
  if (m.t === 'datadir_migrate') {
    const prog = (phase, pct, message, result) => a.send(JSON.stringify({ t: 'datadir_progress', reqId: m.reqId, progress: { phase, pct, message, at: Date.now(), ...(result ? { result } : {}) } }));
    reply(m.reqId, true, { started: true });
    prog('prepare', 0, `准备迁移到 ${m.target}`);
    await sleep(300);
    prog('copy', 50, '复制中');
    await sleep(300);
    const from = ST.dataDir;
    Object.assign(ST, { dataDir: m.target, worktreeDir: `${m.target}\\wt` });
    return prog('done', 100, '完成', { ok: true, from, dataDir: m.target, bytes: 13.5 * GB, worktrees: 0 });
  }
  if (m.reqId) reply(m.reqId, true, {});
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'laptop', name: 'LAPTOP-TEST' }, projects: [{ id: 'mygame', name: 'MyGame', path: 'E:\\MyGame', isGit: true }], running: [], features: FEATURES, managed: 'app' }));
await sleep(300);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// ---- Chrome ----
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map((x) => x.value ?? x.description).join(' ')); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
let W = 390;
const shot = async (name, full = true) => {
  const p = { format: 'png' };
  const H0 = W > 900 ? 800 : 844;
  // 设置页在 #settings-page 里自己滚：整页截图时先把视口拉到内容那么高，截完再还原
  const h = full ? await ev('(() => { const p = document.querySelector("#settings-page"); return p ? p.scrollHeight + (innerHeight - p.clientHeight) : innerHeight; })()') : H0;
  if (h > H0) { await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: h, deviceScaleFactor: W > 900 ? 1 : 2, mobile: W <= 900 }); await sleep(300); }
  const r = await cmd('Page.captureScreenshot', p);
  if (h > H0) await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H0, deviceScaleFactor: W > 900 ? 1 : 2, mobile: W <= 900 }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Runtime.enable');
async function size(w, h, mobile) { W = w; await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile }); }
async function open(hash) {
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2200);
}
/** 按选择器（或含文字）找元素，滚到可见，真点（鼠标） */
async function click(sel, text) {
  const r = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'}))[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('CLICK MISS', sel, text ?? ''); return null; }
  await sleep(120);
  for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await sleep(500);
  return r;
}
const text = () => ev(`document.querySelector('#view').innerText`);
const waitText = async (s, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(100); } return false; };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const reset = () => Object.assign(ST, { dataDir: 'C:\\Users\\me\\.errand', worktreeDir: 'C:\\Users\\me\\.errand\\wt', runningWorkers: 2 }, { volumes: ST.volumes.map((v, i) => ({ ...v, freeBytes: [6.3, 812, 41][i] * GB })) });

const setTarget = async (v) => { await ev(`(() => { const i = document.getElementById('dd-target'); i.focus(); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(250); };
const logLines = () => { try { return fs.readFileSync(path.join(data, 'datadir-log.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

try {
  for (const [tag, w, h, mobile] of [['m', 390, 844, true], ['d', 1280, 800, false]]) {
    console.log(`\n== ${tag === 'm' ? '手机 390' : '电脑 1280'} ==`);
    Object.assign(ST, { dataDir: HOME, worktreeDir: HOME + '\\wt' });
    await size(w, h, mobile);
    await open('#/settings/m/laptop');
    await click('a.sg-row', '硬盘和文件位置');
    check(await waitText('文件放在哪个盘'), `${tag} 进数据目录页`);
    let t = await text();
    check(t.includes('现在的位置路径太长') && t.includes('约 262 个字符') && t.includes('MyGame'), `${tag} 现在的位置超 260：提示路径太长、约 262 个字符`, t.slice(0, 400));
    check(t.includes('E:\\Awen'), `${tag} 推荐剩余最多的盘上的短路径 E:\\Awen`);
    // 默认目标 E:\AwenData：224 个字符，不提示
    check(await ev(`document.getElementById('dd-target').value`) === 'E:\\AwenData', `${tag} 默认目标 E:\\AwenData`);
    check(!(await ev(`!!document.querySelector('.dd-long')`)), `${tag} E:\\AwenData 不超 260，预检里没有路径长度提示`);
    await shot(`datadir-long-${tag}-1-now`);
    // 手填一个很深的目标：预检里提示路径长度，但不拦（按钮还能点）
    await setTarget('D:\\Users\\lenovo\\Documents\\Awen Data Folder For Workers\\data');
    t = await text();
    check(await ev(`!!document.querySelector('.dd-long')`) && /路径长度[\s\S]*约 \d+ 个字符/.test(t) && t.includes('D:\\Awen'), `${tag} 深目标：提示路径长度超 260，推荐 D:\\Awen`, t.slice(-500));
    check(!(await ev(`document.querySelector('.dd-go').disabled`)), `${tag} 只提示不拦：迁移按钮还能点`);
    check(await ev(`document.activeElement?.id`) === 'dd-target', `${tag} 输入时焦点不丢`);
    await shot(`datadir-long-${tag}-2-deep-target`);
    await setTarget('E:\\Awen');
    check(!(await ev(`!!document.querySelector('.dd-long')`)), `${tag} 换成 E:\\Awen：提示消失`);
    // 迁移：服务器记下 request / start / done
    const n0 = logLines().length;
    await click('.dd-go'); await click('dialog[open] button', '开始迁移');
    check(await waitText('迁移完成'), `${tag} 迁移完成`);
    await sleep(500);
    const lines = logLines().slice(n0);
    check(lines.map((x) => x.event).join(',') === 'request,start,done' && lines[0].target === 'E:\\Awen' && lines[2].dataDir === 'E:\\Awen' && lines[2].from === HOME, `${tag} 服务器 datadir-log.jsonl 记下网页发起、开始、成功（含原位置和新位置）`, JSON.stringify(lines));
    check(/\[datadir\].*迁移成功/.test(relayLog), `${tag} relay 日志里有迁移结果`);
    t = await text();
    check(!t.includes('现在的位置路径太长'), `${tag} 迁到短路径后不再提示路径太长`);
    await shot(`datadir-long-${tag}-3-done`);
    await size(tag === 'm' ? 360 : 1100, 760, mobile); await sleep(300);
    check(await ev(`!!document.getElementById('dd-root')`), `${tag} 改窗口大小后页面还在`);
  }
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log(relayLog.slice(-2000));
  chrome.kill(); relay.kill(); process.exit(bad ? 1 : 0);
}
