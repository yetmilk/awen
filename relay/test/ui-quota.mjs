// 额度圆环 + 额度浮层（relay/public/quota.js）：Awen 聊天框里有圆环（跟着 Awen 的型号那家），点开三家页签（Claude / OpenAI / Gemini）、
// Claude 两个账号能单选切换（发 select_claude_account）；用完时输入框上方一条提示带“换账号 / 换模型”；电脑上是圆环上方的浮层；
// relay 把 providers 里的 OpenAI（Codex 窗口）和 Gemini 额度汇进 MachineInfo.quotas。截图写到 out/ui-quota-*.png
// 用法（在仓库根目录）：node relay/test/ui-quota.mjs relay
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

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'mem', 'providers', 'claude_accounts', 'manage_claude_accounts'];
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'errand', name: 'errand', path: '/tmp/errand', isGit: true }], running: [], features: FEATURES }));
const H = 3600e3;
const usage = (five) => ({ t: 'usage', usage: { at: Date.now(), plan: 'max', windows: [
  { key: 'five_hour', label: '5 小时额度', percent: five, resetsAt: Date.now() + 2 * H },
  { key: 'seven_day', label: '本周额度', percent: 12, resetsAt: Date.now() + 80 * H },
  { key: 'seven_day_opus', label: '本周 Opus 额度', percent: 41, resetsAt: Date.now() + 80 * H },
] }, claudeAccounts: { active: 'work', profiles: [{ id: 'work', label: '工作号', auth: 'signed_in' }, { id: 'me', label: '个人号', auth: 'signed_in' }] } });
a.send(JSON.stringify(usage(34)));
a.send(JSON.stringify({ t: 'providers', providers: [
  { id: 'claude', label: 'Claude', ready: true, models: [{ provider: 'claude', source: 'anthropic_oauth', at: 1, models: [{ id: 'claude-opus-5-5', kind: 'text' }] }] },
  { id: 'openai', label: 'OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: 1, models: [{ id: 'gpt-6.2', kind: 'text' }] }],
    usage: { at: Date.now(), plan: 'plus', windows: [{ key: 'five_hour', label: '5 小时额度', percent: 8, resetsAt: Date.now() + 4 * H }, { key: 'seven_day', label: '本周额度', percent: 22, resetsAt: Date.now() + 100 * H }] } },
  { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: 1, models: [{ id: 'gemini-4-neon-high', kind: 'text' }] }],
    quota: { at: Date.now(), tier: 'AI Pro', buckets: [{ model: 'gemini-4-neon-high', remaining: 0.7, resetsAt: Date.now() + 3 * H }, { model: 'gemini-3.5-flash', remaining: 0.94 }] } },
] }));
await sleep(300);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
// relay：OpenAI / Gemini 额度汇进电脑信息
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(400);
const mi = [...cmsgs].reverse().map((m) => m.machines?.find?.((x) => x.id === 'mac') ?? (m.machine?.id === 'mac' ? m.machine : null)).find(Boolean);
check(mi?.quotas?.openai?.windows?.[0]?.percent === 8 && mi?.quotas?.google?.buckets?.length === 2, 'relay 把 OpenAI 窗口和 Gemini 额度放进电脑信息（quotas）', JSON.stringify(mi?.quotas));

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
const shot = async (label) => { fs.mkdirSync('out', { recursive: true }); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`out/ui-quota-${label}.png`, Buffer.from(r.result.data, 'base64')); };
const page = (expr) => js(`(() => { const d = document; const q = (s) => d.querySelector(s); const qa = (s) => [...d.querySelectorAll(s)]; return ${expr} })()`);
const expect = async (expr, desc) => {
  for (let i = 0; i < 60; i++) { if (await page(expr)) return check(true, desc); await sleep(100); }
  check(false, desc, JSON.stringify(await page("[location.hash, (q('.aq-pop,.aq-sheet') || q('#sup-chat') || d.body).innerText.slice(0, 600)]")));
};

