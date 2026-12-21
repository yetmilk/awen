// node relay/test/ui-release-notes.mjs relay — 更新公告（方案 B）：刷新后弹公告卡、攒了几次一起列、展开全部、看过不再弹、设置里翻历史 / 关掉弹窗。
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
  { seq: 2, at: Date.now() - day, ids: ['old-2'], items: [{ group: '事项列表', text: '昨天那次：事项列表能按项目筛' }, { group: '电脑端', text: '昨天那次：电脑端显示版本号' }] },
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
  for (const [name, w, h, mobile, acc] of [['电脑', 1280, 820, false, login], ['手机', 390, 844, true, member]]) {
    // 假装这个账号上次看到的是第 1 次：之后攒了 2 次
    const v0 = await post('release-notes/seen', { seq: 1 }, acc.token);
    check(v0.seen === 1 && v0.latest === 3, name + '：服务器上有 3 次更新，这个账号看到第 1 次', JSON.stringify(v0));
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(600);
    await js(`localStorage.setItem('rc_token', ${JSON.stringify(acc.token)}); location.hash = '#/'; location.reload(); 1`);
    await expect("!!document.querySelector('#rn-mask .rn-dlg')", name + '：打开网页就弹公告卡');
    await sleep(500);
    await js("document.querySelector('#ob-go')?.click(); 1"); // 新账号先过“先定两件事”，公告在它下面等着
    await expect("!document.querySelector('.ob-mask')", name + '：没有挡在前面的引导页');
    const head = await js("document.querySelector('.rn-ht').innerText");
    check(/共 2 次更新/.test(head) && /从你/.test(head), name + '：写明从上次看到的版本到现在、共 2 次', head);
    const n0 = await js("document.querySelectorAll('.rn-ul li').length");
    check(n0 === 6 && (await js("!!document.querySelector('.rn-more')")), name + '：先列 6 条，有“展开全部”', n0);
    check(await js("document.querySelector('.rn-list').innerText.includes('昨天那次')"), name + '：攒下的上一次也列出来');
    check(!(await js("document.querySelector('.rn-list').innerText.includes('更早的一次')")), name + '：看过的第 1 次不再列');
    const box = await js("(() => { const r = document.querySelector('.rn-dlg').getBoundingClientRect(); return [r.left, r.bottom, r.width] })()");
    check(mobile ? box[0] === 0 && Math.abs(box[1] - h) < 2 : box[2] <= 520 && box[1] < h - 20, name + (mobile ? '：手机从底部出来、占满宽' : '：电脑居中'), JSON.stringify(box));
    await sleep(300); await shot(name + '-弹出');
    await js("document.querySelector('.rn-more').click(); 1");
    await expect("!document.querySelector('.rn-more') && document.querySelectorAll('.rn-ul li').length === 13", name + '：展开全部后列出 13 处');
    await sleep(200); await shot(name + '-展开');
    await js("document.querySelector('.rn-foot .small-btn').click(); 1");
    await expect("!document.querySelector('#rn-mask')", name + '：点“知道了”关掉');
    await sleep(500);
    check((await get('release-notes', acc.token)).seen === 3, name + '：服务器记成看过');
    await js('location.reload(); 1');
    await sleep(3500);
    check(!(await js("!!document.querySelector('#rn-mask')")), name + '：再刷新不再弹');
    await js("location.hash = '#/settings/version'; 1");
    await expect("document.querySelector('#settings-page')?.innerText.includes('有更新时弹公告')", name + '：更新与反馈里有更新公告和开关');
    await js("location.hash = '#/settings/notes'; 1");
    await expect("document.querySelectorAll('.rn-ver').length === 3", name + '：更新公告页按次列出 3 次');
    await sleep(300); await shot(name + '-历史');
  }
  // 关掉弹窗：有新的没看过也不弹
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
