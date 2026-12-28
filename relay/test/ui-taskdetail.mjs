// node relay/test/ui-taskdetail.mjs relay — 事项详情页优化双端回归验收（手机 390×844 + 电脑 1280×800）
// 模拟 #402 完整场景：非 git 快照跳过、~/.errand/subwt 长路径步骤、report(blocked) 带裸域名与选项、
// result(ok:true)、Awen 来处理 notice、Awen 放进「待你处理」uask 卡片，验证 4 处优化并截图到 out/。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-taskdetail-'));
const env = {
  ...process.env,
  AWEN_DIRECT_TASKS: 'on',
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50',
  LEAD_BATCH_MS: '50',
  LEAD_BATCH_MAX_MS: '100',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) { ok++; console.log('✔', name); }
  else { bad++; console.log('✘', name, extra ?? ''); }
};

for (let i = 0; i < 100; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject_now'];
const agentMsgs = [];
const mac = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
mac.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') mac.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (mac.onopen = r));
mac.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: 'MacBook Pro' },
  projects: [{ id: 'feishu-sync', name: 'feishu-sync', path: '/tmp/feishu-sync', isGit: false }],
  running: [],
  features: FEATURES,
}));
await sleep(200);

const waitFor = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const m = agentMsgs.find(pred);
    if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; }
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
};
const ev = (sessionId, event) => mac.send(JSON.stringify({ t: 'event', sessionId, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-td-'));
const chrome = spawn(C, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try {
    const debugPort = parseInt(fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8'), 10);
    const l = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl;
  } catch {}
  await sleep(200);
}
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
fs.mkdirSync('out', { recursive: true });
const shot = async (f) => fs.writeFileSync(`out/taskdetail-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

try {
  // 创建直连事项并模拟完整一轮事件流
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/new'; location.reload(); 1`);

  const page = (expr) => js(`(() => { const d = [...document.querySelectorAll('iframe')].map(f=>f.contentDocument).find(d=>d?.querySelector('#nt-text,#s-title')) || document;
    const q = sel => d.querySelector(sel); const vis = sel => [...d.querySelectorAll(sel)].filter(e => e.getClientRects().length); return ${expr} })()`);
  const expect = async (expr, desc) => {
    for (let i = 0; i < 60; i++) { if (await page(expr)) return check(true, desc); await sleep(100); }
    check(false, desc, await page("q('#timeline')?.innerText.slice(-800)"));
  };

  await expect("!!q('#nt-project')?.value", '初始化：新建事项页已就绪');
  await page(`(() => { const el = q('#nt-text'); el.value = '帮我把飞书邮箱收发同步接通，看看还缺什么配置'; el.dispatchEvent(new Event('input', { bubbles: true })); q('#nt-send').click(); return true; })()`);
  const W = (await waitFor((x) => x.t === 'run', 'run')).sessionId;

  // 推送完整真实事件流
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'init', claudeSessionId: W, model: 'claude-sonnet-4-6' });
  ev(W, { kind: 'snapshot_skipped', reason: '项目不是 git 仓库，没有快照，无法回滚' });
  ev(W, { kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/Users/alice/.errand/subwt/a8f31c09/src/feishu/mail.ts' } });
  ev(W, { kind: 'tool_result', id: 't1', ok: true, output: 'ok' });
  ev(W, { kind: 'tool', id: 't2', name: 'Read', input: { file_path: '~/.errand/subwt/a8f31c09/config/feishu.json' } });
  ev(W, { kind: 'tool_result', id: 't2', ok: true, output: 'ok' });
  ev(W, {
    kind: 'report',
    status: 'blocked',
    text: '已查完飞书应用配置，当前缺少邮箱读写权限，请按以下步骤开通：\n\n1. 打开 open.feishu.cn/app，进入「Awen 邮箱同步」应用\n2. 在权限管理勾选 `mail:user_mailbox.message:readonly` 并发布版本\n\n开完后点下方按钮，我会立刻接着跑通收发验证。',
    options: ['我已开通邮箱权限'],
  });
  ev(W, { kind: 'result', ok: true, durationMs: 65000, turns: 1, summary: '' });
  ev(W, { kind: 'status', state: 'idle' });
  ev(W, { kind: 'notice', text: 'Awen 来处理，先不用你管：需要开通飞书邮箱权限' });
  ev(W, { kind: 'notice', text: 'Awen 放进了“待你处理”：开通飞书应用邮箱权限' });

  ev(W, {
    kind: 'user_ask',
    id: 'ua-402',
    ask: 'act',
    title: '开通飞书应用邮箱权限',
    url: 'https://open.feishu.cn/app',
    options: ['我已开通邮箱权限'],
    recommend: '我已开通邮箱权限',
  });

  // 等待事件流渲染完成
  await expect("vis('#timeline > .msg.assistant.r-done').length === 1", '初始化：事件流已渲染到事项页');

  // 双端验证（手机 390×844 + 电脑 1280×800）
  for (const [label, w, h, mobile, file] of [['手机端', 390, 844, true, 'phone'], ['电脑端', 1280, 800, false, 'desktop']]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await sleep(300);
    if (!mobile) {
      await js(`location.hash = '#/s/${W}'; 1`);
      await sleep(400);
    }

    // 1. 主角正文样式（不再是黄色/灰色 .note.report）
    await expect("vis('#timeline > .msg.assistant.r-done').length === 1 && vis('#timeline > .note.report').length === 0", `${label}：执行 AI 回复回归主角正文，无灰色 report 条`);
    // 2. 裸域名网址渲染成可点击 <a>，且无不可点灰字括号选项
    await expect("q('#timeline .msg.assistant a.md-url')?.getAttribute('href') === 'https://open.feishu.cn/app'", `${label}：正文裸域名 open.feishu.cn/app 自动渲染成可点击链接`);
    await expect("!q('#timeline')?.innerText.includes('（我已开通邮箱权限）')", `${label}：不再出现不可点的灰色括弧选项`);
    // 3. 底部可点操作卡 & 顶栏一致状态
    await expect("q('#pending-box .ua-item button[data-choice=\"我已开通邮箱权限\"]') != null", `${label}：底部渲染真正可点的「我已开通邮箱权限」操作卡`);
    await expect("q('#s-pill')?.textContent.trim() === '要你动手'", `${label}：顶栏胶囊为「要你动手」，不与底部操作卡打架`);
    // 4. 同轮无打架状态 & 底层噪音收起
    await expect("vis('#timeline > .result').length === 0", `${label}：不再额外冒出「✓ 完成 · 1分5秒」打架条`);
    await expect("!vis('#timeline > .note').some(el => el.innerText.includes('没有快照') || el.innerText.includes('先不用你管') || el.innerText.includes('放进了'))", `${label}：非 git 快照提示与冗余流转 notice 默认收起不干扰阅读`);
    // 展开查看过程后，确认内部长路径已被精简
    await expect("q('.steps .steps-text')?.textContent.includes('config/feishu.json') && !q('.steps .steps-text')?.textContent.includes('.errand/subwt')", `${label}：步骤条内部 ~/.errand/subwt 长路径已精简`);

    await shot(file);
  }
} finally {
  chrome.kill();
  mac.close();
  relay.kill();
  await sleep(200);
  try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
}

console.log(`\n总计：${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
