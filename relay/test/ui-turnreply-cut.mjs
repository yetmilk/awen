// node relay/test/ui-turnreply-cut.mjs relay — 借用授权型号的一轮：声明只是正文的开头时要显示全文（FB-1223-fb9c）。模拟电脑，不连接模型。
// 截图写到 out/turnreply-cut-*.png（SHOT=before 配旧版 relay 可看到改之前的样子）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 模拟电脑
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now'];
const agentMsgs = [];
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 0;
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const debugPort = parseInt(fs.readFileSync(path.join(prof, "DevToolsActivePort"), "utf8"), 10); const l = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

const FULL = '先说结论，下面是整理好的规则。\n\n## 共通规则\n\n' + Array.from({ length: 24 }, (_, i) => `- **第 ${i + 1} 条**：选配方，放材料，看品质和属性，最后出成品。`).join('\n') + '\n\n全文到此结束。';
fs.mkdirSync('out', { recursive: true });
const shot = async (f) => fs.writeFileSync(`out/turnreply-cut-${process.env.SHOT ? process.env.SHOT + '-' : ''}${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(700);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);
    const page = (expr) => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title')) || document;
      const q = sel => d.querySelector(sel); const vis = sel => [...d.querySelectorAll(sel)].filter(e => e.getClientRects().length); return ${expr} })()`);
    const expect = async (expr, desc) => {
      for (let i = 0; i < 50; i++) { if (await page(expr)) return check(true, name + ' ' + desc); await sleep(100); }
      check(false, name + ' ' + desc, await page("q('#timeline')?.innerText.slice(-200)"));
    };
    await expect("!!q('#nt-project')?.value", '已选项目');
    await page("(() => { const el = q('#nt-text'); el.value = '整理一下规则'; el.dispatchEvent(new Event('input', { bubbles: true })); q('#nt-send').click(); return true; })()");
    const W = (await waitFor((x) => x.t === 'run', 'run')).sessionId;
    ev(mac, W, { kind: 'status', state: 'running' });
    ev(mac, W, { kind: 'init', claudeSessionId: W, model: 'claude-sonnet-4-6' });
    ev(mac, W, { kind: 'tool', id: 'a', name: 'read_file', input: { path: 'a.md' } });
    ev(mac, W, { kind: 'tool_result', id: 'a', ok: true, output: '内容' });
    ev(mac, W, { kind: 'text', text: FULL });
    ev(mac, W, { kind: 'report', status: 'done', text: FULL.slice(0, 300) }); // 旧版电脑端发来的样子
    const one = "(r => r.length === 1 && r[0].innerText.includes('第 24 条') && r[0].innerText.includes('全文到此结束'))(vis('#timeline > .msg:not(.user)'))";
    await expect(one, '还没封口时就显示全文，只有一段');
    ev(mac, W, { kind: 'result', ok: true, durationMs: 8000, turns: 1, summary: '' });
    ev(mac, W, { kind: 'status', state: 'idle' });
    await sleep(500);
    await expect(one, '结束后显示全文，只有一段');
    await shot(mobile ? 'phone' : 'desktop');
    await cmd('Page.reload');
    await sleep(900);
    await expect(one, '刷新（历史消息）后仍是全文');
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); mac.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
