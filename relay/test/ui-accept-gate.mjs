// node relay/test/ui-accept-gate.mjs relay — 等你验收只在“待你处理”里（12-19：聊天只留对话和最终交差，不再双发）：
// 手机 390 / 电脑 1280，待你处理的卡片上视频能直接点开播放、有【验收通过】，点了事项关闭；Awen 聊天里没有这条提醒。
// 临时数据和独立浏览器配置，模拟电脑，不连接模型；截图存到 out/accept-gate-*.png。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑：Awen 的判断一律“不动”（没人接手），git 都是干净的
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager', 'ruledoc', 'manager_claim', 'claim'];
const runs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run') return a.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify({ action: 'none', reason: '测试' }) }));
  if (m.t === 'run') runs.push(m);
  if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { dirty: 0, ahead: 0 } : {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'game', name: 'MyGame', path: '/tmp/game', isGit: true }], running: [], features: FEATURES }));
await sleep(200);
const ev = (sid, event) => a.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const request = async (msg) => {
  const reqId = 'q' + ++rq;
  web.send(JSON.stringify({ ...msg, reqId }));
  for (let i = 0; i < 200; i++) { const r = wmsgs.find((m) => m.t === 'reply' && m.reqId === reqId); if (r) return r.data; await sleep(25); }
  throw Error('没回复 ' + msg.t);
};
await request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：MyGame\n- 这个项目以后所有修复和功能的验收，都要录实机视频给用户看效果（12-17）\n' });

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const expect = async (expr, desc) => {
  for (let i = 0; i < 80; i++) { if (await js(expr)) return check(true, desc); await sleep(100); }
  check(false, desc, await js('document.body.innerText.slice(-600)'));
};
await cmd('Runtime.enable');
fs.mkdirSync('../out', { recursive: true });
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    const { task } = await request({ t: 'task_create', title: name + '修剑技杀死敌人后还继续释放', text: '修一下剑技杀死敌人后还继续释放', projectId: 'mac/game', machineId: 'mac' });
    const sid = task.sessionIds[0];
    for (let i = 0; i < 100 && !runs.some((m) => m.sessionId === sid); i++) await sleep(30);
    ev(sid, { kind: 'status', state: 'running' });
    ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '修好了，前后对比视频：`.uloop/outputs/Videos/剑技尸体修复_前后对比.mp4`' });
    ev(sid, { kind: 'status', state: 'idle' });
    for (let i = 0; i < 200 && !wmsgs.some((m) => m.t === 'session' && m.session.id === sid && m.session.pending?.options?.includes('验收通过')); i++) await sleep(30);

    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/sup'; location.reload(); 1`);
    await expect(`!!document.querySelector('#sup-chat, .sup-page, .sup-msg, .composer')`, name + '：Awen 聊天打开了');
    await sleep(800);
    check(!(await js(`[...document.querySelectorAll('.sup-msg')].some(x => x.textContent.includes('${name}修剑技') && x.textContent.includes('验收'))`)), name + '：Awen 聊天里不再同步发验收提醒');
    check(!wmsgs.some((m) => m.t === 'events' && m.events.some((e) => e.kind === 'sup_msg' && e.options?.some((o) => o.accept) && e.taskCards?.includes(task.id))), name + '：服务端也没往聊天里发');
    await js(`location.hash = '#/needs'; 1`);
    const card = `document.querySelector('[data-dcard="${sid}"]')`;
    await expect(`!!${card}?.querySelector('.accept-media .media-play')`, name + '：待你处理的验收卡片带视频播放按钮');
    check(await js(`${card}.querySelector('.media-play').dataset.src.includes('session=${sid}') && ${card}.querySelector('.media-play').dataset.src.includes('v=preview')`), name + '：视频按执行会话的工作目录找、默认压缩版');
    check(await js(`${card}.textContent.includes('等你验收') && [...${card}.querySelectorAll('.pcard-actions button')].some(b => b.textContent.includes('验收通过'))`), name + '：写明等你验收、有【验收通过】');
    await js(`${card}.scrollIntoView({block:'center'}); 1`);
    await sleep(300);
    const shot = await cmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`../out/accept-gate-${mobile ? 'phone' : 'desktop'}.png`, Buffer.from(shot.result.data, 'base64'));
    await js(`[...${card}.querySelectorAll('.pcard-actions button')].find(b => b.textContent.includes('验收通过')).click(); 1`);
    for (let i = 0; i < 100; i++) { const t = wmsgs.filter((m) => m.t === 'tasks').at(-1)?.tasks.find((x) => x.id === task.id); if (t?.status === 'closed') break; await sleep(50); }
    check(wmsgs.filter((m) => m.t === 'tasks').at(-1)?.tasks.find((x) => x.id === task.id)?.status === 'closed', name + '：点“验收通过”后事项关闭');
  }
  check(!errors.length, '页面没有报错', errors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
} finally {
  chrome.kill();
  relay.kill();
  await sleep(200);
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(prof, { recursive: true, force: true });
}
console.log(`${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
