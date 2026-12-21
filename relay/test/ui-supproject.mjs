// 真浏览器检查（本机 Chrome，无头）：秘书输入框上方的“项目”“模型”胶囊。默认“不选项目”；点开只列当前电脑上的项目；
// 选了之后发消息，秘书的输入里有“当前项目情境”、别的项目的事项只列一行；刷新后还是选着；
// 换电脑：新电脑上有同名项目就继续选着，没有就回到“不选项目”并提示；模型胶囊点开选项卡能换模型；切回“不选”后输入里没有项目情境。
// 截图写到 out/supproject-*.png
// 用法（在仓库根目录）：node relay/test/ui-supproject.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: proj.map((p) => ({ id: p, name: p, path: `/tmp/${p}`, isGit: true })), running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', ['MyGame', 'errand']);
const pc = await mkAgent('pc', '公司台式机', ['MyGame', 'OnlyPC']);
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


try {
  csend({ t: 'set_current_machine', machineId: 'mac' });
  await sleep(200);
  // 两个事项：秘书开的，一个在 MyGame、一个在 errand（开事项时记下项目名）
  const mkTask = async (title, project) => {
    csend({ t: 'sup_send', text: `开事项：${title}` });
    const r = await waitFor((m) => m.t === 'sup_run' && m.role !== 'lead' && m.trigger === 'user', 'Awen 轮');
    const res = await new Promise((resolve) => {
      replies.set('c-' + title, resolve);
      mac.send(JSON.stringify({ t: 'sup_call', roundId: r.roundId, reqId: 'c-' + title, tool: 'create_task', args: { title, text: `${title}的说明`, project } }));
    });
    mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
    await sleep(200);
    return res;
  };
  await mkTask('新敌人特效', 'MyGame');
  await mkTask('登录页改版', 'errand');
  await sleep(300);
  // 负责 AI 的第一轮都答掉
  for (const m of agentMsgs.filter((x) => x.t === 'sup_run' && x.role === 'lead')) mac.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  await sleep(300);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('rc_sup_project'); location.hash = '#/'; location.reload(); 1`);
  await sleep(1800);
  const chip = () => js(`document.querySelector('#sup-chat .sup-proj')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  const sheetItems = async () => JSON.parse(await js(`JSON.stringify([...document.querySelectorAll('dialog.sheet .opt-item')].map((b) => (b.classList.contains('on') ? '✓ ' : '') + b.innerText.replace(/\\s+/g, ' ').trim()))`));
  const pickItem = async (re) => { await js(`[...document.querySelectorAll('dialog.sheet .opt-item')].find((b) => ${re}.test(b.innerText)).click(); 1`); await sleep(600); };
  const openProj = async () => { await js(`document.querySelector('#sup-chat .sup-proj').click(); 1`); await sleep(600); };
  const lastToast = () => js(`[...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' | ')`);
  check(/Awen 判断/.test(await chip()), '默认是“项目：Awen 判断”', await chip());
  check(/Opus/.test(await js(`document.querySelector('#sup-chat .sup-model')?.innerText ?? ''`)), '模型胶囊显示 Opus');
  await shot('out/supproject-auto.png');
  await openProj();
  let items = await sheetItems();
  check(items.length === 3 && /✓ 不选项目/.test(items[0]) && items.some((x) => x === 'MyGame') && items.some((x) => x === 'errand') && !items.some((x) => /OnlyPC/.test(x)), '只列当前电脑（家里Mac）上的项目，不带电脑名', JSON.stringify(items));
  await shot('out/supproject-sheet.png');
  await pickItem('/MyGame/');
  check(/MyGame/.test(await chip()) && await js(`document.querySelector('#sup-chat .sup-proj').classList.contains('on')`), '选了之后胶囊显示项目名并高亮', await chip());

  const sendText = async (text) => {
    await js(`(() => { const ta = document.querySelector('#msg'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input')); document.querySelector('#send-btn').click(); return 1; })()`);
    const r = await waitFor((m) => m.t === 'sup_run' && m.role !== 'lead' && m.trigger === 'user', 'Awen 轮 ' + text);
    mac.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
    await sleep(300);
    return r.prompt.replace(/<\/?untrusted-[0-9a-f]+>/g, '');
  };
  let p = await sendText('新敌人进展怎么样');
  check(p.includes('## 当前项目情境') && p.includes('MyGame'), '发消息后 Awen 输入里有当前项目情境', p.slice(0, 400));
  check(/### 这个项目没关闭的事项（1 个）\n- \[task:[^\]]+\] 新敌人特效/.test(p), '项目情境里有这个项目的事项', p.slice(p.indexOf('## 当前项目情境'), p.indexOf('## 当前项目情境') + 1200));
  check(/\[task:[^\]]+\] 登录页改版 · [^\n]*\n(?!  目标|  现状)/.test(p), '别的项目的事项只列一行');
  check(p.includes('家里Mac（当前电脑）'), '标出当前电脑上有这个项目');
  await shot('out/supproject-picked.png');

  // 刷新后还选着
  await js(`location.reload(); 1`);
  await sleep(1800);
  check(/MyGame/.test(await chip()), '刷新后还是选着 MyGame', await chip());

  // 换电脑：公司台式机上也有 MyGame → 继续选着；列表变成公司台式机的项目
  csend({ t: 'set_current_machine', machineId: 'pc' });
  await sleep(600);
  check(/MyGame/.test(await chip()), '换到有同名项目的电脑：继续选着 MyGame', await chip());
  await openProj();
  items = await sheetItems();
  check(items.length === 3 && items.includes('✓ MyGame') && items.includes('OnlyPC') && !items.includes('errand'), '换电脑后列表跟着变', JSON.stringify(items));
  await pickItem('/OnlyPC/');
  // 换回家里Mac：没有 OnlyPC → 回到不选并提示
  csend({ t: 'set_current_machine', machineId: 'mac' });
  await sleep(600);
  check(/Awen 判断/.test(await chip()), '换到没有这个项目的电脑：回到“不选项目”', await chip());
  check(/没有项目「OnlyPC」/.test(await lastToast()), '并且有轻提示', await lastToast());
  await sleep(3200);

  // 模型选项卡
  await js(`document.querySelector('#sup-chat .sup-model').click(); 1`);
  await sleep(600);
  items = await sheetItems();
  check(items.length === 3 && /^✓ Opus/.test(items[0]), '模型选项卡列出三个模型，当前的打勾', JSON.stringify(items));
  await shot('out/supproject-model-sheet.png');
  await pickItem('/Sonnet/');
  await sleep(400);
  check(/Sonnet/.test(await js(`document.querySelector('#sup-chat .sup-model').innerText`)), '选 Sonnet 后胶囊变成 Sonnet');

  await openProj();
  await pickItem('/errand/');
  await sleep(2600);
  await shot('out/supproject-picked2.png');
  // 暗色
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(300);
  await shot('out/supproject-dark.png');
  await openProj();
  await shot('out/supproject-sheet-dark.png');
  await pickItem('/不选项目/');
  check(/Awen 判断/.test(await chip()), '点“不选项目”切回“项目：Awen 判断”', await chip());
  await cmd('Emulation.setEmulatedMedia', { features: [] });
  p = await sendText('都怎么样了');
  check(!p.includes('当前项目情境') && /登录页改版[^\n]*\n  目标|登录页改版[^\n]*\n  现状/.test(p), '不选时输入和以前一样（没有项目情境，事项完整列出）', p.slice(0, 600));
} catch (err) {
  bad++;
  console.log('✘', err.message);
} finally {
  chrome.kill();
  relay.kill();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
