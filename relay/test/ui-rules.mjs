// 真浏览器检查（本机 Chrome，无头，390 宽，触摸事件）：设置 → 规则。
// 入口、首次提示、分段切换、展开看起因 / 来源、行内改写、删除和撤销、项目卡片折叠、别名标签（怎么关联的）、解除关联、手动关联、搜索；
// 每一步用手指真的点，看 WebSocket 请求有没有发出、页面有没有反应，刷新后结果还在。用的是测试数据（临时目录），不碰线上。
// 用法（在 relay 目录）：node test/ui-rules.mjs .（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
const RELAY = process.argv[2] ?? '.';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ux-rules-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let relayLog = ''; relay.stdout.on('data', (d) => (relayLog += d)); relay.stderr.on('data', (d) => (relayLog += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const acc = login.account.id;
// 测试数据：秘书规则 2 条；errand 3 条（台式机上叫 Remote Claude，老数据没记怎么关联的 → 显示“手动关联”）；game 1 条
const day = 86400_000; const t0 = Date.now() - 5 * day;
const R = (id, rule, extra = {}) => ({ id, rule, createdAt: t0, at: t0 + day, hits: 1, by: 'lead', ...extra });
const P = (n) => `project:${n.toLowerCase()}`;
fs.mkdirSync(path.join(data, 'lessons'), { recursive: true });
const lessonsFile = path.join(data, 'lessons', `${acc}.json`);
const linksFile = path.join(data, 'lessons', `${acc}.links.json`);
fs.writeFileSync(lessonsFile, JSON.stringify({
  secretary: { key: 'secretary', name: 'Awen', rules: [R('s1111111-aaaa', '用户说“先别做”时立刻停下手头的事项', { by: 'secretary', problem: '用户叫停后还在跑' }), R('s2222222-bbbb', '回复用户先说结论再说细节', { by: 'secretary', hits: 3 })] },
  [P('errand')]: { key: P('errand'), name: 'errand', rules: [
    R('e1111111-aaaa', '改安卓原生代码时同时把 versionCode 加 1', { problem: '部署被 versionCode 拦住', taskTitle: '修重启-更新完成通知丢失', hits: 2 }),
    R('e2222222-bbbb', '手机端的关键操作入口要醒目，首次打开给一句提示', { taskTitle: '交互稿批注入口' }),
    R('e3333333-cccc', '部署前先 --status 看锁', { problem: '锁被占' }),
  ] },
  [P('game')]: { key: P('game'), name: 'game', rules: [R('g1111111-aaaa', '改关卡数据后跑一遍导表')] },
}));
fs.writeFileSync(linksFile, JSON.stringify({ alias: { [P('Remote Claude')]: P('errand') }, remotes: {}, names: { [P('Remote Claude')]: 'Remote Claude', [P('errand')]: 'errand' }, removed: [] }));
const mkAgent = async (id, name, projs) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId) a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: projs.map((p) => ({ id: p, name: p, path: `/Users/me/code/${p}`, isGit: true })), running: [], features: ['lead', 'secretary', 'supervisor', 'lessons'] }));
  return a;
};
const mac = await mkAgent('mac', 'MacBook Pro', ['errand', 'game']);
const pc = await mkAgent('pc', '家里台式机', ['Remote Claude', 'site']);
await sleep(400);

