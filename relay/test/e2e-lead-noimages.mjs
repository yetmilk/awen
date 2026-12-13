// 端到端：负责 AI 这一轮带着图片时电脑断开（12-12 事项 47513af0：下行慢，带截图的大消息把连接拖断，之后每一轮都带着同样的截图、每一轮都被断开）。
// 接上的那一轮不带图片（只带说明），能跑完；跑完一轮后新的图片照常带。
// 用法（在仓库根目录）：node relay/test/e2e-lead-noimages.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-noimg-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images'];
const DIR = 'D:/rc/agent/.local';
const files = new Map();
const chatProj = { id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true };
const projects = [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }];

async function fakeAgent() {
  const msgs = [];
  const replies = new Map();
  const uploads = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.binaryType = 'arraybuffer';
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') {
      const buf = Buffer.from(e.data);
      const len = buf.readUInt32BE(0);
      const h = JSON.parse(buf.subarray(4, 4 + len).toString());
      const u = uploads.get(h.reqId) ?? { parts: [] };
      uploads.set(h.reqId, u);
      u.parts.push(buf.subarray(4 + len));
      if (h.final) {
        const p = `${DIR}/uploads/2026-12-12/${h.name}`;
        files.set(p, Buffer.concat(u.parts));
        reply({ t: 'reply', reqId: h.reqId, ok: true, data: { path: p, kind: 'image' } });
      }
      return;
    }
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  reply({ t: 'hello', machine: { id: 'desk', name: '台式机' }, projects, running: [], features: FEATURES });
  reply({ t: 'synced' }); // 断线缓存补发完了（真电脑端也发）：relay 接着开被打断的轮次
  let rq = 0;
  return {
    ws, msgs,
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `q${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-screenshot-bytes')]);
const att = (p) => `\n\n📎 附件：\n- 图片 \`${p}\``;
let desk = await fakeAgent();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const upload = async (name, bytes) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/upload?project=desk%2Fchat&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${login.token}`, 'content-type': 'application/octet-stream' }, body: bytes });
  return r.json();
};
const isLead = (T, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T && (!trigger || m.trigger === trigger);

try {
  // 开一个事项（秘书 create_task），负责 AI 第一轮跑完
  csend({ t: 'sup_send', text: '帮我开个事项' });
  const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '秘书轮');
  const ct = await desk.call(sec.roundId, 'create_task', { title: '接入模型入口', text: '出交互稿' });
  const T = ct.data?.taskId;
  check(ct.ok && T, '开了事项', ct.error);
  desk.done(sec.roundId);
  let lead = await desk.waitFor(isLead(T), '负责 AI 第一轮');
  desk.done(lead.roundId);
  await sleep(200);

  // 1. 用户在事项里发截图：这一轮带着图片
  const up = await upload('shot.png', PNG);
  csend({ t: 'lead_send', taskId: T, text: `看看这张${att(up.path)}` });
  lead = await desk.waitFor(isLead(T, 'user'), '带图片的用户轮');
  check(lead.images?.length === 1, '第一次：带着图片', JSON.stringify(lead.imageNotes));

  // 2. 这一轮还没跑完电脑就断了（下行慢被心跳判死）
  desk.ws.close();
  await sleep(300);
  desk = await fakeAgent();
  lead = await desk.waitFor(isLead(T, 'user'), '电脑连上后接着跑的那一轮');
  check(!lead.images && lead.imageNotes?.some((n) => n.includes('先不带图片')), '接上的那一轮不带图片，只带说明', JSON.stringify({ images: lead.images?.length, notes: lead.imageNotes }));
  check(lead.prompt.includes(up.path), '图片路径还在输入里');

  // 3. 接上的这一轮又被打断（还是不带图片），再接上也不带
  desk.ws.close();
  await sleep(300);
  desk = await fakeAgent();
  lead = await desk.waitFor(isLead(T, 'user'), '第二次接上');
  check(!lead.images, '再次接上仍不带图片');
  desk.done(lead.roundId);
  await sleep(200);

  // 4. 成功跑完一轮后，新发的图片照常带
  const up2 = await upload('shot2.png', PNG);
  csend({ t: 'lead_send', taskId: T, text: `再看这张${att(up2.path)}` });
  lead = await desk.waitFor(isLead(T, 'user'), '之后的带图片轮');
  check(lead.images?.length === 1 && lead.images[0].path === up2.path, '跑完一轮后恢复带图片', JSON.stringify(lead.imageNotes));
  desk.done(lead.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
// Windows 上 npx 经 shell 起的 relay 要连子进程一起结束
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
