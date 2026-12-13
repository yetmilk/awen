// 端到端：电脑配对 + 安装包下载 + 安装包版自动更新 + 账号隔离（真 relay，假电脑端 / 假网页，不跑模型）。
// - 电脑出码 → 手机看信息、确认 → 电脑凭 secret 取到专属令牌（只能取一次），令牌能接入；拒绝、过期
// - 手机出安装码 → 电脑兑换（一次性）；错码 404；账号密码配对
// - 两个账号各自配对的电脑互相看不到（网页 state、/api/machines）
// - /releases、/download、/i/<码>.sh|.ps1；路径穿越 404
// - 安装包版电脑（managed app、version.pkg 比 latest 旧）：relay 自动发 self_update
// 用法（在仓库根目录）：node relay/test/e2e-pairing.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pair-'));
const rel = path.join(data, 'desktop');
fs.mkdirSync(path.join(rel, 'agent'), { recursive: true });
fs.mkdirSync(path.join(rel, 'app'), { recursive: true });
fs.writeFileSync(path.join(rel, 'agent', 'latest.json'), JSON.stringify({ version: '1.0.1', commit: 'b'.repeat(40), files: { 'darwin-arm64': { file: 'errand-agent-1.0.1-darwin-arm64.tgz', sha256: 'c'.repeat(64), size: 3 } } }));
fs.writeFileSync(path.join(rel, 'agent', 'errand-agent-1.0.1-darwin-arm64.tgz'), 'abc');
fs.writeFileSync(path.join(rel, 'app', 'latest.json'), JSON.stringify({ version: '1.0.1', files: { 'darwin-arm64-dmg': { file: 'Awen-1.0.1-arm64.dmg', sha256: 'd'.repeat(64), size: 1 }, 'win32-x64': { file: 'Awen-Setup-1.0.1-x64.exe', sha256: 'e'.repeat(64), size: 1 } } }));
fs.writeFileSync(path.join(data, 'secret.txt'), 'nope');
const env = { ...process.env, PORT: String(port), DATA_DIR: data, DESKTOP_RELEASE_DIR: rel, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_TICK_MS: '300' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const B = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(`${B}/api/version`); break; } catch { await sleep(200); } }
const post = async (p, body, token) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) }); return { status: r.status, body: await r.json().catch(() => null) }; };
const get = async (p, token) => { const r = await fetch(B + p, { headers: token ? { authorization: `Bearer ${token}` } : {}, redirect: 'manual' }); return { status: r.status, headers: r.headers, text: await r.text() }; };