const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const events = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else if (m.method) { events.push(m); if (m.method === 'Page.javascriptDialogOpening') { console.log('DIALOG:', m.params.message); cmd('Page.handleJavaScriptDialog', { accept: false }); } } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) console.log('EVAL ERR', r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('../out', { recursive: true }); fs.writeFileSync(`../out/${name}.png`, Buffer.from(r.result.data, 'base64')); console.log('shot', name); };
await cmd('Page.enable'); await cmd('Network.enable'); await cmd('Runtime.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' });
await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
const reload = async () => { await cmd('Page.reload', { ignoreCache: true }); await sleep(2200); };
await cmd('Page.navigate', { url: `${base}/#/settings/mem` }); await sleep(300); await reload();
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, h: b.height, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  await sleep(150);
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await tapXY(r.x, r.y);
  return r;
}
let ok = 0, bad = 0; const fails = [];
const check = (c, n, x) => { if (c) { ok++; console.log('✔', n); } else { bad++; fails.push(n); console.log('✘', n, x ?? ''); } };
const mark = () => events.length;
const wsSent = (from, re) => events.slice(from).some((e) => e.method === 'Network.webSocketFrameSent' && re.test(e.params.response.payloadData));
const body = () => ev(`document.querySelector('#view')?.innerText ?? ''`);
const sheetText = () => ev(`document.querySelector('dialog[open]')?.innerText ?? ''`);
const waitFor = async (expr, ms = 6000) => { const t1 = Date.now(); while (Date.now() - t1 < ms) { if (await ev(expr)) return true; await sleep(200); } return false; };
const disk = () => JSON.parse(fs.readFileSync(lessonsFile, 'utf8'));
const diskLinks = () => JSON.parse(fs.readFileSync(linksFile, 'utf8'));
const typeInto = async (sel, value) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`); await cmd('Input.insertText', { text: value }); await sleep(200); };

// 1. 入口
check(await waitFor(`[...document.querySelectorAll('#settings-page .sg-row')].some(e => e.innerText.includes('学到的规矩') && e.innerText.includes('Awen 2 条 · 项目 4 条'))`), '设置首页有“规则”入口，带条数和“新”', await body());
await shot('rules-1-settings');
if (bad) { console.log(relayLog.slice(-3000)); console.log(JSON.stringify(events.filter(e=>/exception|console/i.test(e.method)).slice(0,5)).slice(0,2000)); }
let m = mark();
let r = await tap('#settings-page .sg-tap', 'Awen 2 条');
check(r && r.h >= 44, `入口点击区够高（${r?.h | 0}）`);
check(await ev('location.hash') === '#/settings/rules', '点“规则”进规则页');
check(wsSent(m, /"rules_get"/) || (await body()).includes('用户说“先别做”'), '读规则（rules_get）');
check(await waitFor(`document.querySelector('.rl-hint')`), '首次打开有一句提示');
check((await ev(`document.querySelector('#rl-tab-sec').textContent`)) === 'Awen 规则 2' && (await ev(`document.querySelector('#rl-tab-proj').textContent`)) === '项目规则 4', '分段标签带条数', await ev(`document.querySelector('.rl-seg').outerHTML`));
await shot('rules-2-secretary');
await tap('.rl-hint button');
check(!(await ev(`!!document.querySelector('.rl-hint')`)) && (await ev(`localStorage.getItem('rules_hint_seen')`)) === '1', '点“知道了”提示消失，下次不再出现');

// 2. 展开看起因、来源
await tap('.rl-main', '先别做');
let t = await body();
check(t.includes('起因') && t.includes('用户叫停后还在跑') && t.includes('来源') && t.includes('Awen'), '点一条展开：起因、来源、时间', t.slice(0, 400));

// 3. 行内改写
await tap('.rl-acts .small-btn', '改写');
check(await ev(`!!document.querySelector('#rl-ed-rule') && document.activeElement?.id === 'rl-ed-rule'`), '点“改写”：原地出编辑框并聚焦');
await typeInto('#rl-ed-rule', '用户说“先停”时立刻停下所有相关事项');
check((await ev(`document.querySelector('#rl-ed-n').textContent`)) === String('用户说“先停”时立刻停下所有相关事项'.length), '字数跟着变');
m = mark();
await tap('.rl-edit [type=submit]');
check(wsSent(m, /"rule_update".*先停/), '保存：发出 rule_update');
check(await waitFor(`[...document.querySelectorAll('.rl-text')].some(e => e.innerText.includes('先停')) && !document.querySelector('#rl-ed-rule')`), '页面上换成新说法、退出编辑');
check(disk().secretary.rules.some((x) => x.rule.includes('先停') && x.by === 'user'), '存到服务器（来源记成“你”）');
await shot('rules-3-edited');
await reload();
check(await waitFor(`[...document.querySelectorAll('.rl-text')].some(e => e.innerText.includes('先停'))`), '刷新后改写还在');

// 4. 删除 + 撤销
await tap('.rl-main', '先说结论');
await tap('.rl-acts .rl-del');
check((await sheetText()).includes('删除这条规则'), '点“删除”先确认', await sheetText());
m = mark();
await tap('dialog[open] .sheet-item.danger');
check(wsSent(m, /"rule_delete"/), '确认删除：发出 rule_delete');
check(await waitFor(`![...document.querySelectorAll('.rl-text')].some(e => e.innerText.includes('先说结论'))`), '页面上这条没了');
check((await ev(`document.querySelector('#rl-tab-sec').textContent`)) === 'Awen 规则 1', '条数跟着变');
check(await ev(`[...document.querySelectorAll('.toast .toast-act')].some(b => b.innerText === '撤销')`), '出现“撤销”');
await shot('rules-4-deleted-undo');
m = mark();
await tap('.toast .toast-act');
check(wsSent(m, /"rule_restore"/), '点“撤销”：发出 rule_restore');
check(await waitFor(`[...document.querySelectorAll('.rl-text')].some(e => e.innerText.includes('先说结论'))`), '撤销后这条回来了');
check(disk().secretary.rules.length === 2 && !diskLinks().removed.length, '服务器上也回来了');
// 再删一次不撤销，刷新后还是没了
await tap('.rl-main', '先说结论'); await tap('.rl-acts .rl-del'); await tap('dialog[open] .sheet-item.danger');
await sleep(500); await reload();
check(await waitFor(`document.querySelector('#rl-tab-sec')?.textContent === 'Awen 规则 1'`) && !(await body()).includes('先说结论'), '删掉后刷新还是没了');

// 5. 项目规则：分段切换、折叠卡片、别名
await tap('#rl-tab-proj');
t = await body();
check(t.includes('errand') && t.includes('game') && !t.includes('versionCode'), '切到项目规则：卡片默认折叠', t.slice(0, 300));
check(t.includes('也叫 Remote Claude · 家里台式机'), '合并后的项目卡片标着“也叫 Remote Claude · 家里台式机”');
await tap('.rl-grp-h', 'errand');
t = await body();
check(t.includes('versionCode') && t.includes('2 个项目共用这一份') && t.includes('手动关联'), '展开 errand：规则、共用说明、怎么关联的', t.slice(0, 500));
await shot('rules-5-project');
// 搜索
await typeInto('#rules-q', 'versionCode');
t = await body();
check(t.includes('1/3 条') && !t.includes('game'), '搜索：只剩匹配的规则和项目', t.slice(0, 300));
await typeInto('#rules-q', ''); await ev(`(() => { const e = document.querySelector('#rules-q'); e.value=''; e.dispatchEvent(new Event('input', {bubbles:true})); return 1; })()`);

// 6. 解除关联
await tap('.rl-alias .small-btn', '解除');
check((await sheetText()).includes('解除「Remote Claude」的关联'), '点“解除”先确认', await sheetText());
m = mark();
await tap('dialog[open] .sheet-item.danger');
check(wsSent(m, /"rule_unlink"/), '确认：发出 rule_unlink');
check(await waitFor(`!document.body.innerText.includes('也叫 Remote Claude')`), '页面上别名没了');
check(!diskLinks().alias[P('Remote Claude')] && diskLinks().unlinked.length === 1, '服务器上解除了，并记下不再自动关联');
await reload();
check(await waitFor(`!!document.querySelector('.rl-grp')`) && !(await body()).includes('也叫 Remote Claude'), '刷新后还是解除的（还停在项目规则标签）');

// 7. 手动关联
if (!(await ev(`!!document.querySelector('.rl-linkbtn')`))) await tap('.rl-grp-h', 'errand');
await tap('.rl-linkbtn');
const st = await sheetText();
check(st.includes('Remote Claude') && st.includes('家里台式机') && st.includes('game') && !st.includes('\nerrand'), '关联：列出别的项目（带在哪台电脑），不列自己', st);
await tap('dialog[open] .sheet-item', 'Remote Claude');
await sleep(300);
check((await sheetText()).includes('关联「Remote Claude」和「errand」'), '选了以后再确认一次', await sheetText());
m = mark();
await tap('dialog[open] .sheet-item.danger');
check(wsSent(m, /"rule_link".*Remote Claude/), '确认：发出 rule_link');
check(await waitFor(`document.body.innerText.includes('也叫 Remote Claude')`), '页面上又显示共用');
check(diskLinks().alias[P('Remote Claude')] === P('errand') && diskLinks().how[P('Remote Claude')] === 'manual' && !diskLinks().unlinked.length, '服务器上关联了（手动）');
await reload();
check(await waitFor(`document.body.innerText.includes('也叫 Remote Claude')`), '刷新后还是关联的');
await shot('rules-6-linked');

// 8. 点击区大小
const small = await ev(`[...document.querySelectorAll('#settings-page button')].filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 36).map(b => b.innerText || b.className)`);
check(!small.length, '规则页按钮都够高', JSON.stringify(small));
const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.exception?.description?.slice(0, 200));
check(!errs.length, '没有脚本报错', JSON.stringify(errs));
console.log(`\n${ok} 通过，${bad} 失败`, fails);
if (bad) console.log(relayLog.slice(-3000));
try { cdp.close(); relay.kill(); chrome.kill(); mac.close(); pc.close(); } catch {}
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
