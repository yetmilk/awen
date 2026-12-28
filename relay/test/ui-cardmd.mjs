// node relay/test/ui-cardmd.mjs relay — 要你处理的卡片说明排版（cardmd.js）：手机 390 + 电脑 1280 真浏览器
// 待你处理页（决策卡、登记卡）、事项页底部操作卡、Awen 聊天来源卡：Markdown 排好、长路径 / 表格 / 代码不撑破、
// 恶意内容不执行、按钮发回原选项、和正文去重照旧。数据全是示例；截图 out/cardmd-*.png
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cardmd-'));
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
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-cm-'));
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
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
fs.mkdirSync('out', { recursive: true });
const shot = async (f) => fs.writeFileSync(`out/cardmd-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

try {
  await cmd('Runtime.enable');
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


  const LONG = `#1299 已上线并结单（1299/req/1）：MR !419 合入 main（1790c7c467e3，worktree 77c36f60e2c34ac0-order_system_hub / feat/1299-repo-branch-check），已通过发版上线（回滚目标 0c8178a313df）。单测 4 项全过，AC-1～5 已勾选。

**下一张是 #1622（文档小单）**：
之前已经定过规矩（裁决 #555）：候选报告里要补「影响面」一节（改了哪些共享代码/公共方法、外部调用点数、敏感模块）；如果命中高风险（缓存/网络/鉴权/支付，或外部调用点 > 50），负责人不能自己批。
已核实 \`sdk/docs/domains/app.md\`（共 32 行），确实还没把这条写进去。

**我的改法**：把这条影响面规则补进 \`sdk/docs/domains/app.md\`（注明自动化在 #1621），跑文档检查与升版，合入 main 并上线。按这个开做 #1622 吗？`;
  const LONG2 = `做好了，等你验收：请看下面的说明，没问题点“验收通过”我再收尾；要改直接说

做了什么：已修完手感、弹反朝向、交互图标与仓库关闭（c851a6f06），13:00 发草稿线上核对 200
验收方式：改了画面的事项要录验收视频给我确认

## 这一版改了什么
1. **手感与弹反**：松开摇杆现在下一帧即停（实测滑行 0.10～0.24 米）；单机和当房主时按键当帧生效
2. **切图**：过门黑屏从 2.1 秒降到 0.6 秒
   - 预加载相邻两张图
   - 失败会自动重试一次
3. **界面关闭**：仓库、背包点空白处都能关

> 还没验证：低端安卓机上的帧率

| 场景 | 改前 | 改后 | 说明 |
|---|---:|---:|---|
| 主城进副本 | 2.1 秒 | 0.6 秒 | 预加载相邻两张图 |
| 弹反成功率 | 4/16 | 12/16 | 加了自动朝向 |

\`\`\`bash
node tools/verify/run-acceptance.mjs --scene main_city --device emulator-5554 --record out/acceptance/r38-touch-feel.mp4
\`\`\`

完整路径：\`/Users/demo/projects/order-system/packages/client/src/features/warehouse/components/very/long/path/WarehousePanel.tsx:128\`，说明见 [验收文档](https://example.com/docs/acceptance)。

<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> [危险](javascript:window.__xss=3)

两种收尾办法：
- **A 直接合入**：今天就能用，低端机问题后面再看
- **B 先补低端机验证**：多花半天，更稳

选哪个？`;
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'report', status: 'done', text: '示例：先做完一步' });
  ev(W, { kind: 'result', ok: true, durationMs: 1000, turns: 1, summary: '' });
  ev(W, { kind: 'status', state: 'idle' });
  ev(W, { kind: 'notice', text: 'Awen 放进了“待你处理”：**验收** `r38` 草稿' });
  ev(W, { kind: 'user_ask', id: 'ua-md', ask: 'accept', title: '**验收** `r38` 草稿', text: LONG2, options: ['**验收通过**', '先补低端机'], recommend: '**验收通过**' });
  await expect("!!window.S?.uasks?.length || typeof S !== 'undefined' && S.uasks?.length > 0", '服务器收下了登记的事');

  // 会话自己的“需要你决定”：服务器会先交给 Awen 处理，这里直接放进页面状态
  const setPending = () => js(`(() => { const s = S.sessions.get('${W}'); s.pending = { kind: 'decision', since: Date.now() - 6e4, text: ${JSON.stringify(LONG)}, options: ['按这个开做 #1622', '\`demo\` 技能也补上', '今天先到这里'], brief: { context: '背景：**规矩已定**，只差写进 \`app.md\`。\\n\\n- 风险低', tradeoffs: ['**最快**', '多半小时', '不动'], recommend: '按这个开做 #1622', why: '规矩**已经定过**，照 \`app.md\` 补上就行' } }; S.briefOpen.add('${W}'); return true; })()`);
  const metrics = (sel) => js(`(() => { const c = document.querySelector('${sel}'); if (!c) return null; const r = c.getBoundingClientRect(); const over = [...c.querySelectorAll('*')].filter(x => !x.closest('.table-wrap table, pre') && x.getClientRects().length && x.getBoundingClientRect().right > r.right + 1).map(x => x.tagName + '.' + x.className); return { h: Math.round(r.height), over, pageOver: document.documentElement.scrollWidth - innerWidth, t: c.innerText, raw: /\\*\\*|\`/.test(c.innerText) }; })()`);
  // 整张卡截图：把视口临时拉高
  const full = async (name, w, mobile, sel) => {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: 2600, deviceScaleFactor: 2, mobile });
    await sleep(500);
    const b = await js(`(() => { document.querySelector('${sel}')?.scrollIntoView(); const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.y - 40), h: r.height + 60, x0: Math.max(0, r.x - 12), w: r.width + 24 }; })()`);
    const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x: b.x0, y: b.y, width: Math.min(b.w, w), height: Math.min(b.h, 2600), scale: 1 } });
    fs.writeFileSync(`out/cardmd-${name}.png`, Buffer.from(r.result.data, 'base64'));
  };

  for (const [label, w, h, mobile, file] of [['手机', 390, 844, true, 'phone'], ['电脑', 1280, 800, false, 'desk']]) {
    const size = () => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await size();
    await js(`location.hash = '#/needs'; 1`);
    await sleep(700);
    await setPending();
    await js(`(() => { const f = AwenNeedsFilter.hidden; AwenNeedsFilter.hidden = () => false; window.view && 0; render(); return 1; })()`);
    await sleep(400);
    const all = await js(`document.querySelectorAll('.needs-page .pcard').length`);
    check(all >= 1, `${label}·待你处理页有卡片`, all);
    for (const [what, sel] of [['决策卡', '.needs-page [data-dcard]'], ['验收卡', '.needs-page .ua-item']]) {
      const m = await metrics(sel);
      if (!m) { check(false, `${label}·${what}在页面上`); continue; }
      check(!m.raw, `${label}·${what}：不露星号和反引号`, m.t.match(/.{0,20}(\*\*|`).{0,20}/)?.[0]);
      check(!m.over.length && m.pageOver <= 0, `${label}·${what}：没有撑破卡片`, JSON.stringify([m.over, m.pageOver]));
      console.log('  高度', m.h);
    }
    check(await js(`(() => { const c = document.querySelector('.needs-page [data-dcard]'); return !!c && [...c.querySelectorAll('strong')].some(x => x.textContent.startsWith('下一张是')) && !!c.querySelector('code.path-link') && c.innerText.includes('按这个开做 #1622 吗？') && c.querySelectorAll('.brief-body strong').length >= 2; })()`), `${label}·决策卡：加粗、行内代码、结尾的问题、展开的背景都在`);
    check(await js(`(() => { const c = document.querySelector('.needs-page .ua-item'); return !!c && !!c.querySelector('table') && !!c.querySelector('pre') && !!c.querySelector('blockquote') && !!c.querySelector('h4') && c.querySelectorAll('ol li').length === 3 && c.innerText.includes('选哪个？') && !!c.querySelector('a[href="https://example.com/docs/acceptance"]'); })()`), `${label}·验收卡：表格、代码块、引用、小标题、编号、链接、结尾的问题都在`);
    check(await js(`(() => { const b = document.querySelector('.needs-page .ua-item [data-act=choice]'); return b?.textContent === '验收通过' && b.dataset.choice === '**验收通过**'; })()`), `${label}·按钮文字干净，点了发回去的还是原选项`);
    await shot(`needs-${file}`);
    await full(`decision-${file}`, w, mobile, '.needs-page [data-dcard]');
    await full(`accept-${file}`, w, mobile, '.needs-page .ua-item');
    await size();

    // 事项 / 会话页底部操作卡
    await js(`location.hash = '#/s/${W}'; 1`);
    await sleep(900);
    const p = await metrics('#pending-box .ua-item');
    check(p && !p.raw && !p.over.length, `${label}·事项页操作卡：排版一致、不撑破`, JSON.stringify(p));
    check(await js(`!!document.querySelector('#pending-box .ua-item .card-md table')`), `${label}·事项页操作卡：用的是同一套排版`);
    check(await js(`![...document.querySelectorAll('#timeline .note')].some(x => /\\*\\*|\`/.test(x.textContent))`), `${label}·流转提示不露符号`);
    await full(`task-${file}`, w, mobile, '#pending-box');
    await size();

    // 没有登记卡时：会话自己的操作卡；正文已经完整说过的不重复贴
    const dup = await js(`(() => { const keep = S.uasks; S.uasks = []; const s = S.sessions.get('${W}'); s.pending ??= {}; const mk = () => { const d = document.createElement('div'); d.innerHTML = pendingCard(s, true); return !!d.querySelector('.card-md'); };
      const last = [...document.querySelectorAll('#timeline .msg.assistant.r-done')].pop(); const old = last.__ev; const shown = mk(); last.__ev = { ...old, text: '前言\\n\\n' + s.pending.text }; const hidden = !mk(); last.__ev = old; S.uasks = keep; return { shown, hidden }; })()`);
    check(dup?.shown && dup?.hidden, `${label}·和正文去重照旧`, JSON.stringify(dup));
  }
  // Awen 聊天里的来源卡片
  await js(`(() => { const d = document.createElement('div'); d.id = 'src-t'; const l = [{ ts: 1, seq: 1 }]; l.loaded = true; const keep = S.uasks; S.uasks = [{ id: 'x', pushKey: 'k1', kind: 'decision', title: '**选**一个', text: '看 [文档](https://example.com/a)\\n\\n**A** 或 \`B\`', since: Date.now(), state: 'open' }]; document.body.append(d); AwenAskTab.showSource(d, l, 'k1'); S.uasks = keep; return 1; })()`);
  check(await js(`(() => { const d = document.querySelector('#src-t'); const r = !!d.querySelector('.ua-source strong') && !d.innerText.includes('**') && !d.innerText.includes('\`') && !d.querySelector('a a') && d.querySelector('a[href="#/needs/k1"]')?.textContent === '去处理'; d.remove(); return r; })()`), 'Awen 聊天里的来源卡片：同样排版，点“去处理”到原卡');
  check((await js('window.__xss')) === undefined, '说明里带的脚本、事件、危险链接都没执行');
  check(!errs.length, '页面没有报错', errs.join('\n'));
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
