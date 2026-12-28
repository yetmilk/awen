// 真浏览器 + 端到端（#427）：全端 Markdown / 多媒体预览、全场景路径点击与行号跳转、Awen 聊天 @ 选文件目录。
// 假电脑端直接用 agent 的真实文件代码（agent/src/workspace.ts 的 fsList / fsRead / fsSearch）读一个临时项目目录，
// 图片 / PDF 走 relay 的 /api/file → read_file 真链路。
// 1. 执行会话页：聊天代码块有语法高亮和复制；点 `src/app.ts:42` → 文件面板打开并高亮第 42 行；
//    文件树点 README.md → 排版阅读（目录、表格、任务列表、代码高亮、相对图片），可切源码；点图片 / PDF 内联预览不报错；
//    文档里的相对链接 docs/guide.md#L3 → 打开并高亮第 3 行
// 2. Awen 聊天（选了项目）：消息里的路径点开是阅读弹层，#L10 高亮第 10 行；@ 补全项目里的文件和目录
// 3. 交付的 .md 成品卡片点开排版阅读；待你处理卡片里的路径能点
// 4. 手机宽度：Awen 聊天路径弹层、文件页 Markdown 预览
// 全程没有 JS 报错。截图写到 out/mdview-*.png
// 用法（在仓库根目录）：relay/node_modules/.bin/tsx relay/test/ui-mdview.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fsList, fsRead, fsSearch } from '../../agent/src/workspace.ts';

const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mdview-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// ---------- 临时项目（示例数据：订单系统） ----------
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'mdview-proj-'));
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
// 40x40 的橙色方块 PNG（现场生成）
const PNG = (() => {
  const chunk = (type, body) => { const len = Buffer.alloc(4); len.writeUInt32BE(body.length); const tb = Buffer.concat([Buffer.from(type), body]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(tb)); return Buffer.concat([len, tb, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(40, 0); ihdr.writeUInt32BE(40, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 40 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(120, 0)].map((b, k) => (k ? Buffer.from(Array.from({ length: 40 }, () => [230, 120, 40]).flat()) : b)))));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
})();
fs.writeFileSync(path.join(proj, 'docs/pic.png'), PNG);
const PDF = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
fs.writeFileSync(path.join(proj, 'docs/spec.pdf'), PDF);
fs.writeFileSync(path.join(proj, 'src/app.ts'), Array.from({ length: 80 }, (_, i) => (i === 41 ? 'export const orderTotal = (n: number) => n * 2; // 第 42 行' : `const line${i + 1} = ${i + 1}; // 订单系统`)).join('\n') + '\n');
fs.writeFileSync(path.join(proj, 'docs/guide.md'), '# 使用说明\n\n第二行\n第三行：下单流程\n第四行\n');
fs.writeFileSync(
  path.join(proj, 'README.md'),
  [
    '# 订单系统',
    '',
    '简介：看 [使用说明](docs/guide.md#L3)，入口在 `src/app.ts:42`。',
    '',
    '## 功能表',
    '',
    '| 功能 | 状态 | 负责人 |',
    '| :--- | :---: | ---: |',
    '| 下单 | 完成 | 小林 |',
    '| 退款 | 进行中 | 小王 |',
    '',
    '## 待办',
    '',
    '- [x] 接入支付',
    '- [ ] 对账报表',
    '',
    '## 代码',
    '',
    '```ts',
    'export function total(items: number[]): number {',
    '  return items.reduce((a, b) => a + b, 0); // 求和',
    '}',
    '```',
    '',
    '![示意图](docs/pic.png)',
    '',
  ].join('\n'),
);

