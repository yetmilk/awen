// 真浏览器验收：手机窄屏（360 / 390）下聊天输入框底栏的额度入口在英文长窗口名（如 Weekly Limit Remaining · weekly）
// 与中/高告警（72% / 92% / 100%）下，去掉英文长文案和多余胶囊底框，精简为「小圆环 + 百分比」，不挤压麦克风、+、项目/模型和发送按钮；
// 点击仍展开三家（Claude / OpenAI / Gemini）完整余量与重置时间；电脑端（1280）现有布局不受影响。
// 用法（在仓库根目录）：node relay/test/ui-mobile-quota-ring.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'mem', 'providers', 'claude_accounts'];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'errand', name: 'errand', path: '/tmp/errand', isGit: true }], running: [], features: FEATURES }));

const H = 3600e3;
a.send(JSON.stringify({ t: 'usage', usage: { at: Date.now(), plan: 'max', windows: [
  { key: 'five_hour', label: '5 小时额度', percent: 34, resetsAt: Date.now() + 2 * H },
  { key: 'seven_day', label: '本周额度', percent: 41, resetsAt: Date.now() + 80 * H },
] }, claudeAccounts: { active: 'work', profiles: [{ id: 'work', label: '工作号', auth: 'signed_in' }] } }));

// 复现真实场景：Gemini 窗口带长英文名 "Weekly Limit Remaining · weekly"，已用 72%（remaining: 0.28）
a.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-opus-5-5', kind: 'text' }] }] },
  { id: 'openai', label: 'OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-6.2', kind: 'text' }] }],
    usage: { at: Date.now(), plan: 'plus', windows: [{ key: 'five_hour', label: '5 小时额度', percent: 18, resetsAt: Date.now() + 3 * H }, { key: 'seven_day', label: '本周额度', percent: 55, resetsAt: Date.now() + 90 * H }] } },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-4-neon-medium', kind: 'text' }] }],
    quota: { at: Date.now(), tier: 'Google AI Pro', buckets: [
      { model: 'Weekly Limit Remaining · weekly', remaining: 0.28, resetsAt: Date.now() + 36 * H },
      { model: 'Five Hour Limit Remaining · five_hour', remaining: 0.62, resetsAt: Date.now() + 3 * H },
    ] } },
] }));
await sleep(300);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
client.send(JSON.stringify({ t: 'set_current_machine', machineId: 'mac' }));
await creply({ t: 'set_supervisor', model: 'gemini-4-neon-medium', effort: null });
await sleep(200);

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
fs.mkdirSync('out', { recursive: true });
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`out/ui-mobile-quota-ring-${name}.png`, Buffer.from(r.result.data, 'base64')); };

const MEASURE = `
window.__rowCheck = () => {
  const row = document.querySelector('#sup-chat .composer-row');
  const card = document.querySelector('#sup-chat .composer-card');
  const chip = document.querySelector('#sup-chat .composer-row .aq-chip');
  if (!row || !card || !chip) return { err: 'missing elements' };
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const items = [...row.querySelectorAll('button, .opt-pill')].filter(vis).filter((el, _, all) => !all.some((o) => o !== el && o.contains(el)));
  const rr = card.getBoundingClientRect();
  const W = document.documentElement.clientWidth;
  const rects = items.map((el) => [el, el.getBoundingClientRect()]);
  const overlaps = [], outside = [];
  const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.className).replace(/\\s+/g, ' ').trim().slice(0, 20);
  for (const [el, r] of rects) {
    if (r.left < Math.max(0, rr.left) - 0.5 || r.right > Math.min(W, rr.right) + 0.5) outside.push(label(el));
  }
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const [a, x] = rects[i], [b, y] = rects[j];
    const ix = Math.min(x.right, y.right) - Math.max(x.left, y.left), iy = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
    if (ix > 0.5 && iy > 0.5) overlaps.push(label(a) + ' × ' + label(b));
  }
  const cs = getComputedStyle(chip);
  const cr = chip.getBoundingClientRect();
  const ring = chip.querySelector('.aq-ring')?.getBoundingClientRect();
  return {
    text: chip.innerText.trim(),
    cls: chip.className,
    width: Math.round(cr.width),
    height: Math.round(cr.height),
    ringW: ring ? Math.round(ring.width) : 0,
    bg: cs.backgroundColor,
    border: cs.borderTopWidth,
    overlaps,
    outside,
    count: items.length,
  };
}; 1`;

try {
  // 1. 手机窄屏 360 / 390
  for (const [w, h] of [[360, 780], [390, 844]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(1800);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await js(MEASURE);
    const m = await js('JSON.stringify(__rowCheck())').then(JSON.parse);
    check(m.text === '72%' && /aq-mid/.test(m.cls), `${w}：中告警 72% 精简为纯百分比（实际 "${m.text}"）`, JSON.stringify(m));
    check(m.ringW >= 14 && m.width <= 68, `${w}：紧凑显示小圆环 + 百分比（宽 ${m.width}px，圆环 ${m.ringW}px）`, JSON.stringify(m));
    check(m.bg === 'rgba(0, 0, 0, 0)' && m.border === '0px', `${w}：去掉多余胶囊底色与外框（bg=${m.bg} border=${m.border}）`, JSON.stringify(m));
    check(!m.overlaps.length && !m.outside.length, `${w}：麦克风 / + / 项目 / 模型 / 额度 / 发送不重叠不溢出`, JSON.stringify(m));
    await shot(`mobile-${w}-72`);

    if (w === 390) {
      // 点击紧凑入口，展开三家完整余量
      await js(`document.querySelector('#sup-chat .composer-row .aq-chip').click(); 1`);
      await sleep(300);
      const sheet = await js(`(() => { const d = document.querySelector('dialog.aq-sheet[open]'); if (!d) return null; return JSON.stringify({ tabs: [...d.querySelectorAll('[data-aq-tab]')].map((b) => b.dataset.aqTab), text: d.innerText }); })()`).then((s) => s && JSON.parse(s));
      check(sheet?.tabs?.join(',') === 'claude,openai,google' && sheet.text.includes('Weekly Limit Remaining · weekly') && sheet.text.includes('已用 72%'), '390：点击紧凑入口正常展开三家完整余量与重置时间', JSON.stringify(sheet));
      await shot('mobile-390-expanded');
      await js(`document.querySelector('dialog.aq-sheet')?.close(); 1`);
      await sleep(200);
    }
  }

  // 2. 电脑端 1280：现有布局不受破坏，且英文长名也会收短为「周 72%」
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(1800);
  await js(MEASURE);
  const d = await js('JSON.stringify(__rowCheck())').then(JSON.parse);
  check(d.text === '周 72%' && /aq-mid/.test(d.cls), `电脑 1280：保留完整胶囊风格且英文长窗口名收短为「周 72%」（实际 "${d.text}"）`, JSON.stringify(d));
  check(d.bg !== 'rgba(0, 0, 0, 0)' && !d.overlaps.length && !d.outside.length, '电脑 1280：胶囊背景与工具行排版正常', JSON.stringify(d));
  await shot('desktop-1280-72');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}

console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); a.close(); client.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
