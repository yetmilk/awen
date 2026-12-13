// 真浏览器检查（本机 Chrome，无头，手机宽度）：交互稿示例页 /artifact-demo.html。
// 卡片点开全屏预览；稿子在沙箱里（读不到 localStorage、发不出请求）；能点着试；手机 / 桌面宽度、v1 / v2 切换；
// 标注模式点元素圈出、写意见、显示编号。截图写到 out/artifact-demo-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifact-demo.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-art-'));
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' }, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;

// 服务器响应头
const fr = await fetch(`${base}/artifact-demo/frames/v1.html`);
const fcsp = fr.headers.get('content-security-policy') ?? '';
check(fr.status === 200 && /sandbox allow-scripts/.test(fcsp) && !/allow-same-origin/.test(fcsp), '稿子页面的 CSP 自带沙箱、不含 allow-same-origin', fcsp);
check(/connect-src 'none'/.test(fcsp) && /default-src 'none'/.test(fcsp) && /frame-ancestors 'self'/.test(fcsp), '稿子页面禁外网，只许 Awen 自己嵌入', fcsp);
const pcsp = (await fetch(`${base}/artifact-demo.html`)).headers.get('content-security-policy') ?? '';
check(/script-src 'self'/.test(pcsp) && /frame-ancestors 'self'/.test(pcsp), '示例页本身仍是 Awen 的普通 CSP（只许本站嵌入：电脑右侧分栏）', pcsp);
check(!/sandbox/.test((await fetch(`${base}/`)).headers.get('content-security-policy') ?? ''), '首页 CSP 不受影响');

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const sessions = new Map(); // 沙箱 iframe 在独立进程里（OOPIF）：targetId(=frameId) -> sessionId
const consoleErrors = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') {
    const sid = m.params.sessionId;
    sessions.set(m.params.targetInfo.targetId, sid);
    cmd('Runtime.enable', {}, sid);
    cmd('Runtime.runIfWaitingForDebugger', {}, sid);
  }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
