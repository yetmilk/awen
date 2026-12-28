// 真浏览器检查（本机 Chrome，无头，390 宽 + 1280 宽）：按额度自动换模型在设置里的标记（public/quotaswitch.js）和聊天里的知会。电脑端是假的，数据是示例。
// 用法（在 relay 目录）：node test/ui-quotaswitch.mjs .；截图在 ../out/quotaswitch-*.png
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-awenmodels-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', QUOTA_SWITCH_SETTLE_MS: '500', QUOTA_SWITCH_TICK_MS: '1000' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();


const H = 3600_000;
fs.writeFileSync(path.join(data, 'release-notes.json'), JSON.stringify({ seen: {}, off: {}, releases: [] }));
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
await new Promise((r) => (a.onopen = r));
const list = (provider, source, ids) => ({ provider, source, at: Date.now(), models: ids.map((id) => ({ id, kind: 'text' })) });
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'shop', name: '订单系统', path: '/x/shop', isGit: true }], running: [],
  features: ['lead', 'secretary', 'supervisor', 'providers', 'secretary_codex', 'secretary_gemini', 'codex_worker', 'gemini_worker', 'manager', 'readonly_query', 'readonly_codex'] }));
a.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [list('claude', 'anthropic_oauth', ['claude-opus-5-6', 'claude-haiku-5-5'])] },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [list('google', 'gemini_cli', ['gemini-4-neon-high', 'gemini-4-carbon-low'])], quota: { at: Date.now(), buckets: [{ model: 'Gemini 4 Neon / Carbon · Five Hour Limit', remaining: 0.8, resetsAt: Date.now() + 3 * H }] } },
] }));
const usage = (percent) => a.send(JSON.stringify({ t: 'usage', usage: { at: Date.now(), plan: 'max', windows: [{ key: 'five_hour', label: '5 小时额度', percent, resetsAt: Date.now() + 2 * H }] } }));
usage(30);
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = []; const errors = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) { events.push(m); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name);
};
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' });
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const go = async (hash) => { await cmd('Page.navigate', { url: `${base}/${hash}` }); await sleep(300); await cmd('Page.reload', { ignoreCache: true }); await sleep(2500); };
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els.at(-1); if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  await tapXY(r.x, r.y);
  return r;
}
let ok = 0, bad = 0;
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; console.log('✘', n, x ?? ''); } };
const until = async (expr, ms = 8000) => { for (let t = 0; t < ms; t += 200) { if (await ev(expr)) return true; await sleep(200); } return false; };
const text = () => ev(`document.querySelector('.awm-call')?.closest('section,main,body')?.innerText ?? ''`);
try {
  await go('#/settings/model');
  await ev(`request({ t: 'set_supervisor', model: 'claude-opus-5-6', leadModel: 'claude-opus-5-6' })`); await sleep(1500);
  usage(93);
  check(await until(`document.querySelectorAll('.qs-tag').length === 2`), '语音通话、事项默认两行标出暂用的型号', await text());
  check(/6 类额度不足，暂时换了模型/.test(await text()), '收起时一行写了几类换了', await text());
  check((await ev(`qsTaskModel() + '|' + lmDefault()`)) === 'gemini-4-neon-high|claude-opus-5-6', '新事项用临时型号，首选没变');
  check(await ev(`document.documentElement.scrollWidth <= innerWidth`), '390 宽没有横向溢出');
  await tap('[data-action=awen-jobs-toggle]'); await shot('quotaswitch-mobile');
  await tap('.qs-btn[data-job=task]', '固定不换');
  check(await until(`/已固定/.test(document.querySelector('.qs-btn[data-job=task]')?.parentElement.innerText ?? '')`), '点“固定不换”：换成已固定');
  await tap('.qs-btn[data-job=task]', '取消固定');
  check(await until(`qsTemp('task')`), '取消固定：额度还不足，又换过去');
  await tap('.qs-btn[data-job=call]', '现在换回');
  check(await until(`!qsTemp('call')`), '点“现在换回”：用回首选'); await sleep(2500);
  check(await ev(`!qsTemp('call')`), '不会又被换走');
  await go('#/t/new'); check(await until(`/gemini-4-neon-high|neon/i.test(document.querySelector('#nt-chips')?.innerText ?? '')`), '新建事项页显示实际会用的型号', await ev(`document.querySelector('#nt-chips')?.innerText`));
  await go('#/sup'); check(await until(`/额度快用完/.test(document.querySelector('#timeline')?.innerText ?? '')`), '聊天里知会一条'); await shot('quotaswitch-chat');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await go('#/settings/model'); await shot('quotaswitch-desk');
  check(!errors.length, '页面没有报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘ 异常', err); }
finally { chrome.kill(); relay.kill(); a.close(); console.log(`通过 ${ok}，失败 ${bad}`); process.exit(bad ? 1 : 0); }
