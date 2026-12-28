// 真浏览器检查（本机 Chrome，无头）：秘书聊天、事项列表顶部的“当前电脑：xxx”，点了弹出电脑列表（带内存）切换；事项列表每个事项标出所在电脑。
// 手机和电脑两种宽度，截图写到 out/curmachine-*.png
// 用法（在仓库根目录）：node relay/test/ui-curmachine.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'mem'];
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
const pc = await mkAgent('pc', '公司台式机', 'game');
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
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

const GB = 1024 ** 3;
try {
  mac.send(JSON.stringify({ t: 'mem', mem: { total: 16 * GB, avail: 6.4 * GB, at: Date.now() } }));
  pc.send(JSON.stringify({ t: 'mem', mem: { total: 64 * GB, avail: 41 * GB, at: Date.now() } }));
  csend({ t: 'set_current_machine', machineId: 'mac' });
  await sleep(200);
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title });
    const id = c.data.task.id;
    const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, title + ' 第一轮');
    mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
    return id;
  };
  await mkTask('修登录页');
  csend({ t: 'set_current_machine', machineId: 'pc' });
  await sleep(200);
  await mkTask('Unity 打包安卓');
  csend({ t: 'set_current_machine', machineId: 'mac' });
  await sleep(300);

  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(1800);
    const chip = () => js(`document.querySelector('#sup-chat .cur-mchip')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
    check(/(当前电脑：)?\s*家里Mac/.test(await chip()), `${name}：Awen 聊天顶部有“当前电脑：家里Mac”`, await chip());
    await shot(`out/curmachine-sup-${name}.png`);
    await js(`document.querySelector('#sup-chat .cur-mchip').click(); 1`);
    await sleep(600);
    const items = await js(`JSON.stringify([...document.querySelectorAll('dialog.sheet .sheet-item:not(.cancel)')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()))`).then(JSON.parse);
    check(items.length === 2 && /✓ 家里Mac/.test(items[0]) && /可用内存 6\.4GB/.test(items[0]) && /公司台式机/.test(items[1]), `${name}：点了弹出电脑列表（带内存）`, JSON.stringify(items));
    await shot(`out/curmachine-sheet-${name}.png`);
    await js(`[...document.querySelectorAll('dialog.sheet .sheet-item')].find((b) => b.innerText.includes('公司台式机')).click(); 1`);
    await sleep(700);
    check(/公司台式机/.test(await chip()), `${name}：切换后顶部变成公司台式机`, await chip());
    const last = [...cmsgs].reverse().find((m) => m.t === 'supervisor')?.supervisor;
    check(last?.currentMachineId === 'pc', `${name}：relay 记下了（别的设备也看到）`, JSON.stringify(last));
    csend({ t: 'set_current_machine', machineId: 'mac' });
    await sleep(300);
    await js(`location.hash = '#/tasks'; 1`);
    await sleep(800);
    const rows = await js(`JSON.stringify([...document.querySelectorAll('.task-home .tline')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()))`).then(JSON.parse);
    check(rows.some((r) => /修登录页/.test(r) && /家里Mac/.test(r)) && rows.some((r) => /Unity 打包安卓/.test(r) && /公司台式机/.test(r)), `${name}：事项列表每个事项标出所在电脑`, JSON.stringify(rows));
    const tchip = await js(`document.querySelector('#view .cur-mchip')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
    check(/(当前电脑：)?\s*家里Mac/.test(tchip), `${name}：事项列表顶部也有当前电脑`, tchip);
    await shot(`out/curmachine-tasks-${name}.png`);
  }
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  chrome.kill();
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