// 在顶层页面执行；传 sid 就在那个 iframe 里执行
const ev = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (name) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(r.result.data, 'base64')); };
/** 预览器里那个 iframe 的调试会话（沙箱页面跨不了源，只能用调试协议进去看） */
const viewerFrameCtx = async (src) => {
  for (let i = 0; i < 60; i++) {
    const doc = (await cmd('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    const nodeId = (await cmd('DOM.querySelector', { nodeId: doc, selector: '.ad-viewer iframe' })).result?.nodeId;
    const frameId = nodeId && (await cmd('DOM.describeNode', { nodeId })).result?.node?.frameId;
    const sid = frameId && sessions.get(frameId);
    if (sid && (await ev(`location.pathname.endsWith(${JSON.stringify(src)}) && document.readyState === 'complete'`, sid).catch(() => false))) return sid;
    await sleep(150);
  }
  throw new Error('找不到预览器里的 iframe：' + src);
};
// 手指点一下（真的触摸事件，和手机上一样：touchstart → touchend → 浏览器自己合成 click）
const tap = async (x, y) => {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(60);
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(100);
};

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
  await cmd('Page.navigate', { url: `${base}/artifact-demo.html` });
  check(await until(`!!document.querySelector('.ad-card .ad-thumb iframe')`), '聊天里有预览卡片，带缩略图');
  check(await ev(`document.querySelector('.ad-card-meta').textContent`) === '交互稿 · v2 · 共 2 版', '卡片显示最新版和版本数', await ev(`document.querySelector('.ad-card-meta').textContent`));
  await sleep(800);
  await shot('artifact-demo-card');

  await ev(`document.querySelector('.ad-card').click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '点卡片打开全屏预览');
  check(await ev(`document.querySelector('.ad-viewer iframe').getAttribute('sandbox')`) === 'allow-scripts', 'iframe 只给 allow-scripts');
  check(await ev(`history.state && history.state.adViewer === 1`), '打开时压一条历史，返回键能关');
  let fctx = await viewerFrameCtx('/frames/v2.html');
  check(await ev(`document.title`, fctx) === '记账 · v2', '默认打开最新版 v2');
  check(await ev(`(() => { try { localStorage.length; return 'ok'; } catch { return 'blocked'; } })()`, fctx) === 'blocked', '稿子读不到 localStorage（不透明来源）');
  check(await ev(`(() => { try { return document.cookie === '' ? 'empty' : 'has'; } catch { return 'blocked'; } })()`, fctx) !== 'has', '稿子读不到 cookie');
  check(await ev(`fetch('/api/version').then(() => 'ok', () => 'blocked')`, fctx) === 'blocked', '稿子发不出请求（CSP connect-src none）');
  check(await ev(`(() => { try { return parent.document ? 'ok' : 'blocked'; } catch { return 'blocked'; } })()`, fctx) === 'blocked', '稿子碰不到外层页面');

  // 能点着试：选分类筛选
  await ev(`[...document.querySelectorAll('#chips .chip')].find((b) => b.textContent.includes('交通')).click(); 1`, fctx);
  check(await ev(`document.querySelectorAll('#list li').length`, fctx) === 2, '原型能点：筛选“交通”剩 2 条');
  const fw = await ev(`document.querySelector('.ad-viewer iframe').getBoundingClientRect().width`);
  check(Math.round(fw) === 390, '手机宽度：在 390 宽的手机上按屏幕宽度显示，不缩小', fw);

  // 标注：真点一下（鼠标事件打到 iframe 里）
  await ev(`[...document.querySelectorAll('.ad-tool')].find((b) => b.textContent.includes('标注')).click(); 1`);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('annotating')`), '进入标注模式，有提示条');
  await sleep(200);
  const ifr = await ev(`(() => { const r = document.querySelector('.ad-viewer iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const tgt = await ev(`(() => { const r = document.getElementById('total').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, fctx);
  await tap(ifr.x + tgt.x, ifr.y + tgt.y);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('sheet-on') && !!document.querySelector('.ad-picked')`), '点元素后弹出写意见的面板');
  // 预览里画出来的元素上的文字（面板本身不再有文字说明）
  const pvTextOf = `(f) => f ? new DOMParser().parseFromString(f.srcdoc, 'text/html').body.textContent.replace(/\\s+/g, ' ').trim() : null`;
  const label = () => ev(`(${pvTextOf})(document.querySelector('.ad-picked .ad-preview iframe'))`);
  const pendingSel = () => ev(`AwenArtifact.current().state.pending?.selector`);
  check(/^¥\d+$/.test(await label()) && await ev(`!document.querySelector('.ad-picked-label')`), '面板只显示被点中的元素本身，没有文字说明', await label());
  check(await ev(`!/nth-of-type|#total|\\bdiv\\b/.test(document.querySelector('.ad-sheet').innerText)`), '面板里不显示标签名、选择器这些代码', await ev(`document.querySelector('.ad-sheet').innerText`));
  check(await pendingSel() === '#total', '选择器仍在内部记着', await pendingSel());
  const pv = `document.querySelector('.ad-picked .ad-preview iframe')`;
  check(await ev(`${pv}?.getAttribute('sandbox') === ''`), '效果预览放在不许脚本的沙箱 iframe 里');
  check(await ev(`(() => { const f = ${pv}; const r = f.parentElement.getBoundingClientRect(); return r.width > 100 && r.height > 20 && /¥\\d+/.test(f.srcdoc) && /font-size:\\s*32px/.test(f.srcdoc); })()`), '效果预览带着元素原来的样式（字号 32px）', await ev(`${pv}?.srcdoc.slice(0, 300)`));
  check(await ev(`document.querySelectorAll('#list li').length`, fctx) === 2, '标注模式下点击不触发原型自己的交互');
  // 选上一级
  await ev(`document.querySelector('.ad-link').click(); 1`);
  check(await until(`/section/.test(AwenArtifact.current().state.pending?.selector) && /^本月已花/.test((${pvTextOf})(document.querySelector('.ad-picked .ad-preview iframe')))`), '“选上一级”换成外层那一块，预览跟着变', `${await pendingSel()} ${await label()}`);
  await sleep(300);
  await shot('artifact-demo-pick-preview');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '本月已花的数字再大一点，预算条换成绿色'; return 1; })()`);
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); 1`);
  check(await until(`document.querySelector('.ad-count').textContent === '1'`), '加上后意见数变成 1');
  check(await ev(`document.querySelectorAll('.__em').length === 1 && document.querySelector('.__em').textContent === '1'`, fctx), '原型里圈出并标上编号 1');

  // 标注模式下手指滑动：不误选；touchstart / touchmove 不被取消（手机上才能照常滚动。
  // 无头 Chrome 里没法用触摸真的滚动跨进程的 iframe，所以直接看事件有没有被 preventDefault）
  await sleep(400);
  await ev(`window.__tev = []; ['touchstart', 'touchmove'].forEach((t) => addEventListener(t, (e) => __tev.push(e), { capture: true, passive: true })); 1`, fctx);
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: ifr.x + 200, y: ifr.y + 600 }] });
  for (let i = 1; i <= 5; i++) { await cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: ifr.x + 200, y: ifr.y + 600 - i * 60 }] }); await sleep(16); }
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(400);
  check(await ev(`__tev.length > 1 && __tev.every((e) => !e.defaultPrevented)`, fctx), '标注模式下 touchstart / touchmove 不被取消（能滚动）', await ev(`__tev.map((e) => e.type + ':' + e.defaultPrevented).join(',')`, fctx));
  check(await ev(`!document.querySelector('.ad-viewer').classList.contains('sheet-on')`), '滑动不会误选元素');
  // 点没有点击处理的普通文字（图表标题）也能选中
  const h2 = await ev(`(() => { const r = document.querySelector('.chart h2').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`, fctx);
  await tap(ifr.x + h2.x, ifr.y + h2.y);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('sheet-on') && (${pvTextOf})(document.querySelector('.ad-picked .ad-preview iframe')) === '最近 7 天'`), '点普通文字（图表标题）也能选中，预览画的就是它', await label());
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '取消').click(); 1`);
  await ev(`scrollTo(0, 0); 1`, fctx);

  // 第二处：点“＋”按钮（等面板收起的动画走完）
  await sleep(400);
  const plus = await ev(`(() => { const r = document.getElementById('add').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, fctx);
  await tap(ifr.x + plus.x, ifr.y + plus.y);
  check(await until(`AwenArtifact.current().state.pending?.selector === '#add' && (${pvTextOf})(document.querySelector('.ad-picked .ad-preview iframe')) === '＋'`), '第二处：选中“＋”按钮，预览画的是这个按钮', `${await pendingSel()} ${await label()}`);
  check(await ev(`!document.getElementById('sheet').classList.contains('on')`, fctx), '标注模式下点“＋”不会打开原型的弹层');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '加号放右下角，不要在导航栏中间'; return 1; })()`);
  await sleep(350);
  await shot('artifact-demo-annotate');
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); 1`);
  check(await until(`document.querySelector('.ad-count').textContent === '2'`), '意见数变成 2');
  await ev(`[...document.querySelectorAll('.ad-tool')].find((b) => b.textContent.includes('意见')).click(); 1`);
  check(await until(`document.querySelectorAll('.ad-note').length === 2`), '意见列表有 2 条');
  check(await ev(`document.querySelectorAll('.ad-note .ad-preview iframe').length === 2 && !document.querySelector('.ad-note-el')`), '意见列表每条也是元素缩略图，不是文字说明');
  check(await ev(`document.querySelector('.ad-sheet .ad-btn.primary').disabled`), '示例页“发给生成者”不可用（只展示不发送）');
  await sleep(350);
  await shot('artifact-demo-notes');
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '关闭').click(); 1`);

  // 伪造的消息（不是当前 iframe 发的）不理
  await ev(`window.postMessage({ __errand: 1, t: 'pick', selector: '#fake', tag: 'div', text: 'x' }, '*'); 1`);
  await sleep(300);
  check(await ev(`!document.querySelector('.ad-viewer').classList.contains('sheet-on')`), '别处发来的消息不理');

  // 切到 v1：标注各版分开
  await ev(`[...document.querySelectorAll('.ad-top .ad-seg button')].find((b) => b.textContent === 'v1').click(); 1`);
  fctx = await viewerFrameCtx('/frames/v1.html');
  check(await ev(`document.title`, fctx) === '记账 · v1', '切到 v1');
  check(await until(`document.querySelector('.ad-count').textContent === '0'`), 'v1 的意见单独算（0 条）');
  check(await ev(`document.querySelector('.ad-viewer').classList.contains('annotating')`), '切版本后仍在标注模式');
  // 退出标注，原型恢复能点
  await ev(`[...document.querySelectorAll('.ad-tool')].find((b) => b.textContent.includes('标注')).click(); 1`);
  await sleep(200);
  await ev(`document.getElementById('add').click(); 1`, fctx);
  check(await ev(`document.getElementById('sheet').classList.contains('on')`, fctx), '退出标注后原型恢复能点');
  // 回到 v2：之前的 2 条还在
  await ev(`[...document.querySelectorAll('.ad-top .ad-seg button')].find((b) => b.textContent === 'v2').click(); 1`);
  fctx = await viewerFrameCtx('/frames/v2.html');
  check(await until(`document.querySelector('.ad-count').textContent === '2'`), '切回 v2，之前的 2 条意见还在');
  await sleep(300);
  check(await ev(`document.querySelectorAll('.__em').length`, fctx) === 2, 'v2 原型里重新标出 2 个编号');

  // 桌面宽度：按 1280 渲染，缩小显示
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-seg button')].find((b) => b.textContent.includes('桌面')).click(); 1`);
  await sleep(300);
  check(await ev(`document.querySelector('.ad-viewer iframe').style.width`) === '1280px', '桌面宽度按 1280 渲染');
  check(await ev(`innerWidth`, fctx) === 1280, '原型里拿到的窗口宽度是 1280（走桌面布局）');
  check(Math.round(await ev(`document.querySelector('.ad-viewer iframe').getBoundingClientRect().width`)) === 390, '缩小后正好占满屏幕宽度');
  await sleep(300);
  await shot('artifact-demo-desktop');

  // 大屏上看手机宽度：画成一台手机
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-seg button')].find((b) => b.textContent.includes('手机')).click(); 1`);
  await sleep(400);
  check(await ev(`document.querySelector('.ad-framebox').classList.contains('device') && document.querySelector('.ad-viewer iframe').getBoundingClientRect().width === 390`), '电脑上选手机宽度：390 宽，画成手机');
  await shot('artifact-demo-wide');

  // 返回键关闭
  await ev(`history.back(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '返回键关闭预览器');
  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
