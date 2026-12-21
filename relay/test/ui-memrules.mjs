// 真浏览器检查（本机 Chrome，无头）：设置 → 我的规矩改成一条一行（relay/public/memrules.js，用户 12-18 选的方案 B）。
// 用用户 12-18 的真实规矩（节选）：按节分卡片、Awen 记的带标签；点一条改（回车存）、删（能撤销）、“算我的”、加一条、换节、
// 搜索、只看 Awen 记的、编辑原文；电脑上拖动换位置。每一步都核对服务器上存的原文。手机、电脑各截一张：out/memrules-*.png
// 用法（在仓库根目录）：node relay/test/ui-memrules.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x.data; await sleep(30); } throw new Error('没回复 ' + m.t); };
const saved = async () => (await creply({ t: 'mem_get' })).text;

const DOC = `# 通用

关于我
- 我是刘在成，主要在手机上用 Awen。代码都交给 AI 写，我不自己写。
- 产品叫 Awen，跟我说话、开事项都用这个名字。

汇报
- 先说结论，简单版控制在 300 字左右；长文放进仓库，给我路径。
- 报数字时注明是几点的数据。没核实的，就直说没核实。

Awen 的默认做法（可以改、可以删）
- 在等外部条件（构建、审核、别人回复）时不催。
- 回复和汇报一律用中文，执行 AI 也一样。（12-18）
- wf 相关的改动不用跑很重的测试，简单跑一下就行。（12-18）
- 事项做完一定要跟我说一声，不能悄悄结束没回音。（12-18）（12-18）

# 项目：errand
- 默认终点：上线
- 部署只用 deploy/deploy.sh，不用 scp / rsync 往服务器拷文件。`;
await creply({ t: 'mem_set', text: DOC });

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Page.javascriptDialogOpening') cmd('Page.handleJavaScriptDialog', { accept: true });
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file, full) => {
  const p = { format: 'png' };
  if (full) { const h = await ev(`Math.max(document.querySelector('.page.mem-page')?.scrollHeight || 0, innerHeight)`); p.clip = { x: 0, y: 0, width: full, height: Math.min(h + 60, 3000), scale: 1 }; p.captureBeyondViewport = true; }
  const r = await cmd('Page.captureScreenshot', p);
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
};
/** 找含某段文字的那一条 */
const row = (txt) => `[...document.querySelectorAll('#mem-rules .mr-it')].find((e) => e.textContent.includes(${JSON.stringify(txt)}))`;
const key = (k, code) => cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: code ?? k, windowsVirtualKeyCode: k === 'Enter' ? 13 : 27, ...(k === 'Enter' ? { text: '\r' } : {}) });
const waitSaved = async (pred, what) => { for (let i = 0; i < 60; i++) { const t = await saved(); if (pred(t)) return t; await sleep(100); } check(false, what + '（服务器上没变）', (await saved()).slice(0, 400)); return null; };

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings/memory'; location.reload(); 1`);
  await sleep(2200);

  // 网页第一次打开时 relay 会往新账号的规矩里补几条默认做法（存成“恢复”版本）；从这里开始数版本
  const v0 = (await creply({ t: 'mem_get' })).versions.length;
  // 1. 分节、分卡片、标签
  const v = await ev(`(() => ({
    secs: [...document.querySelectorAll('#mem-rules .mr-st')].map((e) => e.textContent),
    groups: [...document.querySelectorAll('#mem-rules .mr-gh')].map((e) => e.textContent),
    aw: document.querySelectorAll('#mem-rules .mr-aw').length,
    items: document.querySelectorAll('#mem-rules .mr-it').length,
    rawHidden: document.getElementById('mem-raw-card').hidden,
    flt: document.querySelector('#mem-rules .mr-flt')?.textContent }))()`);
  check(v?.secs?.length === 2 && v.secs[0] === '通用' && /项目 errand/.test(v.secs[1]) && /默认终点：上线/.test(v.secs[1]), '按节显示：通用 / 项目 errand，项目节标出默认终点', JSON.stringify(v));
  check(v?.groups?.length === 3 && /关于我2/.test(v.groups[0]) && /Awen 的默认做法4/.test(v.groups[2]), '节里按小标题分卡片，带条数', JSON.stringify(v?.groups));
  check(v?.items === 10 && v.aw === 3 && /Awen 记的 3 条/.test(v.flt), 'Awen 记的 3 条带标签（重复的日期只算一个）', JSON.stringify(v));
  check(v?.rawHidden === true, '整篇文本框默认收起');
  await shot('out/memrules-phone.png', 390);

  // 2. 点一条改，回车存
  await ev(`${row('报数字时')}.querySelector('.mr-tx').click(); 1`);
  await sleep(200);
  check(await ev(`!!document.querySelector('#mem-rules .mr-ed textarea') && document.activeElement === document.querySelector('#mem-rules .mr-ta')`), '点一条：就地变成输入框，光标在里面');
  await shot('out/memrules-phone-edit.png');
  await ev(`(() => { const t = document.querySelector('#mem-rules .mr-ta'); t.value = '报数字时注明是几点的数据，没核实的直说。'; t.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await key('Enter');
  let t = await waitSaved((s) => s.includes('- 报数字时注明是几点的数据，没核实的直说。'), '回车保存');
  if (t) check(t.split('\n').length === DOC.split('\n').length && t.includes('关于我\n- 我是刘在成'), '回车：只改了那一行，其余原样');
  await sleep(300);
  check(await ev(`!document.querySelector('#mem-rules .mr-ed') && /已保存/.test(document.getElementById('mr-status').textContent)`), '存完回到列表，显示“已保存”', await ev(`document.getElementById('mr-status')?.textContent`));

  // 3. Esc 取消
  await ev(`${row('先说结论')}.querySelector('.mr-tx').click(); 1`);
  await sleep(150);
  await ev(`document.querySelector('#mem-rules .mr-ta').value = '乱改的'; 1`);
  await key('Escape', 'Escape');
  await sleep(300);
  check(!(await saved()).includes('乱改的') && await ev(`!document.querySelector('#mem-rules .mr-ed')`), 'Esc 取消，不存');

  // 4. “算我的”
  await ev(`${row('wf 相关')}.querySelector('[data-mr="mine"]').click(); 1`);
  t = await waitSaved((s) => s.includes('- wf 相关的改动不用跑很重的测试，简单跑一下就行。\n'), '“算我的”去掉日期');
  check(await ev(`document.querySelectorAll('#mem-rules .mr-aw').length`) === 2, '“算我的”之后标签少一个');

  // 5. 删一条，再撤销
  await ev(`${row('在等外部条件')}.querySelector('.mr-tx').click(); 1`);
  await sleep(150);
  await ev(`document.querySelector('#mem-rules .mr-ed [data-mr="del"]').click(); 1`);
  t = await waitSaved((s) => !s.includes('在等外部条件'), '删除');
  await sleep(200);
  const undo = await ev(`[...document.querySelectorAll('#toasts .toast')].map((e) => e.textContent).join('|')`);
  check(/删掉了“在等外部条件/.test(undo) && /撤销/.test(undo), '删了有提示，带“撤销”', undo);
  await ev(`[...document.querySelectorAll('#toasts .toast-act')].find((b) => b.textContent === '撤销').click(); 1`);
  await waitSaved((s) => s.includes('- 在等外部条件（构建、审核、别人回复）时不催。'), '撤销删除');

  // 6. 加一条
  await ev(`document.querySelectorAll('#mem-rules .mr-add')[1].click(); 1`);
  await sleep(150);
  await ev(`(() => { const t = document.querySelector('#mem-rules .mr-ta'); t.value = '界面方案直接出交互稿，几个方案并排放。'; return 1; })()`);
  await ev(`document.querySelector('#mem-rules .mr-ed [data-mr="ok"]').click(); 1`);
  t = await waitSaved((s) => s.includes('没核实的直说。\n- 界面方案直接出交互稿，几个方案并排放。\n'), '加一条：放在汇报最后');

  // 7. 换节（放在 → 项目 errand）
  await ev(`${row('事项做完一定')}.querySelector('.mr-tx').click(); 1`);
  await sleep(150);
  await ev(`(() => { const s = document.querySelector('#mem-rules .mr-move'); s.value = [...s.options].find((o) => o.textContent.includes('项目 errand')).value; return 1; })()`);
  await ev(`document.querySelector('#mem-rules .mr-ed [data-mr="ok"]').click(); 1`);
  t = await waitSaved((s) => s.endsWith('拷文件。\n- 事项做完一定要跟我说一声，不能悄悄结束没回音。（12-18）（12-18）'), '换节：挪到项目 errand 最后，日期跟着走');

  // 8. 搜索、只看 Awen 记的
  await ev(`(() => { const q = document.querySelector('#mem-rules .mr-q'); q.focus(); q.value = '部署'; q.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await sleep(200);
  const sr = await ev(`[...document.querySelectorAll('#mem-rules .mr-it')].map((e) => e.textContent)`);
  check(sr?.length === 1 && /deploy\.sh/.test(sr[0]) && await ev(`!!document.querySelector('#mem-rules .mr-tx mark') && document.activeElement?.classList.contains('mr-q')`), '搜“部署”：只剩一条、高亮，输入框不丢焦点', JSON.stringify(sr));
  await ev(`(() => { const q = document.querySelector('#mem-rules .mr-q'); q.value = ''; q.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await ev(`document.querySelector('#mem-rules .mr-flt').click(); 1`);
  await sleep(200);
  check(await ev(`[...document.querySelectorAll('#mem-rules .mr-it')].every((e) => e.querySelector('.mr-aw')) && document.querySelectorAll('#mem-rules .mr-it').length === 2`), '只看 Awen 记的：剩 2 条');
  await ev(`document.querySelector('#mem-rules .mr-flt').click(); 1`);

  // 9. 编辑原文
  await ev(`document.querySelector('#mem-rules [data-mr="raw"]').click(); 1`);
  await sleep(200);
  const raw = await ev(`({ shown: !document.getElementById('mem-raw-card').hidden, list: document.querySelector('#mem-rules .mr-list').hidden, same: document.getElementById('mem-text').value === S.mem.info.text, btn: document.querySelector('#mem-rules [data-mr="raw"]').textContent })`);
  check(raw?.shown && raw.list && raw.same && raw.btn === '回到分条', '“编辑原文”：显示整篇文本框，列表收起', JSON.stringify(raw));
  await ev(`(() => { const t = document.getElementById('mem-text'); t.value = t.value.replace('- 默认终点：上线', '- 默认终点：上线\\n- 先合 origin/main 再推'); t.oninput(); return 1; })()`);
  await ev(`document.getElementById('mem-save').click(); 1`);
  await waitSaved((s) => s.includes('- 先合 origin/main 再推'), '原文保存');
  await ev(`document.querySelector('#mem-rules [data-mr="raw"]').click(); 1`);
  await sleep(300);
  check(await ev(`!!${row('先合 origin/main')} && document.getElementById('mem-raw-card').hidden`), '回到分条：原文里加的那条也在');

  // 10. 版本：连着改的并成一个
  const vs = (await creply({ t: 'mem_get' })).versions;
  check(vs.length === v0 && vs[0].by === 'user', '一连串手动改（10 分钟内）并进同一个版本，没把版本挤满', JSON.stringify(vs.map((x) => x.by)));

  // 11. 电脑：拖动换位置
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev(`location.reload(); 1`);
  await sleep(2200);
  check(await ev(`document.body.classList.contains('desk') && !!document.querySelector('.sg-nav') && document.querySelectorAll('#mem-rules .mr-it').length > 5`), '电脑端：左边设置分类 + 右边分条列表');
  await ev(`(() => { const from = ${row('产品叫 Awen')}; const to = ${row('我是刘在成')}; const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true })); return 1; })()`);
  await waitSaved((s) => s.includes('关于我\n- 产品叫 Awen，跟我说话、开事项都用这个名字。\n- 我是刘在成'), '拖动：“产品叫 Awen”挪到第一条');
  await ev(`(() => { const r = ${row('报数字时')}; r.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); return 1; })()`);
  await shot('out/memrules-desk.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.stack || err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
