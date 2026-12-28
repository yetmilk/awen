// node relay/test/ui-release-notes.mjs relay — 更新公告 v2（焦点轮播 + 点卡片进详情）：刷新后弹公告卡、重点功能大图翻页、点卡进详情 / 放大图、
// 小修折叠、只弹最新一次、看过不再弹、设置里时间轴翻历史（老的纯文本历史照常显示）/ 关掉弹窗。
// 临时数据，不连电脑。手机（390）和电脑（1280）各跑一遍，截图在 out/ui-release-notes-*.png。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
// 之前已经发过两次更新（模拟老部署），这次启动会把仓库里的改动归成第 3 次
const day = 24 * 3600_000;
fs.writeFileSync(path.join(data, 'release-notes.json'), JSON.stringify({ seen: {}, off: {}, releases: [
  { seq: 1, at: Date.now() - 2 * day, ids: ['old-1'], items: [{ group: '少打扰你', text: '更早的一次：聊天里不再重复提醒' }] },
  { seq: 2, at: Date.now() - day, ids: ['old-2'], items: [
    { group: '待办', text: '一句话记下要办、要盯的事，Awen 帮你排进这周，到点提醒你。', major: true, title: '新增「待办」，丢一句就记下', img: 'example-todos.png', imgDesk: 'example-todos-desk.png', more: ['手机上右滑完成，左滑转事项或删除', '点「转成事项」就交给 Awen 开事项去办'] },
    { group: '事项列表', text: '昨天那次：事项列表能按项目筛' }, { group: '电脑端', text: '昨天那次：电脑端显示版本号' }] },
] }));
fs.writeFileSync(path.join(data, 'VERSION'), JSON.stringify({ commit: 'abcdef1234567', version: '2026.12.18.9', at: new Date().toISOString() }));
const env = { ...process.env, ERRAND_VERSION_FILE: path.join(data, 'VERSION'), PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const base = `http://127.0.0.1:${port}/api/`;
const post = async (route, body, token) => (await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })).json();
const get = async (route, token) => (await fetch(base + route, { headers: { authorization: 'Bearer ' + token } })).json();
const login = await post('login', { username: 'admin', password: 'pw123456' });
const invite = await post('admin/invites', {}, login.token);
const member = await post('signup', { invite: invite.token, username: 'friend', password: 'friend-pw-1' });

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
const shot = async (label) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/ui-release-notes-${label}.png`, Buffer.from(r.result.data, 'base64'));
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const expect = async (expr, desc, ms = 8000) => {
  for (let i = 0; i < ms / 100; i++) { if (await js(expr)) { check(true, desc); return; } await sleep(100); }
  throw Error(desc + ' ' + JSON.stringify(await js("[location.hash, document.body.innerText.slice(-500)]")));
};

try {
  // 这次启动从仓库归出来的第 3 次：重点功能几条、小修几条（随仓库里的文件变，不写死）
  const all = await get('release-notes', login.token);
  const r3 = all.releases.find((r) => r.seq === 3);
  const maj3 = r3.items.filter((x) => x.major).length;
  const min3 = r3.items.length - maj3;
  const majors = maj3, minors = min3;
  check(all.releases.find((r) => r.seq === 1).items[0].major === undefined, '老的纯文本历史原样给前端');
  for (const [name, w, h, mobile, acc] of [['电脑', 1280, 820, false, login], ['手机', 390, 844, true, member]]) {
    const v0 = await post('release-notes/seen', { seq: 1 }, acc.token);
    check(v0.seen === 1 && v0.latest === 3, name + '：服务器上有 3 次更新，这个账号看到第 1 次', JSON.stringify(v0));
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(acc.token)}); location.hash = '#/'; location.reload(); 1`);
    await expect("!!document.querySelector('#rn-mask .rn-dlg')", name + '：打开网页就弹公告卡');
    await sleep(500);
    await js("document.querySelector('#ob-go')?.click(); 1");
    await expect("!document.querySelector('.ob-mask')", name + '：没有挡在前面的引导页');
    const head = await js("document.querySelector('.rn-ht').innerText");
    check(head.includes(`有 ${majors} 项新功能`) && head.includes(`还有 ${minors} 处小改进`) && head.includes(new Date(r3.at).toLocaleDateString('sv-SE')) && !head.includes('共 2 次'), name + '：标题写几项新功能、几处小改进、只列最新日期', head);
    check(await js("document.querySelectorAll('.rn-card').length === 1"), name + '：重点功能一次一张卡');
    check((await js("document.querySelectorAll('.rn-dots i').length")) === (majors > 1 ? majors : 0), name + '：圆点数 = 重点功能数');
    check(!(await js("!!document.querySelector('.rn-list .rn-ul')")), name + '：小修先收着');
    check(!(await js("document.querySelector('.rn-list').innerText.includes('更早的一次')")), name + '：看过的第 1 次不再列');
    const box = await js("(() => { const r = document.querySelector('.rn-dlg').getBoundingClientRect(); return [r.left, r.bottom, r.width] })()");
    check(mobile ? box[0] === 0 && Math.abs(box[1] - h) < 2 : box[2] > 700 && box[1] < h - 10, name + (mobile ? '：手机从底部出来、占满宽' : '：电脑居中、宽卡'), JSON.stringify(box));
    if (!mobile) check(await js("(() => { const p = document.querySelector('.rn-card .rn-pic'), t = document.querySelector('.rn-card .rn-ctx'); return !p || p.getBoundingClientRect().right <= t.getBoundingClientRect().left + 1 })()"), '电脑：左图右文');
    // 翻到示例那张（第 3 次更新里的收件箱）
    for (let i = 0; i < majors && !(await js("document.querySelector('.rn-ct').innerText.includes('收件箱重做')")); i++)
      await js(`document.querySelector('[data-rn="next"]').click(); 1`);
    check(await js("document.querySelector('.rn-ct').innerText.includes('收件箱重做')"), name + '：能翻到本次的重点功能');
    await expect("document.querySelector('.rn-card img')?.complete && document.querySelector('.rn-card img').naturalWidth > 0", name + '：示例截图加载出来');
    const src = await js("document.querySelector('.rn-card img').getAttribute('src')");
    check(src.endsWith(mobile ? '2026-12-22-inbox.png' : '2026-12-22-inbox-desk.png'), name + '：手机用手机图、电脑用电脑图', src);
    await sleep(300); await shot(name + '-弹出');
    // 小修展开
    await js("document.querySelector('[data-rn=minor]').click(); 1");
    await expect(`document.querySelectorAll('.rn-minor .rn-ul li').length === ${minors}`, name + `：展开后列出 ${minors} 处小改进`);
    check(!await js("document.querySelector('.rn-minor').innerText.includes('昨天那次')"), name + '：不混入上一次未读的小修');
    await js("document.querySelector('[data-rn=minor]').click(); 1");
    // 点卡片进详情
    await js("document.querySelector('.rn-card').click(); 1");
    await expect("!!document.querySelector('.rn-det')", name + '：点卡片进详情');
    const det = await js("document.querySelector('.rn-det').innerText");
    check(det.includes('按来源分类') && det.includes('细节'), name + '：详情里有细节', det.slice(0, 200));
    await sleep(300); await shot(name + '-详情');
    await js("document.querySelector('.rn-det-pic img').click(); 1");
    await expect("!!document.querySelector('.iv')", name + '：点详情里的图放大看');
    await js("(document.querySelector('.iv') || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1");
    await sleep(500);
    if (await js("!!document.querySelector('.iv')")) { await js("history.back(); 1"); await sleep(500); }
    await expect("!document.querySelector('.iv') || getComputedStyle(document.querySelector('.iv')).opacity === '0'", name + '：关掉大图');
    check(await js("!!document.querySelector('#rn-mask .rn-det')"), name + '：Esc 只关大图，详情还在');
    await js("document.querySelector('[data-rn=back]').click(); 1");
    await expect("!!document.querySelector('.rn-card') && !!document.querySelector('#rn-mask')", name + '：返回卡片，公告还在');
    await js("document.querySelector('.rn-foot .small-btn:last-child').click(); 1");
    await expect("!document.querySelector('#rn-mask')", name + '：点“知道了”关掉');
    await sleep(500);
    check((await get('release-notes', acc.token)).seen === 3, name + '：服务器记成看过');
    await js('location.reload(); 1');
    await sleep(3500);
    check(!(await js("!!document.querySelector('#rn-mask')")), name + '：再刷新不再弹');
    await js("location.hash = '#/settings/version'; 1");
    await expect("document.querySelector('#settings-page')?.innerText.includes('有更新时弹公告')", name + '：更新与反馈里有更新公告和开关');
    await js("location.hash = '#/settings/notes'; 1");
    await expect("document.querySelectorAll('.rn-tlr').length === 3", name + '：更新公告页时间轴按次列出 3 次');
    check(await js("document.querySelector('#rn-hist').innerText.includes('更早的一次')"), name + '：老的纯文本历史照常显示');
    check((await js("document.querySelectorAll('.rn-mini').length")) === majors + 1, name + '：历史里重点功能是缩略卡');
    await sleep(300); await shot(name + '-历史');
    await js("[...document.querySelectorAll('.rn-mini')].find((b) => b.innerText.includes('丢一句')).click(); 1");
    await expect("!!document.querySelector('#rn-mask .rn-det')", name + '：历史里点缩略卡弹详情');
    await sleep(300); await shot(name + '-历史详情');
    await js("document.querySelector('#rn-mask .rn-x').click(); 1");
    await expect("!document.querySelector('#rn-mask')", name + '：关掉详情');
  }
  await post('release-notes/seen', { seq: 3 }, login.token);
  const off = await post('release-notes/popup', { on: false }, login.token);
  check(off.popup === false, '关掉弹窗存上了');
} catch (err) { bad++; console.log('✘', err.message, log.slice(-800)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
await sleep(400);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