try {
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 820, false]]) {
    a.send(JSON.stringify(usage(34)));
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(1800);
    await js(`document.querySelector('#ob-go')?.click(); 1`);
    await expect("q('#sup-chat [data-aq-sup] .aq-chip')?.innerText.trim() === '41%'", name + '：Awen 聊天框里有额度圆环，平时只写数字（Claude 最紧的窗口 41%）');
    await expect("!q('#sup-chat .aq-chip').className.match(/aq-(mid|hi|out)/)", name + '：平时是灰的');
    await shot(`${name}-平时`);
    await page("(q('#sup-chat [data-aq-sup] .aq-chip').click(), true)");
    const P = mobile ? 'dialog.aq-sheet[open]' : '.aq-pop';
    await expect(`q('${P}') && qa('${P} [data-aq-tab]').map((b) => b.dataset.aqTab).join() === 'claude,openai,google'`, name + `：点开是${mobile ? '底部弹层' : '浮层'}，三家页签 Claude / OpenAI / Gemini`);
    await expect(`q('${P} [data-aq-tab=claude]').classList.contains('on') && q('${P}').innerText.includes('5 小时') && q('${P}').innerText.includes('本周 Opus') && q('${P}').innerText.includes('Awen 用') && !/\\d+ 分钟后重置/.test('') && q('${P}').innerText.includes('1 小时 59 分钟后重置')`, name + '：默认停在 Awen 在用的 Claude，列出各窗口');
    await expect(`qa('${P} .aq-acct').length === 2 && q('${P} .aq-acct.on').innerText.includes('工作号')`, name + '：两个 Claude 账号单选，工作号在用');
    check(!/工人|派活/.test(await page(`q('${P}').innerText`)), name + '：浮层里没有“工人”“派活”');
    await sleep(300); await shot(`${name}-点开`);
    await page(`(q('${P} [data-aq-tab=openai]').click(), true)`);
    await expect(`q('${P} [data-aq-tab=openai]').classList.contains('on') && q('${P}').innerText.includes('plus') && q('${P}').innerText.includes('已用 22%')`, name + '：OpenAI 页签显示 Codex 的 5 小时 / 本周窗口');
    await page(`(q('${P} [data-aq-tab=google]').click(), true)`);
    await expect(`q('${P} .aq-rows code')?.innerText === 'gemini-4-neon-high' && q('${P}').innerText.includes('已用 30%')`, name + '：Gemini 页签按原始型号列，剩余换算成已用');
    await sleep(200); await shot(`${name}-Gemini`);
    await page(`(q('${P} [data-aq-tab=claude]').click(), true)`);
    await page(`(qa('${P} .aq-acct')[1].click(), true)`);
    const sel = await waitFor((m) => m.t === 'select_claude_account', '切账号');
    check(sel.accountId === 'me', name + '：点个人号发 select_claude_account', JSON.stringify(sel));
    if (mobile) await page("(q('dialog.aq-sheet')?.close(), true)");
    else await page("(d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true)");
    await sleep(300);
    check(!(await page("!!q('.aq-pop') || !!q('dialog.aq-sheet[open]')")), name + '：关掉了');
    // 快用完 / 用完
    a.send(JSON.stringify(usage(92)));
    await expect("q('#sup-chat .aq-chip.aq-hi')?.innerText.trim() === '5h 92%'", name + '：90% 以上变红并写明窗口（5h 92%）');
    await shot(`${name}-快用完`);
    a.send(JSON.stringify(usage(100)));
    await expect("q('#sup-chat .aq-chip.aq-out')?.innerText.startsWith('用完')", name + '：用完时圆环写“用完 · 几点”');
    await expect("q('[data-aq-banner]:not([hidden]) .aq-banner')?.innerText.includes('工作号 5 小时额度用完') && q('[data-aq-acct=me]') && q('[data-aq-model]')", name + '：输入框上方一条提示，带“换 个人号”“换模型”');
    await shot(`${name}-用完`);
    await page("(q('[data-aq-banner] [data-aq-acct=me]').click(), true)");
    check((await waitFor((m) => m.t === 'select_claude_account', '提示里换账号')).accountId === 'me', name + '：提示里点“换 个人号”就切账号');
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill(); a.close(); client.close();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
