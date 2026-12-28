// 端到端：不是第一次打开 Awen 的电脑，在它自己的网页里点一下就能接上（relay/public/pairhere.js + errand:pairThis）。
// 真 Electron + 真 relay + 真网页，临时目录、随机端口；系统确认框用 --inspect 换成自动点。
// 用法：cd desktop-app && npm ci && npm run agent && node test/e2e-pair-here.mjs
import { testRoot, launchDesktop } from './isolated.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESK = path.join(ROOT, 'desktop-app');
const OUT = path.join(ROOT, 'out');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (c, n, x) => { c ? ok++ : bad++; console.log(c ? '✔' : '✘', n, c ? '' : x ?? ''); };
const waitFor = async (fn, what, ms = 20_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(200); } throw new Error('等不到：' + what); };

// 接活程序的本地通道是数据目录里的 socket 文件，路径不能超过 104 字符：Mac 默认的临时目录太长
if (process.platform !== 'win32') process.env.TMPDIR = '/tmp';
const tmp = testRoot();
const port = await freePort();
const B = `http://127.0.0.1:${port}`;
let relay;
async function startRelay() {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: path.join(ROOT, 'relay'), stdio: 'ignore',
    env: { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay-data'), DESKTOP_RELEASE_DIR: path.join(tmp, 'desktop'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456' },
  });
  await waitFor(() => fetch(`${B}/api/version`).then((r) => r.ok), 'relay 启动', 40_000);
}
await startRelay();
const post = async (p, body, token) => (await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) })).json();
const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).token;

// 不是第一次打开：以前点过“只看网页”，配对页再也不会自己出来
fs.mkdirSync(path.join(tmp, 'userdata'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'userdata', 'local.json'), JSON.stringify({ mode: 'view', autostartAsked: true }));
const dport = await freePort();
const iport = await freePort();
const exe = path.join(DESK, 'node_modules', 'electron', 'dist', fs.readFileSync(path.join(DESK, 'node_modules', 'electron', 'path.txt'), 'utf8').trim());
const app = launchDesktop(tmp, exe, [`--inspect=127.0.0.1:${iport}`, DESK, `--remote-debugging-port=${dport}`], { stdio: 'ignore', env: { ...process.env, ERRAND_URL: `${B}/`, ERRAND_NO_APP_UPDATE: '1' } });

async function conn(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('连不上调试口')); });
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const cmd = (method, params = {}) => new Promise((r, j) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => pend.delete(i) && j(new Error('超时 ' + method)), 10_000); });
  return { cmd, close: () => ws.close(), ev: async (x, extra) => { const m = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true, ...extra }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description); return m.result?.result?.value; } };
}
const json = async (p) => (await fetch(`http://127.0.0.1:${p}/json/list`)).json();
const pages = async () => (await json(dport)).filter((t) => t.type === 'page');