async function agentConnect(token, hello) {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${encodeURIComponent(token)}`);
  a.msgs = [];
  a.onmessage = (e) => { const m = JSON.parse(e.data); a.msgs.push(m); if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  a.closed = new Promise((r) => (a.onclose = (e) => r(e.code)));
  await Promise.race([new Promise((r) => (a.onopen = r)), a.closed]);
  if (a.readyState === WebSocket.OPEN) a.send(JSON.stringify({ t: 'hello', projects: [], running: [], features: ['self_update', 'restart'], ...hello }));
  await sleep(200);
  return a;
}
async function clientState(token) {
  const c = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  const msgs = [];
  c.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (c.onopen = r));
  for (let i = 0; i < 50 && !msgs.some((m) => m.t === 'state'); i++) await sleep(50);
  c.close();
  return msgs.find((m) => m.t === 'state');
}

try {
  const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).body.token;
  check(!!admin, '管理员登录');

  // ---------- 1. 电脑出码、手机确认 ----------
  const st = await post('/api/pair/start', { hostname: 'Office-PC.local', machineName: '办公室电脑', os: 'Windows 11' });
  check(st.status === 200 && /^\d{6}$/.test(st.body.code) && st.body.secret?.length > 20, '电脑申请到 6 位码和 secret', JSON.stringify(st.body));
  check(st.body.url?.endsWith(`/#pair=${st.body.code}`), '二维码地址指向确认页', st.body.url);
  check((await post('/api/pair/poll', { secret: st.body.secret })).body.status === 'pending', '确认前取结果：等待中');
  const info = await fetch(`${B}/api/pair/info?code=${st.body.code}`, { headers: { authorization: `Bearer ${admin}` } }).then((r) => r.json());
  check(info.hostname === 'Office-PC.local' && info.os === 'Windows 11' && !info.secret, '手机能看到电脑信息（不含 secret）', JSON.stringify(info));
  check((await get(`/api/pair/info?code=${st.body.code}`)).status === 401, '没登录不能看配对信息');
  const cf = await post('/api/pair/confirm', { code: st.body.code, machineName: '公司台式机' }, admin);
  check(cf.status === 200 && cf.body.machineId === 'office-pc', '手机确认，电脑 id 按主机名起', JSON.stringify(cf.body));
  const got = await post('/api/pair/poll', { secret: st.body.secret });
  check(got.body.status === 'approved' && got.body.agentToken?.startsWith('et_') && got.body.relayUrl === `ws://127.0.0.1:${port}/ws` && got.body.machineName === '公司台式机' && got.body.username === 'admin', '电脑取到专属令牌（不是共享令牌）', JSON.stringify(got.body));
  check((await post('/api/pair/poll', { secret: st.body.secret })).body.status === 'expired', '令牌只能取一次');
  check((await post('/api/pair/poll', { secret: 'x'.repeat(32) })).body.status === 'expired', '猜 secret 取不到');
  const pc = await agentConnect(got.body.agentToken, { machine: { id: 'office-pc', name: '公司台式机' } });
  check(pc.readyState === WebSocket.OPEN, '用配对得到的令牌能接入');

  // 拒绝
  const st2 = await post('/api/pair/start', { hostname: 'evil' });
  await post('/api/pair/reject', { code: st2.body.code }, admin);
  check((await post('/api/pair/poll', { secret: st2.body.secret })).body.status === 'rejected', '手机拒绝后电脑拿到“被拒绝”');
  check((await post('/api/pair/confirm', { code: st2.body.code }, admin)).status === 404, '拒绝过的码不能再确认');

  // 同名电脑：避开已有 id
  const st3 = await post('/api/pair/start', { hostname: 'office-pc' });
  const cf3 = await post('/api/pair/confirm', { code: st3.body.code }, admin);
  check(cf3.body.machineId === 'office-pc-2', '同名电脑自动换个 id', JSON.stringify(cf3.body));
  // 重装后沿用旧 id（本账号令牌登记过的）
  const st4 = await post('/api/pair/start', { hostname: 'whatever', machineId: 'office-pc' });
  const cf4 = await post('/api/pair/confirm', { code: st4.body.code }, admin);
  check(cf4.body.machineId === 'office-pc', '重装后沿用原来的电脑 id', JSON.stringify(cf4.body));
  await sleep(300);
  check(pc.readyState !== WebSocket.OPEN, '沿用 id 换了令牌：旧令牌的连接被断开');

  // ---------- 2. 安装码 ----------
  const inv = await post('/api/pair/invite', {}, admin);
  check(/^[A-Z2-9]{10}$/.test(inv.body.code) && inv.body.mac.includes(`/i/${inv.body.code}.sh`) && inv.body.win.includes(`/i/${inv.body.code}.ps1`), '手机生成安装码和两条命令', JSON.stringify(inv.body));
  const rd = await post('/api/pair/redeem', { code: inv.body.code.toLowerCase(), hostname: 'mac-mini', machineName: 'Mac mini' });
  check(rd.status === 200 && rd.body.agentToken?.startsWith('et_') && rd.body.machineId === 'mac-mini', '电脑兑换安装码拿到令牌（不分大小写）', JSON.stringify(rd.body));
  check((await post('/api/pair/redeem', { code: inv.body.code, hostname: 'x' })).status === 404, '安装码只能用一次');
  check((await post('/api/pair/invite', {})).status === 401, '没登录不能生成安装码');

  // ---------- 3. 账号密码 ----------
  check((await post('/api/pair/login', { username: 'admin', password: 'wrong', hostname: 'x' })).status === 401, '密码错不给令牌');
  const lg = await post('/api/pair/login', { username: 'admin', password: 'pw123456', hostname: 'laptop', machineName: '笔记本' });
  check(lg.status === 200 && lg.body.agentToken?.startsWith('et_') && lg.body.machineId === 'laptop', '账号密码配对拿到令牌', JSON.stringify(lg.body));

  // ---------- 4. 账号隔离 ----------
  const invite = (await post('/api/admin/invites', {}, admin)).body.token;
  const su = await post('/api/signup', { invite, username: 'friend', password: 'friend-pw-1' });
  const friend = su.body.token;
  check(!!friend, '朋友用邀请注册');
  const fst = await post('/api/pair/start', { hostname: 'friend-pc' });
  await post('/api/pair/confirm', { code: fst.body.code }, friend);
  const fgot = await post('/api/pair/poll', { secret: fst.body.secret });
  check(fgot.body.username === 'friend', '朋友的电脑配到朋友的账号');
  const fpc = await agentConnect(fgot.body.agentToken, { machine: { id: 'friend-pc', name: '朋友电脑' } });
  const mac = await agentConnect(rd.body.agentToken, { machine: { id: 'mac-mini', name: 'Mac mini' } });
  const aState = await clientState(admin);
  const fState = await clientState(friend);
  const ids = (s) => (s?.machines ?? []).map((m) => m.id).sort().join(',');
  check(!ids(aState).includes('friend-pc') && ids(aState).includes('mac-mini'), '管理员看不到朋友的电脑', ids(aState));
  check(ids(fState) === 'friend-pc', '朋友只看到自己的电脑', ids(fState));
  const fm = await fetch(`${B}/api/machines`, { headers: { authorization: `Bearer ${friend}` } }).then((r) => r.json());
  check(JSON.stringify(fm).includes('friend-pc') && !JSON.stringify(fm).includes('mac-mini'), '朋友的电脑令牌列表里没有管理员的电脑');
  check((await post('/api/pair/confirm', { code: '000000' }, friend)).status === 404, '朋友确认不了不存在的码');
  // 朋友不能用管理员的配对码（码只给 hostname 之类，确认后令牌落在确认人自己的账号）
  const xst = await post('/api/pair/start', { hostname: 'shared' });
  await post('/api/pair/confirm', { code: xst.body.code }, friend);
  check((await post('/api/pair/poll', { secret: xst.body.secret })).body.username === 'friend', '谁确认，电脑就进谁的账号');
  fpc.close();

  // ---------- 5. 下载 ----------
  const lj = await get('/releases/agent/latest.json');
  check(lj.status === 200 && JSON.parse(lj.text).version === '1.0.1', '更新清单能下载（不用登录）');
  check((await get('/releases/agent/errand-agent-1.0.1-darwin-arm64.tgz')).text === 'abc', '更新包能下载');
  check((await get('/releases/agent/..%2Fsecret.txt')).status === 404 && (await get('/releases/agent/%2E%2E%2F%2E%2E%2Fsecret.txt')).status === 404, '路径穿越 404');
  const dm = await get('/download/mac');
  check(dm.status === 302 && dm.headers.get('location') === '/releases/app/Errand-1.0.1-arm64.dmg', '/download/mac 跳到最新 dmg', dm.headers.get('location'));
  check((await get('/download/win')).headers.get('location') === '/releases/app/Errand-Setup-1.0.1-x64.exe', '/download/win 跳到最新 exe');
  const sh = await get(`/i/${'ABCDEFGHJK'}.sh`);
  check(sh.status === 200 && sh.text.includes("CODE='ABCDEFGHJK'") && sh.text.includes(`BASE='http://127.0.0.1:${port}'`), '一行命令脚本带上安装码和服务器地址');
  check((await get(`/i/ABCDEFGHJK.ps1`)).text.includes("$Code = 'ABCDEFGHJK'"), 'Windows 脚本');
  check((await get(`/i/abc'def.sh`)).status === 404, '安装码格式不对 404');

  // ---------- 6. 安装包版自动更新 ----------
  const app = await agentConnect(lg.body.agentToken, { machine: { id: 'laptop', name: '笔记本' }, managed: 'app', version: { commit: 'a'.repeat(40), dirty: false, pkg: '1.0.0', latest: '1.0.1', originMain: 'b'.repeat(40), ahead: 0, behind: 1, fetchedAt: Date.now() } });
  let upd;
  for (let i = 0; i < 60 && !upd; i++) { upd = app.msgs.find((m) => m.t === 'self_update'); await sleep(100); }
  check(!!upd, '安装包版落后：relay 自动发一键更新', log.slice(-800));
  const s2 = await clientState(admin);
  const lap = s2.machines.find((m) => m.id === 'laptop');
  check(lap?.version?.pkg === '1.0.0' && lap?.version?.latest === '1.0.1' && lap?.managed === 'app', '网页看到安装包版版本号', JSON.stringify(lap?.version));
  // git 版电脑不受安装包版的“最新”影响
  const gitpc = await agentConnect('agtok-123456', { machine: { id: 'gitpc', name: 'git电脑' }, managed: 'launchd', version: { commit: 'f'.repeat(40), dirty: false, branch: 'main', originMain: 'f'.repeat(40), ahead: 0, behind: 0, fetchedAt: Date.now() } });
  await sleep(1000);
  check(!gitpc.msgs.some((m) => m.t === 'self_update'), 'git 版电脑（旧共享令牌）照常接入、不被误判落后');
  const s3 = await clientState(admin);
  check(s3.machines.find((m) => m.id === 'gitpc')?.outdated === false, 'git 版电脑不算落后');
  app.close(); mac.close(); gitpc.close();
} catch (err) {
  bad++;
  console.log('✘ 异常', err, log.slice(-1500));
} finally {
  try { process.kill(-relay.pid, 'SIGKILL'); } catch {} // 整个进程组（npx 里面的 node 也杀掉）
  fs.rmSync(data, { recursive: true, force: true });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
