// 端到端：电脑端 App 第 1 步“我有邀请链接”——凭邀请注册并顺手接上这台电脑（POST /api/pair/signup）。
// - 邀请有效 → 建账号 + 发电脑令牌，令牌能接入；新账号能用密码登录
// - 同一个邀请不能再用；乱填的邀请 400；用户名 / 密码不合规照 /api/signup 报错
// - 申请使用开关（GET /api/apply）电脑端也能读
// 用法（在仓库根目录）：node relay/test/e2e-pair-signup.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pairsu-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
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
const get = async (p) => { const r = await fetch(B + p); return { status: r.status, body: await r.json().catch(() => null) }; };

try {
  const admin = (await post('/api/login', { username: 'admin', password: 'pw123456' })).body.token;
  check(!!admin, '管理员登录');
  const invite = (await post('/api/admin/invites', {}, admin)).body.token;
  check((await get(`/api/invite?token=${encodeURIComponent(invite)}`)).status === 200, '邀请有效');

  const weak = await post('/api/pair/signup', { invite, username: 'newbie', password: '1', hostname: 'newbie-mac' });
  check(weak.status === 400 && /密码/.test(weak.body?.error), '密码太短照常报错', JSON.stringify(weak.body));
  check((await get(`/api/invite?token=${encodeURIComponent(invite)}`)).status === 200, '报错后邀请没被用掉');

  const su = await post('/api/pair/signup', { invite, username: 'newbie', password: 'newbie-pw-1', hostname: 'newbie-mac', machineName: '小新的 Mac', timezone: 'Asia/Shanghai' });
  check(su.status === 200 && su.body.status === 'approved' && su.body.agentToken?.startsWith('et_') && su.body.username === 'newbie' && su.body.machineName === '小新的 Mac' && /^ws:/.test(su.body.relayUrl), '注册 + 接上电脑一次办完', JSON.stringify(su.body));

  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=${encodeURIComponent(su.body.agentToken)}`);
  const opened = await Promise.race([new Promise((r) => (a.onopen = () => r(true))), new Promise((r) => (a.onclose = () => r(false))), sleep(3000).then(() => false)]);
  check(opened, '拿到的电脑令牌能接入');
  a.close();

  const lg = await post('/api/login', { username: 'newbie', password: 'newbie-pw-1' });
  check(lg.status === 200 && lg.body.account?.username === 'newbie', '新账号能用密码登录（手机上用）');

  const again = await post('/api/pair/signup', { invite, username: 'newbie2', password: 'newbie-pw-1', hostname: 'x' });
  check(again.status === 400 && /邀请/.test(again.body?.error), '同一个邀请不能再用', JSON.stringify(again.body));
  const junk = await post('/api/pair/signup', { invite: 'nope', username: 'newbie3', password: 'newbie-pw-1', hostname: 'x' });
  check(junk.status === 400, '乱填的邀请被拒');

  const ap = await get('/api/apply');
  check(ap.status === 200 && typeof ap.body?.open === 'boolean', '申请使用开关能读', JSON.stringify(ap.body));
} catch (err) {
  bad++;
  console.log('✘ 异常', err);
} finally {
  try { process.kill(-relay.pid, 'SIGKILL'); } catch {}
}
if (bad) console.log(log.slice(-3000));
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