let W = null;
const shot = async (name) => { const r = await W.cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), Buffer.from(r.result.data, 'base64')); };
const web = (x) => W.ev(x);
try {
  const Main = await waitFor(async () => conn((await json(iport))[0].webSocketDebuggerUrl), '主进程调试口', 40_000);
  const answer = (n) => Main.ev(`(() => { const { dialog } = process.mainModule.require('electron'); dialog.showMessageBox = async (_w, o) => { globalThis.__box = o || _w; return { response: ${n} }; }; return 1; })()`);
  await waitFor(async () => { const t = (await pages()).find((x) => x.url.startsWith(B)); W?.close(); W = await conn(t.webSocketDebuggerUrl); return web('!!window.errandDesktop'); }, '网页', 40_000);
  check(!(await pages()).some((t) => t.url.includes('local.html')), '不是第一次打开：不弹配对页（以前到这儿就没路了）');
  await web(`localStorage.setItem('rc_token', ${JSON.stringify(admin)}); location.hash = '#/'; location.reload(); 1`);
  await waitFor(() => web(`!!document.querySelector('#ph-bar [data-ph=pair]')`), '聊天顶上的“接上这台电脑”', 30_000);
  check(true, '聊天顶上有“这台电脑还没接上 · 接上这台电脑”');
  await shot('pair-here-1-chat.png');
  await web(`location.hash = '#/settings/add'; 1`);
  check(await waitFor(() => web(`!!document.querySelector('#pair-box [data-ph=pair]')`), '添加电脑页'), '添加电脑页最上面有“接上这台电脑”');
  await shot('pair-here-2-add.png');
  await answer(1);
  await web(`document.querySelector('#pair-box [data-ph=pair]').click(); 1`);
  await sleep(1500);
  check((await web('S.machines.length')) === 0 && (await web(`document.querySelector('#pair-box [data-ph=pair]').disabled`)) === false, '确认框点取消：什么都没发生，还能再点');
  check(/账号「admin」/.test(await Main.ev('__box.message')), '确认框写明接到哪个账号', await Main.ev('__box.message'));
  await answer(0);
  await web(`document.querySelector('#pair-box [data-ph=pair]').click(); 1`);
  check(await waitFor(() => web('S.machines.some((m) => m.online)'), '电脑上线', 40_000), '点“接上”：没填 6 位数，电脑就在线了');
  check(await waitFor(() => web(`!document.querySelector('[data-ph=pair]')`), '按钮收起'), '接上以后按钮收起');
  check(JSON.parse(fs.readFileSync(path.join(tmp, 'userdata', 'local.json'), 'utf8')).mode === 'agent', '本机记成“用来干活”');

  // ---------- 换账号：都用真的第二个账号（relay/src/unbind.ts、desktop-app/src/binding.js） ----------
  const L = path.join(tmp, 'userdata', 'local.json');
  const C = path.join(tmp, 'userdata', 'agent-home', 'config.json');
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const invite = (await post('/api/admin/invites', {}, admin)).token;
  const other = (await post('/api/signup', { invite, username: 'xiaolin', password: 'friend-pw-1' })).token;
  const machinesOf = async (t) => { const r = await (await fetch(`${B}/api/machines`, { headers: { authorization: `Bearer ${t}` } })).json(); return [...r.tokens, ...r.others]; };
  const loginAs = async (t, hash) => { await web(`localStorage.setItem('rc_token', ${JSON.stringify(t)}); location.hash = '${hash}'; location.reload(); 1`); await sleep(1500); };
  const label = (t) => waitFor(() => web(`document.querySelector('#pair-box [data-ph=pair]')?.innerText === '${t}'`), t, 40_000);
  const press = () => web(`document.querySelector('#pair-box [data-ph=pair]').click(); 1`);
  const localPage = () => waitFor(async () => { const t = (await json(dport)).find((x) => x.url.includes('local.html')); return t && conn(t.webSocketDebuggerUrl); }, '本机页');

  // 1. 登了别的账号，直接改接过来：原账号里不留一台连不上的电脑
  const idA = read(C).machineId;
  await loginAs(other, '#/settings/add');
  check(await label('改接到当前账号'), '登了别的账号：给“改接到当前账号”');
  await shot('unbind-1-rebind.png');
  await press();
  check(await waitFor(async () => read(L).username === 'xiaolin' && await web('S.machines.some((m) => m.online)'), '改接完成', 40_000), '点一下就改接过来，在新账号里在线');
  check(/账号「admin」/.test(await Main.ev('__box.detail')), '确认框说明原来接在谁那里', await Main.ev('__box.detail'));
  check(await waitFor(async () => !(await machinesOf(admin)).length, '原账号收尾'), '原账号里没有这台电脑了');

  // 2. 在电脑本机断开（本机设置 → 断开当前账号），不用原账号在场
  await web(`errandDesktop.openSettings('home')`);
  const P = await localPage();
  await waitFor(() => P.ev(`typeof S !== 'undefined' && !!S?.status?.online && !document.querySelector('[data-act=unpair]').hidden`), '本机页有断开');
  { const r = await P.cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, 'unbind-2-local.png'), Buffer.from(r.result.data, 'base64')); }
  await P.ev(`window.__asked = []; window.confirm = (t) => (__asked.push(t), false); document.querySelector('[data-act=unpair]').click(); 1`);
  await sleep(500);
  check(!!read(C).agentToken && /断开账号「xiaolin」/.test(await P.ev('__asked[0]')), '先问一下；点取消什么都没动', await P.ev('__asked[0]'));
  await P.ev(`window.confirm = () => true; document.querySelector('[data-act=unpair]').click(); 1`);
  check(await waitFor(() => !read(C).agentToken && !read(L).mode && !read(L).username, '本机清干净', 40_000), '确定：本机的令牌和账号清掉了');
  check(await waitFor(async () => !(await machinesOf(other)).length, '账号里去掉'), '那个账号里没有这台电脑了');
  await sleep(1000);
  await P.ev('L.openWeb(); 1').catch(() => {});
  P.close();

  // 3. 登回原账号再接上：还是原来那台
  await loginAs(admin, '#/settings/add');
  check(await label('接上这台电脑'), '断开后登哪个账号都给“接上这台电脑”');
  await press();
  await waitFor(() => web('S.machines.some((m) => m.online)'), '又在线', 40_000);
  check(read(C).machineId === idA, '接回原账号还是原来那台（id 没变）', read(C).machineId);

  // 4. 从账号那边断开（手机 / 网页）：电脑端自己清掉、App 跟着变成没接账号；6 位数在别的账号里填就接上
  const r = await post('/api/machines/disconnect', { machineId: idA }, admin);
  check(/^\d{6}$/.test(r.code ?? '') && !read(C).agentToken, '网页断开：拿到 6 位数，本机令牌清掉了', JSON.stringify(r));
  check(await label('接上这台电脑'), 'App 里变成“接上这台电脑”');
  const cf = await post('/api/pair/confirm', { code: r.code, machineName: '' }, other);
  check(await waitFor(async () => read(L).username === 'xiaolin' && (await machinesOf(other)).some((m) => m.online), '新账号在线', 40_000), '另一个账号填 6 位数：接上、在线，App 记的账号也跟着换', JSON.stringify(cf));

  // 5. 源码版（配置在它自己的目录里）：以前只能手改 config.json。Mac 上测试不许起源码版进程，这里只看改的是哪份配置、两边账号对不对
  const git = path.join(tmp, 'repo', 'agent');
  fs.mkdirSync(git, { recursive: true });
  await post('/api/machines/disconnect', { machineId: cf.machineId }, other);
  await label('接上这台电脑');
  const s = await post('/api/pair/start', { hostname: 'src-pc' });
  await post('/api/pair/confirm', { code: s.code }, other);
  const cred = await post('/api/pair/poll', { secret: s.secret });
  const G = path.join(git, 'config.json');
  fs.writeFileSync(G, JSON.stringify({ relayUrl: cred.relayUrl, agentToken: cred.agentToken, machineId: cred.machineId, machineName: '源码机', projects: [{ id: 'p', name: 'p', path: tmp }] }));
  fs.writeFileSync(L, JSON.stringify({ ...read(L), mode: 'git', username: undefined, gitAgent: { dir: git } }));
  await sleep(4000); // 网页每 3 秒看一次本机状态
  await press();
  check(await waitFor(() => read(G).username === 'admin', '源码版改接', 40_000) && read(G).agentToken !== cred.agentToken && read(G).projects.length === 1 && read(L).mode === 'git', '源码版：点一下就改接，写的是它自己的配置，项目还在', JSON.stringify(read(L)));
  check(await waitFor(async () => !(await machinesOf(other)).some((m) => m.machineId === cred.machineId), '原账号收尾'), '源码版改接后，原账号里也没有它了');
} catch (err) { bad++; console.log('✘', err.message); if (W) await shot('pair-here-fail.png').catch(() => {}); }
app.kill(); relay.kill();
console.log(`\n${ok} 通过，${bad} 失败`);
await sleep(4000);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