// ---------- 假电脑端：真实文件代码 ----------
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const reply = (reqId, data) => agent.send(JSON.stringify({ t: 'reply', reqId, ok: true, data }));
const fail = (reqId, error) => agent.send(JSON.stringify({ t: 'reply', reqId, ok: false, error }));
agent.onmessage = async (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'fs') {
    try {
      const d = m.op === 'list' ? await fsList(proj, m.path) : m.op === 'read' ? await fsRead(proj, m.path) : await fsSearch(proj, m.query);
      return reply(m.reqId, d);
    } catch (err) {
      return fail(m.reqId, err.message);
    }
  }
  if (m.t === 'read_file') {
    const file = path.join(proj, m.path);
    const buf = fs.readFileSync(file);
    const part = buf.subarray(m.start, m.start + m.length);
    const mime = /\.png$/.test(m.path) ? 'image/png' : /\.pdf$/.test(m.path) ? 'application/pdf' : 'application/octet-stream';
    const head = Buffer.from(JSON.stringify({ reqId: m.reqId, size: buf.length, start: m.start, mime }));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(head.length);
    return agent.send(Buffer.concat([len, head, part]));
  }
  if (m.t === 'git' && m.op === 'info') return reply(m.reqId, { mode: 'worktree', dirty: 0, ahead: 0, gh: false });
  if (m.reqId && m.t !== 'sup_run') reply(m.reqId, {});
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例Mac' }, projects: [{ id: 'orders', name: '订单系统', path: proj, isGit: false }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(300);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, text = '') => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
wsend({ t: 'set_current_machine', machineId: 'mac' });
await sleep(200);

