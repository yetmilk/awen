// node relay/test/ui-prevtitles.mjs relay — 事项页标题栏下的目标 / 终点 / 原名（tasktitles.js）：手机 390 宽、电脑 1280 宽真浏览器里
// 目标、终点一行显示（长目标截断、点开看全文），AI 按你的话改了目标 / 终点实时跟着变；改过名的再轻标“原名：…”（不溢出），
// ⌘K 搜旧名找得到并标出“原名：…”，没改过名的不显示原名。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-prevtitles-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const runs = [];
agent.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'run') runs.push(m); if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager', 'ruledoc'] }));
await sleep(200);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

// 一个网页客户端：开事项、改名
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const replies = new Map();
web.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'reply') replies.set(m.reqId, m); };
await new Promise((r) => (web.onopen = r));
let n = 0;
const req = async (msg) => { const reqId = 'q' + ++n; web.send(JSON.stringify({ ...msg, reqId })); for (let i = 0; i < 200; i++) { const r = replies.get(reqId); if (r) { if (!r.ok) throw Error(JSON.stringify(r)); return r.data; } await sleep(25); } throw Error('没回 ' + msg.t + log.slice(-1500)); };
const OLD = '查一下 Awen 手机端事项列表在弱网下偶尔显示空白、要下拉刷新才出来的问题，顺便看看缓存';
const { task } = await req({ t: 'task_create', title: OLD, text: '只读查一下', projectId: 'mac/game', machineId: 'mac' });
await req({ t: 'task_update', taskId: task.id, title: '修好弱网下事项列表空白' });
await req({ t: 'task_update', taskId: task.id, title: '事项列表弱网空白修复' });
const GOAL = '弱网（2G / 高丢包）下打开事项列表不再空白：首屏先出缓存，网络回来自动刷新，不用手动下拉；手机和电脑都要验证，并补上弱网的端到端测试';
await req({ t: 'task_update', taskId: task.id, goal: GOAL });
const sid = task.sessionIds[0];
const agentEv = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
// 第一轮（开事项时发的）跑完：之后你说的话直接发给执行 AI，不排队
agentEv({ kind: 'status', state: 'running' }); agentEv({ kind: 'status', state: 'idle' });
await sleep(200);
const { task: plain } = await req({ t: 'task_create', title: '没改过名的事项', text: '随便', projectId: 'mac/game', machineId: 'mac' });

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
await cmd('Runtime.enable');
const shot = async (name) => fs.writeFileSync(path.resolve(RELAY, '../out/' + name + '.png'), Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
fs.mkdirSync(path.resolve(RELAY, '../out'), { recursive: true });
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    const tag = mobile ? 'phone' : 'desktop';
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${task.id}'; location.reload(); 1`);
    // 电脑版会话页可能在 iframe 里：在有 #s-title 的那个文档里找
    const page = (expr) => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>{try{return f.contentDocument}catch{}}).find(d=>d?.querySelector('#s-title')) || document;
      const q = sel => d.querySelector(sel); return ${expr} })()`);
    const until = async (expr, desc) => { for (let i = 0; i < 80; i++) { if (await page(expr)) return true; await sleep(100); } check(false, name + desc, JSON.stringify(await page('[location.hash, d.body.innerText.slice(0,400)]'))); return false; };
    // 目标 + 终点
    if (await until("q('#s-prev .tt-meta')", '：事项页出现目标 / 终点')) {
      const m = await page(`(() => { const el = q('#s-prev .tt-meta'); const g = el.querySelector('.tt-goal'); const r = el.getBoundingClientRect();
        return { text: el.innerText, h: r.height, right: r.right, vw: d.documentElement.clientWidth, cut: g.scrollWidth > g.clientWidth, ep: el.querySelector('.tt-ep').innerText, docOver: d.documentElement.scrollWidth > d.documentElement.clientWidth }; })()`);
      check(/目标/.test(m.text) && m.text.includes('弱网（2G'), name + '：显示目标', m.text);
      check(m.h <= 24 && m.cut, name + '：长目标一行截断', JSON.stringify(m));
      check(!m.docOver && m.right <= m.vw + 0.5, name + '：目标那一行不溢出', JSON.stringify(m));
      check(/终点/.test(m.ep), name + '：显示终点', m.ep);
      await page(`(q('#s-prev .tt-meta').click(), 1)`);
      await sleep(150);
      const open = await page(`(() => { const el = q('#s-prev .tt-meta'); return { open: el.classList.contains('open'), h: el.getBoundingClientRect().height, all: el.innerText.includes('补上弱网的端到端测试') }; })()`);
      check(open.open && open.h > 30 && open.all, name + '：点开看完整目标', JSON.stringify(open));
      await shot('taskmeta-open-' + tag);
      await page(`(q('#s-prev .tt-meta').click(), 1)`);
    }
    if (await until("q('#s-prev')?.innerText.includes('原名')", '：事项页出现原名')) {
      const info = await page(`(() => { const el = q('#s-prev .tt-prev'); const sp = el.querySelector('span'); const r = el.getBoundingClientRect(); const bar = q('.session > header.bar').getBoundingClientRect(); 
        return { text: el.innerText, h: r.height, right: r.right, vw: d.documentElement.clientWidth, belowBar: r.top >= bar.bottom - 1, spanOver: sp.scrollWidth > sp.clientWidth, docOver: d.documentElement.scrollWidth > d.documentElement.clientWidth,
          title: q('#s-title .session-name')?.innerText, font: getComputedStyle(sp).fontSize }; })()`);
      check(info.text.startsWith('原名：修好弱网下事项列表空白') && /等 2 个/.test(info.text), name + '：显示最近的旧名和个数', info.text);
      check(info.title?.includes('事项列表弱网空白修复'), name + '：标题栏是新标题', info.title);
      check(info.belowBar, name + '：在标题栏下面', JSON.stringify(info));
      check(await page("q('#s-prev .tt-prev').getBoundingClientRect().height <= 20"), name + '：原名只占一行');
      check(!info.docOver && info.right <= info.vw + 0.5, name + '：不横向溢出', JSON.stringify(info));
      check(parseFloat(info.font) <= 12.5, name + '：字号小、不喧宾夺主', info.font);
      check(!/工人/.test(info.text), name + '：文案没有旧词');
      await shot('prevtitles-page-' + tag);
    }
    // 实时：你在事项里说了话 → 执行 AI 报新目标、拍板开做、终点（只在手机那一遍做一次；电脑那遍看到的就是改后的）
    if (mobile) {
      web.send(JSON.stringify({ t: 'send', sessionId: sid, text: '顺便把下拉刷新的提示也改一下，做完合进主分支' }));
      for (let i = 0; i < 100 && !runs.some((r) => r.sessionId === sid && /下拉刷新/.test(r.text)); i++) await sleep(50);
      check(runs.some((r) => r.sessionId === sid && /下拉刷新/.test(r.text)), name + '：你的话发到了执行 AI');
      agentEv({ kind: 'status', state: 'running' });
      agentEv({ kind: 'report', status: 'waiting', waitingFor: '等构建', handoff: true, endpoint: 'main', goal: '弱网下事项列表不空白，下拉刷新提示也改好', text: '好' });
      agentEv({ kind: 'status', state: 'idle' });
    }
    if (mobile && await until("q('#s-prev .tt-goal')?.innerText === '弱网下事项列表不空白，下拉刷新提示也改好' && /合进主分支/.test(q('#s-prev .tt-ep')?.innerText)", '：目标和终点实时跟着变')) {
      check(true, name + '：目标和终点实时跟着变');
      check(await page("q('#s-title .session-name')?.textContent.includes('事项列表弱网空白修复')"), name + '：标题没被执行 AI 改');
      await shot('taskmeta-' + tag);
      // 网页上手改目标：也实时跟着变（电脑那一遍接着看长目标）
      await req({ t: 'task_update', taskId: task.id, goal: GOAL });
      await until(`q('#s-prev .tt-goal')?.innerText.startsWith('弱网（2G')`, '：手改目标实时跟着变');
    }
    if (!mobile) check(await page("/合进主分支/.test(q('#s-prev .tt-ep')?.innerText)"), name + '：显示拍板后的终点');
    // 没改过名的事项：不显示
    await page(`(location.hash = '#/t/${plain.id}', 1)`);
    await until(`(q('#s-title')?.textContent + window.top.document.body.innerText).includes('没改过名的事项') && location.hash.includes('${plain.id}')`, '：打开没改过名的事项');
    await sleep(300);
    check(!(await page("!!q('#s-prev .tt-prev')")) && (await page("!!q('#s-prev .tt-meta')")), name + '：没改过名的不显示原名（目标 / 终点照常显示）');
    // ⌘K 搜旧名
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })); 1`);
    await sleep(200);
    const opened = await js(`!!document.querySelector('dialog.palette[open]')`);
    check(opened, name + '：⌘K 打开搜索');
    await js(`(() => { const i = document.querySelector('#pal-q'); i.value = '弱网下偶尔'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await sleep(300);
    const res = await js(`(() => { const it = [...document.querySelectorAll('.pal-item')].find(x => x.innerText.includes('事项列表弱网空白修复')); if (!it) return null;
      const hit = it.querySelector('.tt-hit'); const r = it.getBoundingClientRect(); const dlg = document.querySelector('dialog.palette .pal-in').getBoundingClientRect();
      return { text: it.innerText, hit: hit?.innerText, bold: hit?.querySelector('b')?.innerText, inside: r.right <= dlg.right + 0.5, hitOver: hit ? hit.scrollWidth > hit.clientWidth : null }; })()`);
    check(res && res.hit?.startsWith('原名：查一下 Awen'), name + '：搜旧名找到现在的事项，标出原名', JSON.stringify(res));
    check(res?.bold === '弱网下偶尔', name + '：原名里命中的词加粗', JSON.stringify(res));
    check(res?.inside, name + '：搜索结果不溢出', JSON.stringify(res));
    await shot('prevtitles-search-' + tag);
    // 搜现在的标题：不额外标原名
    await js(`(() => { const i = document.querySelector('#pal-q'); i.value = '弱网空白修复'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await sleep(200);
    const res2 = await js(`(() => { const it = [...document.querySelectorAll('.pal-item')].find(x => x.innerText.includes('事项列表弱网空白修复')); return it ? !!it.querySelector('.tt-hit') : 'none'; })()`);
    check(res2 === false, name + '：按现名搜到的不标原名', String(res2));
    await js(`document.querySelector('dialog.palette')?.close(); 1`);
  }
  check(!errors.length, '页面没有报错', errors.join('\n'));
} catch (e) {
  bad++;
  console.log('✘', e.message, log.slice(-1500));
} finally {
  chrome.kill(); relay.kill(); agent.close(); web.close(); cdp.close();
  fs.rmSync(data, { recursive: true, force: true });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
