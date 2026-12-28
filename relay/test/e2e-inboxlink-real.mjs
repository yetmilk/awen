import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：临时 relay + 真的电脑端 + 真模型，不替 Awen 说话。
// 分享进收件箱 → 只读查询查不完转成事项 → 结果回聊天带收件箱卡片、那条自己结；转给已有事项 → 转过去就结；专门开新事项 → 做完自动结。
// 用法（仓库根目录，本机登录过 Claude Code）：node relay/test/e2e-inboxlink-real.mjs relay
// 数据都在临时目录，不碰本机正在跑的电脑端。结果：out/inboxlink-real.json
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-iblink-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-iblink-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-inbox', AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '6000', INBOX_EXT_QUIET_MS: '8000', INBOX_TICK_MS: '1000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/version`); break; } catch { await sleep(200); } }

// 示例项目：一个普通 git 仓库，里面放着分享进来的“聊天记录”压缩包（查询只读，解压不了，会转成事项）
const proj = path.join(agentData, 'site');
fs.mkdirSync(path.join(proj, 'chat'), { recursive: true });
fs.writeFileSync(path.join(proj, 'README.md'), '# 官网改版\n');
fs.writeFileSync(path.join(proj, 'chat/群聊.txt'), '小林：首页周五前改完\n小周：导出按钮挪到右上角\n小林：价格页先不动\n');
execFileSync('sh', ['-c', 'cd chat && tar czf ../../chat.tgz 群聊.txt && cd .. && rm -r chat && git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init'], { cwd: proj });
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-inbox', machineName: 'E2E 收件箱', dataDir: path.join(agentData, 'data'), projects: [{ id: 'demo', name: '官网改版', path: proj }] }, null, 2));
// 临时用户目录里只链接模型登录要用的（和 e2e-peer-refs-real 一样），清理时只删链接
for (const f of ['Library/Keychains', '.claude/.credentials.json']) {
  const from = path.join(os.homedir(), f), to = path.join(agentData, 'home', f);
  if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
}
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(path.join(agentData, 'home'), cfg) }, stdio: ['ignore', 'pipe', 'pipe'] });
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const evidence = {};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const auth = { authorization: `Bearer ${login.token}` };
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const call = (m) => new Promise((res, rej) => {
  const reqId = `r${++rq}`;
  const t0 = wmsgs.length;
  web.send(JSON.stringify({ ...m, reqId }));
  const iv = setInterval(() => {
    const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
    if (r) { clearInterval(iv); r.ok ? res(r.data) : rej(new Error(r.error)); }
  }, 100);
});
const items = () => [...wmsgs].reverse().find((m) => m.t === 'inbox' || (m.t === 'state' && m.inbox))?.items ?? [...wmsgs].reverse().find((m) => m.t === 'state')?.inbox ?? [];
const lastList = async () => (await call({ t: 'inbox', op: 'list' })).items;
const allEv = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const rounds = () => allEv().filter((e) => e.kind === 'sup_round').length;
const lastOf = (t, k) => [...wmsgs].reverse().find((m) => m.t === t || (m.t === 'state' && m[k]));
const taskCount = () => { const m = lastOf('tasks', 'tasks'); return (m?.tasks ?? []).length; };
const waitFor = async (fn, what, ms = 300_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(1000); }
  check(false, what + '：等超时了', log.slice(-1500));
  return false;
};
const handled = (x) => x && x.outcomes?.some((o) => o.by === 'awen');
// 1x1 的红点 PNG
const png = (() => {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
})();

try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(4000);

  const share = async (text, files) => (await (await fetch(`${base}/api/inbox`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ text, via: 'share', source: '微信', ...(files ? { files } : {}) }) })).json()).id;
  const item = async (id) => (await lastList()).find((x) => x.id === id);
  const supMsgs = () => allEv().filter((e) => e.kind === 'sup_msg');
  const tasksNow = () => lastOf('tasks', 'tasks')?.tasks ?? [];
  const say = (text, inbox) => web.send(JSON.stringify({ t: 'sup_send', text, ...(inbox ? { inbox } : {}) }));
  const quiet = async (ms = 8000) => { let n = -1, t = Date.now(); while (Date.now() - t < ms) { const k = allEv().length; if (k !== n) { n = k; t = Date.now(); } await sleep(500); } };
  web.send(JSON.stringify({ t: 'sup_presence', present: true }));

  // 0. 先说一句不相干的：以前结果会错引到聊天里最近的这一句
  say('随口一句，不用办：明天下午可能下雨');
  await waitFor(() => rounds() > 0 || supMsgs().length > 0, '她先回了那句闲话');
  await quiet();

  // 1. 分享 → 只读查询 → 查不完自动转成事项 → 做完 → 结果回聊天带收件箱卡片、那条自己结
  const a = await share('「官网改版」产品群的聊天记录，用只读快速查询看看里面定了哪几件事，告诉我', [{ name: 'chat.tgz', mime: 'application/gzip', data: fs.readFileSync(path.join(agentData, 'chat.tgz')).toString('base64') }]);
  await waitFor(async () => (await item(a)).outcomes.length > 0, '第 1 条有去向');
  await waitFor(async () => (await item(a)).status === 'done', '第 1 条自己结了', 600_000);
  await waitFor(async () => supMsgs().some((m) => m.inboxCards?.some((c) => c.id === a) && /首页|导出|价格/.test(m.text)), '结果消息带着收件箱卡片', 300_000);
  await quiet();
  evidence.query = { item: await item(a), msgs: supMsgs().filter((m) => m.inboxCards?.length || m.quick), tasks: tasksNow().map(({ no, title, status, fromQuick, fromInbox }) => ({ no, title, status, fromQuick, fromInbox })) };
  check(evidence.query.item.status === 'done', '第 1 条：办好', JSON.stringify(evidence.query.item));
  const cited = supMsgs().filter((m) => m.inboxCards?.some((c) => c.id === a));
  check(cited.length > 0 && cited.every((m) => !m.replyTo), '引用的是收件箱那条，没有引聊天里的话', JSON.stringify(cited.map((m) => m.replyTo)));
  check(evidence.query.tasks.some((t) => t.fromQuick && t.fromInbox?.includes(a)), '只读查询自动转成了事项，记着来源', JSON.stringify(evidence.query.tasks));
  console.log('  去向：', evidence.query.item.outcomes.map((o) => `${o.kind}${o.auto ? '(系统)' : ''}：${o.text}`).join(' / '));

  // 2. 转给早就有的事项
  say('在「官网改版」项目开个事项：写一份首页文案草稿 copy.md，先写标题，写完停下等我补充，不要提交');
  await waitFor(() => tasksNow().some((t) => /文案|首页/.test(t.title) && t.status !== 'closed' && !t.fromInbox?.length), '有一件早就有的事项');
  await quiet();
  const old = tasksNow().find((t) => /文案|首页/.test(t.title) && !t.fromInbox?.length);
  const b = await share('首页标题里要带上“十周年”三个字');
  say(`这条转给 #${old.no}`, b);
  await waitFor(async () => (await item(b)).status === 'done', '第 2 条转过去就结', 240_000);
  evidence.handed = { item: await item(b), task: tasksNow().find((t) => t.id === old.id)?.status };
  check(evidence.handed.item.outcomes.some((o) => o.handed && o.refNo === old.no), '显示已转给那件事', JSON.stringify(evidence.handed.item.outcomes));
  await quiet();

  // 3. 专门开新事项，做完自动结
  const c = await share('官网改版项目里加一个 CHANGELOG.md，写一行“十周年改版”');
  say('专门开个新事项办这条，只在本地做完就行，不用提交，也不用跑测试', c);
  await waitFor(() => tasksNow().some((t) => t.fromInbox?.includes(c)), '专门开的事项记着来源');
  evidence.ownBefore = (await item(c)).status;
  await waitFor(async () => (await item(c)).status === 'done', '第 3 条跟着事项自己结了', 600_000);
  evidence.own = { item: await item(c), tasks: tasksNow().filter((t) => t.fromInbox?.includes(c)).map(({ no, title, status }) => ({ no, title, status })) };
  check(evidence.own.item.outcomes.some((o) => o.auto && o.kind === 'done'), '去向是系统自动写的', JSON.stringify(evidence.own));
  await waitFor(() => supMsgs().some((m) => m.inboxCards?.some((x) => x.id === c)), '结果消息带着那条的卡片', 200_000);
  // 4. 手机和电脑端：真浏览器打开真的聊天，点卡片到那一条
  const dport = await freePort(), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
  const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    let wsUrl;
    for (let i = 0; i < 50 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
    const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
    let cid = 0; const pend = new Map();
    cdp.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
    const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
    const ev = async (expression) => (await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    const shot = async (f) => { fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
    await cmd('Page.navigate', { url: `${base}/` }); await sleep(1000);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
    for (const [name, width, height, mobile] of [['phone', 390, 844, true], ['desk', 1280, 800, false]]) {
      await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
      await ev(`location.hash = '#/'; 1`); await cmd('Page.reload'); await sleep(3000);
      const sel = `[...document.querySelectorAll('.icc-r[data-ib-open="${a}"]')].pop()`;
      for (let i = 0; i < 40 && !(await ev(`!!${sel}`)); i++) await sleep(500);
      await ev(`${sel}?.scrollIntoView({ block: 'center' }); 1`); await sleep(500);
      await shot(`out/iblink-real-${name}-chat.png`);
      await ev(`${sel}?.click(); 1`); await sleep(1500);
      const at = await ev(`location.hash + ' ' + (document.querySelector('.tr') ? '有详情' : '')`);
      check(at?.includes(a) && at.includes('有详情'), `${name === 'phone' ? '手机' : '电脑端'}点卡片到了那条收件箱`, at);
      await shot(`out/iblink-real-${name}-item.png`);
    }
  } finally { chrome.kill(); await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} }
  evidence.msgs = supMsgs().map((m) => ({ title: m.title, cards: m.inboxCards, result: m.result, q: m.quick?.state }));
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/inboxlink-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/inboxlink-real-relay.log', log);
fs.writeFileSync('out/inboxlink-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/inboxlink-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
