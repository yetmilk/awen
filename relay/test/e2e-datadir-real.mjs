// 真跑一遍（不用桩）：本机起隔离的 relay + 真电脑端（agent/src/index.ts，临时 HOME、临时 git 仓库、临时数据目录），
// 在网页（无头 Chrome，390 宽）的“设置 → 电脑 → 选择电脑 → 硬盘和文件位置”里：看状态 → 迁移到另一个临时文件夹 → 新开工人的 worktree 建在新位置 →
// 造一个半成品 worktree，点“清理”能清掉。claude 用一个马上退出的假程序（不花额度，只看工作目录建在哪）。
// 用法（仓库根目录）：node relay/test/e2e-datadir-real.mjs（需要 relay、agent 装好依赖；CHROME=Chrome 路径）
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-real-')));
const home = path.join(tmp, 'home'); const proj = path.join(tmp, 'proj'); const data1 = path.join(tmp, 'data1'); const data2 = path.join(tmp, 'data2');
for (const d of [home, proj, data1]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: proj, stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(proj, 'a.txt'), 'hi\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
const fakeClaude = path.join(tmp, 'claude'); fs.writeFileSync(fakeClaude, '#!/bin/sh\nexit 1\n'); fs.chmodSync(fakeClaude, 0o755);
const procs = [];
const port = await freePort();
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
procs.push(relay); let rlog = ''; relay.stdout.on('data', (d) => (rlog += d)); relay.stderr.on('data', (d) => (rlog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const cfgFile = path.join(tmp, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'm1', machineName: '测试电脑', claudePath: fakeClaude, claudeAccounts: [], dataDir: data1, projects: [{ id: 'proj', name: 'Proj', path: proj }] }, null, 2));
const agent = spawn(path.join(ROOT, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfgFile], { cwd: path.join(ROOT, 'agent'), env: { ...process.env, HOME: home, USERPROFILE: home, ERRAND_HOME: '', ERRAND_PACKAGED: '', ERRAND_DATA_DIR: '' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
procs.push(agent); let alog = ''; agent.stdout.on('data', (d) => (alog += d)); agent.stderr.on('data', (d) => (alog += d));
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
// 一个 WebSocket 客户端：等电脑在线、开工人
const cmsgs = []; const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data)); await new Promise((r) => (client.onopen = r));
let rq = 0; const creq = async (m, ms = 20000) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); const t0 = Date.now(); while (Date.now() - t0 < ms) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(50); } throw new Error('无回复 ' + m.t); };
const waitFor = async (fn, what, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(200); } throw new Error('等不到 ' + what); };
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };

// Chrome
const dport = await freePort(); const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
procs.push(chrome);
let wsUrl; for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const W = 390, H = 844;
const shot = async (name) => { const h = await ev('(() => { const p = document.querySelector("#settings-page"); return p ? p.scrollHeight + (innerHeight - p.clientHeight) : innerHeight; })()'); if (h > H) { await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: h, deviceScaleFactor: 2, mobile: true }); await sleep(300); } const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'out', name), Buffer.from(r.result.data, 'base64')); if (h > H) await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true }); console.log('shot', name); };
const click = async (sel, text) => { const r = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'}))[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`); if (!r) { console.log('CLICK MISS', sel, text ?? ''); return null; } await sleep(120); for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 }); await sleep(500); return r; };
const text = () => ev(`document.querySelector('#view').innerText`);
const waitText = async (s, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await text()).includes(s)) return true; await sleep(150); } return false; };

try {
  const m = await waitFor(() => cmsgs.filter((x) => x.t === 'state' || x.t === 'machine').map((x) => x.machine ?? x.machines?.find((y) => y.id === 'm1')).filter(Boolean).reverse().find((y) => y.id === 'm1' && y.online && y.datadir), '电脑在线且支持 datadir');
  check(!!m, '真电脑端连上，features 带 datadir（MachineInfo.datadir）');
  await cmd('Page.enable'); await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/#/settings/m/m1` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true }); await sleep(2500);
  await click('a.sg-row', '硬盘和文件位置');
  check(await waitText('文件放在哪个盘'), '网页：进数据目录页，读到真实状态');
  let t = await text();
  check(t.includes(data1) && t.includes(path.join(data1, 'wt')), '显示当前数据目录 / 工作目录（data1）', t.slice(0, 400));
  check(/占用 /.test(t) && /剩 /.test(t), '显示占用和盘的剩余空间');
  await shot('datadir-real-1-status.png');
  // 填目标文件夹 data2，迁移
  await ev(`(() => { const i = document.getElementById('dd-target'); i.value = ${JSON.stringify(data2)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(200);
  check(!(await ev(`document.querySelector('.dd-go').disabled`)), '填 data2：预检通过，可以迁移', await ev(`document.getElementById('dd-check').innerText`));
  await click('.dd-go'); await click('dialog[open] button', '开始迁移');
  check(await waitText('迁移完成', 120000), '真迁移完成', (await text()).slice(0, 600));
  await sleep(1500);
  t = await text();
  check(t.includes(data2), '重新读：数据目录换成 data2', t.slice(0, 400));
  check(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).dataDir === data2, 'config.json 的 dataDir 写成 data2');
  check(cmsgs.some((x) => x.t === 'datadir_progress' && x.machineId === 'm1'), '网页收到 datadir_progress 进度');
  await shot('datadir-real-2-migrated.png');
  // 新工人：worktree 建在 data2
  const r = await creq({ t: 'create_session', projectId: 'm1/proj', text: '随便说一句' });
  check(r.ok, '开一个新工人', r.error);
  const wtDir = path.join(data2, 'wt', 'proj');
  const made = await waitFor(() => { try { return fs.readdirSync(wtDir).find((n) => !n.startsWith('.') && fs.existsSync(path.join(wtDir, n, '.git'))); } catch { return null; } }, 'data2 里的新 worktree', 60000).catch(() => null);
  check(!!made, `新工人的 worktree 建在新位置（${wtDir}）`, alog.slice(-1500));
  check(!fs.existsSync(path.join(data1, 'wt', 'proj')) || !fs.readdirSync(path.join(data1, 'wt', 'proj')).some((n) => !n.startsWith('.')), '旧位置 data1 没有新建 worktree');
  // 半成品：建一个没有 .git 的目录，点清理
  const half = path.join(wtDir, 'halfdone01');
  fs.mkdirSync(path.join(half, 'Assets'), { recursive: true }); fs.writeFileSync(path.join(half, 'Assets', 'big.bin'), Buffer.alloc(3 * 1024 * 1024));
  await click('[data-dd="clean"]');
  check(await waitText('清掉 1 个', 60000), '点“清理”：清掉 1 个半成品', (await text()).slice(-400));
  check(!fs.existsSync(half), '半成品目录真的删了');
  check(!!made && fs.existsSync(path.join(wtDir, made)), '在用的 worktree 没被清掉');
  await click('.dd-paths summary');
  await shot('datadir-real-3-cleaned.png');
  check(!errs.length, '页面没有报错', errs.join('\n'));
} catch (err) {
  bad++; console.log('✘ 异常', err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败${fails.length ? '：' + fails.join('；') : ''}`);
  if (bad) console.log('--- agent log ---\n' + alog.slice(-3000) + '\n--- relay log ---\n' + rlog.slice(-1500));
  for (const p of procs) { try { process.kill(-p.pid); } catch { try { p.kill(); } catch {} } }
  process.exit(bad ? 1 : 0);
}