// ---------- 浏览器 ----------
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
const consoleErrs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon|status of 40[14]|WebSocket|data:audio\/wav/.test(m.params.entry.text)) consoleErrs.push(m.params.entry.text + ' ' + (m.params.entry.url ?? ''));
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('  shot', file); };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } return false; };
const click = (sel) => ev(`(() => { const el = ${sel}; if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
// 电脑上执行会话在右侧分栏（iframe）里打开
const D = `(document.querySelector('#tpanel iframe')?.contentDocument || document)`;
const lineVisible = (scope, n) => `(() => { const row = ${scope}?.querySelector('.fv-line.hl-target[data-line="${n}"]'); const sc = row?.closest('.fv-lines'); if (!row || !sc) return false; const a = row.getBoundingClientRect(), b = sc.getBoundingClientRect(); return a.top >= b.top - 2 && a.bottom <= b.bottom + 2; })()`;

try {
  await cmd('Runtime.enable');
  await cmd('Log.enable');
  // Awen 开事项 → 执行会话
  wsend({ t: 'sup_send', text: '把订单系统的下单页做了' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const ct = await call(sec.roundId, 'create_task', { title: '订单系统下单页', text: '把下单页做了', project: '订单系统' });
  done(sec.roundId);
  const T = ct.data.taskId;
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const SID = run.sessionId;
  const evt = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: SID, event }));
  evt({ kind: 'status', state: 'running' });
  evt({ kind: 'text', text: '改好了，入口在 `src/app.ts:42`，说明见 docs/guide.md#L3。\n\n```ts\nconst total = (a: number) => a * 2; // 合计\n```' });
  await sleep(300);
  for (const m of agentMsgs.filter((x) => x.t === 'sup_run' && x.role === 'lead')) done(m.roundId);

  // ===== 电脑 =====
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.setItem('rc_sup_project', '订单系统'); location.hash = '#/s/${SID}'; location.reload(); 1`);
  check(await until(`!!${D}.querySelector('#timeline .code-wrap')`, 8000), '电脑：执行会话页打开，消息里有代码块');
  check(await ev(`(() => { const w = ${D}.querySelector('#timeline .code-wrap'); return !!w.querySelector('.code.hl .hl-k') && !!w.querySelector('.hl-c') && !!w.querySelector('[data-action="copy-code"]'); })()`), '聊天代码块有语法高亮（关键字、注释），复制按钮还在');
  check(await ev(`!!${D}.querySelector('#timeline code.path-link[data-path="src/app.ts:42"]')`), '行内路径保留行号 :42', await ev(`${D}.querySelector('#timeline .path-link')?.outerHTML`));
  check(await ev(`!!${D}.querySelector('#timeline a.path-link[data-path="docs/guide.md#L3"]')`), '正文里的裸路径 docs/guide.md#L3 也能点', await ev(`${D}.querySelector('#timeline .md-body, #timeline .msg')?.innerHTML?.slice(0, 600)`));
  await click(`${D}.querySelector('#timeline code.path-link[data-path="src/app.ts:42"]')`);
  // 电脑上执行会话在右侧分栏里：点路径用主窗口的阅读弹层打开（不把分栏里的对话换掉）
  check(await until(`!!document.querySelector('.mdv-overlay .fv-line.hl-target[data-line="42"]')`), '点 src/app.ts:42 → 阅读弹层打开并高亮第 42 行', await ev(`document.querySelector('.mdv-overlay')?.innerText?.slice(0, 300)`));
  await sleep(700);
  check(await ev(lineVisible(`document.querySelector('.mdv-overlay')`, 42)), '第 42 行滚到了可视区');
  await shot('out/mdview-desk-line.png');
  await click(`document.querySelector('.mdv-overlay [data-mdv-m="close"]')`);
  check(await until(`!document.querySelector('.mdv-overlay')`), '关掉弹层');
  // 分栏里打开这个会话的文件页
  await ev(`document.querySelector('#tpanel iframe').contentWindow.go('#/s/${SID}/files'); 1`);
  await until(`!!${D}.querySelector('[data-files] [data-action="ft-file"][data-path="src"]') || !!${D}.querySelector('[data-files] .ft')`, 6000);
  await click(`${D}.querySelector('[data-files] [data-action="ft-dir"][data-path="src"], [data-files] [data-path="src"]')`);
  await until(`!!${D}.querySelector('[data-files] [data-action="ft-file"][data-path="src/app.ts"]')`);
  await click(`${D}.querySelector('[data-files] [data-action="ft-file"][data-path="src/app.ts"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .fv-lines .fv-line .hl-k')`), '文件页源码逐行带语法高亮', await ev(`${D}.querySelector('[data-files]')?.innerText?.slice(0, 300)`));

  // 文件树：README.md 排版阅读
  await click(`${D}.querySelector('[data-files] [data-action="ft-file"][data-path="README.md"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .md-doc table')`), '文件树点 README.md → 默认排版阅读（有表格）');
  const md = await ev(`(() => { const d = ${D}.querySelector('[data-files] .md-doc'); return { h2: d.querySelectorAll('h2').length, task: d.querySelectorAll('li.task').length, hl: !!d.querySelector('.code.hl .hl-k'), al: d.querySelector('th:nth-child(2)')?.style.textAlign, toc: !!${D}.querySelector('[data-files] [data-mdv-act="fp-toc"]'), img: d.querySelector('img')?.getAttribute('src') ?? '' }; })()`);
  check(md.h2 === 3 && md.task === 2 && md.hl && md.al === 'center' && md.toc, '标题、任务列表、表格对齐、代码高亮、目录按钮都有', JSON.stringify(md));
  check(/\/api\/file\?.*path=docs%2Fpic\.png/.test(md.img), '相对图片换成项目文件地址', md.img);
  check(await until(`(() => { const i = ${D}.querySelector('[data-files] .md-doc img'); return i && i.complete && i.naturalWidth > 0; })()`), '文档里的图片真加载出来了');
  await click(`${D}.querySelector('[data-files] [data-mdv-act="fp-toc"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .fv-toc:not([hidden]) .fv-toc-item')`), '点目录展开文档目录');
  await shot('out/mdview-desk-readme.png');
  await click(`${D}.querySelector('[data-files] [data-mdv-act="fp-mode"][data-mode="source"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .fv-lines .fv-line') && !${D}.querySelector('[data-files] .md-doc')`), '切到源码：逐行带行号');
  await click(`${D}.querySelector('[data-files] [data-mdv-act="fp-mode"][data-mode="preview"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .md-doc')`), '切回预览');
  // 文档里的相对链接（带 #L3）
  await click(`${D}.querySelector('[data-files] .md-doc a.md-ref-link[data-path^="docs/guide.md"]')`);
  check(await until(`!!${D}.querySelector('[data-files] .fv-line.hl-target[data-line="3"]')`), '文档里的相对链接 docs/guide.md#L3 → 打开并高亮第 3 行', await ev(`${D}.querySelector('[data-files] .fv')?.innerText?.slice(0, 200)`));

  // 图片 / PDF 内联预览
  await click(`${D}.querySelector('[data-files] [data-action="ft-file"][data-path="docs/pic.png"]')`);
  check(await until(`(() => { const i = ${D}.querySelector('[data-files] img.fv-media-img'); return i && i.complete && i.naturalWidth > 0; })()`), '文件树点图片 → 内联显示图片');
  check(await ev(`!${D}.querySelector('[data-files] .err-text') && !/二进制|乱码/.test(${D}.querySelector('[data-files] .fv').innerText)`), '图片不再报“二进制”错');
  await click(`${D}.querySelector('[data-files] [data-action="ft-file"][data-path="docs/spec.pdf"]')`);
  check(await until(`!!${D}.querySelector('[data-files] iframe.fv-pdf-frame')`), '文件树点 PDF → 内联 PDF 预览');
  const pdfRes = await ev(`fetch(${D}.querySelector('[data-files] iframe.fv-pdf-frame').src).then((r) => r.status + ' ' + r.headers.get('content-type'))`);
  check(/^200 application\/pdf/.test(pdfRes), 'PDF 地址能取到文件', pdfRes);
  await shot('out/mdview-desk-pdf.png');

  // ===== Awen 聊天（选了项目“订单系统”）：路径点开弹层 + @ 补全 =====
  wsend({ t: 'sup_send', text: '下单页的代码在哪' });
  const s2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮 2');
  await call(s2.roundId, 'post_message', { text: '在 `src/app.ts#L10`，说明在 docs/guide.md 里。\n\n参考 https://github.com/o/r/blob/main/README.md 和 https://a.com/[x](https://b.com/style=position:fixed;inset:0//)' });
  done(s2.roundId);
  await ev(`location.hash = '#/'; 1`);
  check(await until(`!!document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`, 8000), 'Awen 聊天里的路径能点（保留 #L10）', await ev(`[...document.querySelectorAll('#sup-chat .msg')].slice(-2).map((x) => x.innerHTML.slice(0, 300)).join(' || ')`));
  const links = await ev(`JSON.stringify([...document.querySelectorAll('#sup-chat .sup-msg a, #sup-chat .msg a')].filter((a) => /github|a\\.com|b\\.com/.test(a.href)).map((a) => ({ h: a.getAttribute('href'), st: a.hasAttribute('style'), nest: !!a.querySelector('a') || !!a.closest('a a') })))`);
  const L = JSON.parse(links || '[]');
  check(L.some((x) => x.h === 'https://github.com/o/r/blob/main/README.md') && L.every((x) => !x.st && !x.nest && !/^https?:$/.test(x.h)), '以 .md 结尾的网址照常是完整链接；网址后紧跟 Markdown 链接注入不了属性', links);
  check((await ev(`AwenPathRef.parsePathRef('foo.ts(42,10)').line`)) === 42, '编译器风格行号 foo.ts(42,10) 解析出第 42 行');
  await click(`document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay .fv-line.hl-target[data-line="10"]')`), '点开是阅读弹层，第 10 行高亮', await ev(`document.querySelector('.mdv-overlay')?.innerText?.slice(0, 200)`));
  await sleep(600);
  check(await ev(lineVisible(`document.querySelector('.mdv-overlay')`, 10)), '弹层滚到第 10 行');
  check(await ev(`/订单系统/.test(document.querySelector('.mdv-overlay .mdv-sub')?.textContent ?? '')`), '弹层标出是哪个项目');
  await shot('out/mdview-desk-supchat-modal.png');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  check(await until(`!document.querySelector('.mdv-overlay')`), 'Esc 关掉弹层');
  await click(`document.querySelector('#sup-chat a.path-link[data-path="docs/guide.md"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay .md-doc h1')`), 'Awen 聊天里点 .md 路径 → 弹层里排版阅读');
  await click(`document.querySelector('.mdv-overlay [data-mdv-m="close"]')`);
  await until(`!document.querySelector('.mdv-overlay')`);

  const typeAt = async (text) => {
    await ev(`(() => { const ta = document.querySelector('#sup-chat #msg'); ta.focus(); ta.value = ${JSON.stringify(text)}; ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event('input')); return 1; })()`);
  };
  await typeAt('看看 @app');
  check(await until(`[...document.querySelectorAll('.suggest .suggest-item, .suggest-item')].some((x) => /app\\.ts/.test(x.textContent))`), 'Awen 聊天 @app → 补全出 src/app.ts', await ev(`document.querySelector('.suggest')?.innerText`));
  await typeAt('看看 @doc');
  check(await until(`[...document.querySelectorAll('.suggest-item')].some((x) => /docs\\//.test(x.textContent) && /目录/.test(x.textContent))`), '@doc → 补全出目录 docs/', await ev(`document.querySelector('.suggest')?.innerText`));
  await shot('out/mdview-desk-at.png');
  await ev(`(() => { const it = [...document.querySelectorAll('.suggest-item')].find((x) => /目录/.test(x.textContent)); it.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); return 1; })()`);
  check(await until(`document.querySelector('#sup-chat #msg').value === '看看 @docs/ '`), '选中目录：插入 @docs/', await ev(`document.querySelector('#sup-chat #msg').value`));
  await ev(`(() => { const ta = document.querySelector('#sup-chat #msg'); ta.value = ''; ta.dispatchEvent(new Event('input')); return 1; })()`);

  // ===== 交付的 .md =====
  const report = '# 下单页验收报告\n\n## 结论\n\n- [x] 能下单\n- [ ] 退款\n\n| 项 | 结果 |\n| --- | --- |\n| 下单 | 通过 |\n';
  evt({ kind: 'deliver', items: [{ kind: 'markdown', name: 'docs/report.md', text: report, hash: crypto.createHash('sha256').update(report).digest('hex'), size: Buffer.byteLength(report) }] });
  await ev(`location.hash = '#/s/${SID}'; 1`);
  check(await until(`!!${D}.querySelector('#timeline .dl-md-card')`, 8000), '会话里有 Markdown 成品卡片', await ev(`[...D.querySelectorAll('#timeline .deliver')].map((x) => x.outerHTML.slice(0, 300)).join('|')`));
  await click(`${D}.querySelector('#timeline .dl-md-card')`);
  check(await until(`!!document.querySelector('.mdv-overlay .md-doc table') && /下单页验收报告/.test(document.querySelector('.mdv-overlay .md-doc h1')?.textContent ?? '')`), '点卡片 → 排版阅读交付的 .md', await ev(`document.querySelector('.mdv-overlay')?.innerText?.slice(0, 200)`));
  await shot('out/mdview-desk-deliver-md.png');
  await click(`document.querySelector('.mdv-overlay [data-mdv-m="close"]')`);
  await until(`!document.querySelector('.mdv-overlay')`);

  // ===== 待你处理 =====
  evt({ kind: 'user_ask', id: 'md-decide', ask: 'decision', title: '下单页用哪种布局', text: '两套方案在 `docs/guide.md:4` 里，看完点一个。', options: ['方案 A', '方案 B'] });
  await sleep(500);
  await ev(`location.hash = '#/'; 1`);
  await sleep(400);
  // 电脑：左栏“待你处理”入口或 Awen 页顶上的切换
  await ev(`(() => { const a = document.querySelector('[data-asktab="needs"]'); if (a) a.click(); else location.hash = '#/needs'; return 1; })()`);
  check(await until(`!!document.querySelector('.ua-item[data-ua="md-decide"] .path-link')`, 6000), '待你处理卡片里的路径能点', await ev(`document.querySelector('.ua-item[data-ua="md-decide"]')?.innerHTML?.slice(0, 400) ?? location.hash`));
  await click(`document.querySelector('.ua-item[data-ua="md-decide"] .path-link')`);
  check(await until(`!!document.querySelector('.mdv-overlay .fv-line.hl-target[data-line="4"]')`), '点开高亮第 4 行（按卡片所属会话的项目打开）', await ev(`document.querySelector('.mdv-overlay')?.innerText?.slice(0, 200)`));
  await shot('out/mdview-desk-needs.png');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  await until(`!!document.querySelector('.ask-seg [data-asktab="chat"], [data-asktab="chat"]')`, 1000);
  await ev(`document.querySelector('[data-asktab="chat"]')?.click(); 1`);

  // ===== 收件箱里的 .md 附件 =====
  const ibMd = '# 周会纪要\n\n| 事项 | 负责人 |\n| --- | --- |\n| 订单系统上线 | 小林 |\n';
  const ibr = await (await fetch(`http://127.0.0.1:${port}/api/inbox`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ text: '周会纪要看一下', files: [{ name: '周会纪要.md', mime: 'text/markdown', data: Buffer.from(ibMd).toString('base64') }] }) })).json();
  const ibId = ibr.item?.id ?? ibr.id;
  await ev(`location.hash = '#/inbox/${ibId}'; 1`);
  check(await until(`!!document.querySelector('[data-ib-preview="md"]')`, 6000), '收件箱：.md 附件显示“点开阅读”', JSON.stringify(ibr).slice(0, 200));
  await click(`document.querySelector('[data-ib-preview="md"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay .md-doc table') && /周会纪要/.test(document.querySelector('.mdv-overlay .md-doc h1')?.textContent ?? '')`), '收件箱：点开 .md 附件排版阅读', await ev(`document.querySelector('.mdv-overlay')?.innerText?.slice(0, 200)`));
  await shot('out/mdview-desk-inbox-md.png');
  await click(`document.querySelector('.mdv-overlay [data-mdv-m="close"]')`);
  await until(`!document.querySelector('.mdv-overlay')`);

  await ev(`(() => { window.errandDesktop = { isDesktopApp: true, platform: 'darwin' }; return 1; })()`);
  await ev(`location.hash = '#/inbox/${ibId}'; 1`);
  await until(`!!document.querySelector('[data-ib-preview="md"]')`);
  await click(`document.querySelector('[data-ib-preview="md"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay .md-doc table')`), '桌面端：收件箱 .md 附件照样进站内阅读器（不被链接拦截吃掉）');
  await click(`document.querySelector('.mdv-overlay [data-mdv-m="close"]')`);
  await until(`!document.querySelector('.mdv-overlay')`);
  await ev(`(() => { delete window.errandDesktop; return 1; })()`);

  // ===== 桌面端（模拟桌面壳的 window.errandDesktop）=====
  await ev(`location.hash = '#/'; 1`);
  await until(`!!document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`);
  await ev(`(() => { window.__calls = []; window.errandDesktop = { isDesktopApp: true, platform: 'darwin', revealInFinder: async (p) => { __calls.push(['reveal', p]); }, openInEditor: async (p, o) => { __calls.push(['editor', p, o.line]); } }; return 1; })()`);
  await click(`document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay [data-mdv-act="reveal"]') && !!document.querySelector('.mdv-overlay [data-mdv-act="editor"]')`), '桌面端：阅读弹层有「Finder」「编辑器」按钮');
  await shot('out/mdview-desk-finder.png');
  await click(`document.querySelector('.mdv-overlay [data-mdv-act="reveal"]')`);
  await click(`document.querySelector('.mdv-overlay [data-mdv-act="editor"]')`);
  const calls = await ev(`JSON.stringify(__calls)`);
  check(new RegExp(`\\["reveal","${proj.replace(/[/\\]/g, '.')}.src.app\\.ts"\\],\\["editor","[^"]+src.app\\.ts",10\\]`).test(calls), '点了传给桌面壳的是本机绝对路径，编辑器带上第 10 行', calls);
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  await until(`!document.querySelector('.mdv-overlay')`);
  // 老版桌面壳（没有预览窗口接口）：同源原图链接不许把主窗口换掉，改用页面内看图器
  const h0 = await ev('location.href');
  await ev(`(() => { const a = document.createElement('a'); a.id = 'tlink'; a.target = '_blank'; a.href = AwenPathRef.buildFileUrl({ projectId: 'mac/orders' }, 'docs/pic.png'); a.textContent = '原图'; document.querySelector('#sup-chat').appendChild(a); a.click(); return 1; })()`);
  check(await until(`window.awenImageViewer?.isOpen()`), '老版桌面壳：点同源原图链接 → 页面内看图器打开');
  check((await ev('location.href')) === h0, '主窗口地址没被换掉');
  await ev(`awenImageViewer.close(); 1`);
  await sleep(300);
  // 新版桌面壳：交给预览窗口
  await ev(`(() => { errandDesktop.openPreviewUrl = async (u, t) => { __calls.push(['preview', u, t]); }; const a = document.querySelector('#tlink'); a.href = AwenPathRef.buildFileUrl({ projectId: 'mac/orders' }, 'docs/spec.pdf'); a.click(); return 1; })()`);
  check(await until(`__calls.some((c) => c[0] === 'preview' && /spec\\.pdf/.test(c[1]))`), '新版桌面壳：同源 PDF 链接交给单独的预览窗口', await ev(`JSON.stringify(__calls)`));
  await ev(`(() => { document.querySelector('#tlink').remove(); delete window.errandDesktop; return 1; })()`);

  // ===== 手机 =====
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  check(await until(`!!document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`, 8000), '手机：Awen 聊天里的路径能点');
  await click(`document.querySelector('#sup-chat .path-link[data-path="src/app.ts#L10"]')`);
  check(await until(`!!document.querySelector('.mdv-overlay .fv-line.hl-target[data-line="10"]')`), '手机：点开弹层并高亮第 10 行');
  const fit = await ev(`(() => { const r = document.querySelector('.mdv-overlay .mdv-dialog').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })()`);
  check(fit, '手机：弹层不超出屏幕宽度');
  await sleep(500);
  await shot('out/mdview-phone-modal.png');
  // 返回键（history.back）关弹层
  await ev(`history.back(); 1`);
  check(await until(`!document.querySelector('.mdv-overlay')`), '手机：返回关掉弹层，不离开聊天');
  check(await ev(`location.hash === '#/' || location.hash === ''`), '还在 Awen 聊天', await ev('location.hash'));
  await ev(`location.hash = '#/s/${SID}/files'; 1`);
  await until(`!!document.querySelector('[data-files] [data-action="ft-file"][data-path="README.md"]')`, 6000);
  await click(`document.querySelector('[data-files] [data-action="ft-file"][data-path="README.md"]')`);
  check(await until(`!!document.querySelector('[data-files] .md-doc table')`), '手机：文件页 README.md 排版阅读');
  const over = await ev(`(() => { const d = document.querySelector('[data-files] .md-doc'); return d.scrollWidth <= d.clientWidth + 2; })()`);
  check(over, '手机：文档不横向溢出（表格自己滚）');
  await sleep(700);
  await shot('out/mdview-phone-readme.png');

  check(errs.length === 0, '全程没有 JS 报错', errs.join('\n'));
  check(consoleErrs.length === 0, '控制台没有报错（CSP 等）', consoleErrs.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 出错', err?.stack ?? err);
} finally {
  console.log(`\n${ok} 通过，${bad} 失败`);
  if (bad) console.log(log.slice(-1500));
  try { cdp.close(); } catch {}
  chrome.kill();
  relay.kill();
  agent.close();
  web.close();
  fs.rmSync(proj, { recursive: true, force: true });
  setTimeout(() => process.exit(bad ? 1 : 0), 300);
}
