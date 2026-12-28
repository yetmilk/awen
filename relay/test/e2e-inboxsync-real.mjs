import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：临时 relay + 真的电脑端 + 真模型，不替 Awen 说话（页面脚本 ui-inboxsync.mjs 是代说的，这份补真的）。
// 照 12-23 对不上的三条走：压缩包先读不了（带密码）、你在聊天里说了密码后读完；聊天里直接说“转给 #N”；记成待办的又转成事项。每条都看状态、事项编号，点一下到事项。
// 用法（仓库根目录，本机登录过 Claude Code）：node relay/test/e2e-inboxsync-real.mjs relay
// 数据都在临时目录，不碰本机正在跑的电脑端。结果：out/inboxsync-real.json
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ibsync-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ibsync-agent-'));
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
execFileSync('sh', ['-c', 'cd chat && zip -q -P 2580 ../../chat.zip 群聊.txt && cd .. && rm -r chat && true && git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init'], { cwd: proj });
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


  const snap = (x) => ({ id: x.id, status: x.status, task: x.task && { no: x.task.no, title: x.task.title, state: x.task.state, own: x.task.own, result: x.task.result }, decide: x.decide?.text, outcomes: x.outcomes.map((o) => `${o.kind}${o.auto ? '(系统)' : ''}${o.refNo ? ` #${o.refNo}` : ''}：${o.text}`) });
  const settled = async (id) => { const x = await item(id); return x.outcomes.some((o) => o.by === 'awen') && !['wait', 'run', 'nod'].includes(x.status) ? x : undefined; };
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

    const see = async (id, name, width = 390, height = 844) => {
      await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
      await ev(`location.hash = '#/inbox/${id}'; 1`); await cmd('Page.reload'); await sleep(3000); await shot(`out/ibsync-real-${name}.png`);
    };
    /** 点一下，到了哪个事项 */
    const jump = async (id, name) => {
      const t = (await item(id)).task;
      await ev(`document.querySelector('.id-k')?.click(); 1`); await sleep(1500);
      const at = await ev('location.hash');
      check(!!t && at === `#/t/${t.id}`, `${name}：点一下到了 #${t?.no}「${t?.title}」`, at);
    };

    // 1. 压缩包读不了 → 你在聊天里说了密码 → 读完
    const zipB64 = fs.readFileSync(path.join(agentData, 'chat.zip')).toString('base64');
    const a = await share('产品群的聊天记录，看看定了哪几件事', [{ name: 'chat.zip', mime: 'application/zip', data: zipB64 }]);
    await waitFor(() => settled(a), '第 1 条她看完了', 600_000); await waitFor(async () => { const x = await item(a); return x.status !== 'doing' || (x.task && x.task.state !== '在办'); }, '第 1 条头一回有结论（读不了，等你给密码）', 600_000); await quiet(15_000);
    evidence.zipBefore = snap(await item(a)); console.log('  读不了时：', JSON.stringify(evidence.zipBefore));
    check(evidence.zipBefore.status !== 'done', '没密码读不了：不算办好', evidence.zipBefore.status); await see(a, 'zip-before');
    say('刚才那个压缩包的密码是 2580，再读一遍，告诉我定了哪几件事');
    await waitFor(async () => (await item(a)).status === 'done', '第 1 条读完后自己变成办好', 900_000); await quiet(15_000);
    evidence.zipAfter = snap(await item(a)); console.log('  读完后：', JSON.stringify(evidence.zipAfter));
    check(evidence.zipAfter.status === 'done' && !evidence.zipAfter.decide, '“读不了”没了，写着办好', JSON.stringify(evidence.zipAfter));
    check(supMsgs().some((m) => /首页|导出|价格/.test(m.text + (m.detail ?? ''))), '聊天里真说出了内容'); await see(a, 'zip-after');
    if (evidence.zipAfter.task) await jump(a, '压缩包');

    // 2. 聊天里直接说转给已有事项（不从收件箱点进去）
    say('在「官网改版」项目开个事项：写一份首页文案草稿 copy.md，先写标题，写完停下等我补充，不要提交');
    await waitFor(() => tasksNow().some((t) => /文案|首页/.test(t.title) && t.status !== 'closed' && !t.fromInbox?.length), '有一件早就有的事项'); await quiet();
    const old = tasksNow().find((t) => /文案|首页/.test(t.title) && t.status !== 'closed' && !t.fromInbox?.length);
    const b = await share('小林：首页标题里要带上“十周年”三个字。（这条先放收件箱里别动、别转，等我想好怎么弄再说）');
    await waitFor(() => settled(b), '第 2 条她看完了', 300_000); await quiet();
    evidence.handedBefore = snap(await item(b)); console.log('  转之前：', JSON.stringify(evidence.handedBefore));
    check(!evidence.handedBefore.task && evidence.handedBefore.status !== 'done', '转之前：还没转给谁');
    const seq0 = Math.max(0, ...allEv().map((e) => e.seq ?? 0));
    say(`小林说标题带“十周年”的那条，转给 #${old.no}`);
    await waitFor(async () => { const x = await item(b); return x.status === 'done' && x.task?.id === old.id; }, '第 2 条转过去就结、指着那个事项', 300_000); await quiet(15_000);
    evidence.handed = snap(await item(b)); console.log('  转之后：', JSON.stringify(evidence.handed));
    check(evidence.handed.task?.no === old.no && !evidence.handed.task.own, `挂着已有的 #${old.no}`); await see(b, 'handed'); await jump(b, '转给已有事项');

    // 3. 记成待办 → 转成事项 → 做完
    const c = await share('记个待办：官网改版项目里加一个 CHANGELOG.md，写一行“十周年改版”。先别开事项');
    await waitFor(async () => (await item(c)).outcomes.some((o) => o.kind === 'todo'), '第 3 条记成了待办', 300_000); await quiet();
    evidence.todo = snap(await item(c)); console.log('  待办：', JSON.stringify(evidence.todo));
    const td = [...(await item(c)).outcomes].reverse().find((o) => o.kind === 'todo').ref;
    await call({ t: 'todo', op: 'convert', id: td, text: '开个新事项办，只在本地做完就行，不用提交，也不用跑测试', project: '官网改版' });
    await waitFor(async () => (await item(c)).task?.own, '待办转成的事项挂到了那条上', 300_000);
    evidence.todoTask = snap(await item(c)); console.log('  转成事项：', JSON.stringify(evidence.todoTask)); await see(c, 'todo-task');
    await waitFor(async () => (await item(c)).status === 'done', '第 3 条跟着事项自己结了', 900_000); await quiet();
    evidence.todoDone = snap(await item(c)); console.log('  做完：', JSON.stringify(evidence.todoDone));
    check(evidence.todoDone.task?.state === '做完了', '事项写着做完了', JSON.stringify(evidence.todoDone.task)); await see(c, 'todo-done'); await jump(c, '待办转事项');
    await see(c, 'desk', 1280, 800);
    evidence.handedMsg = supMsgs().filter((m) => m.seq > seq0).slice(0, 2).map((m) => m.text);
    evidence.origin = log.split('\n').filter((l) => l.includes('[inbox]'));
    evidence.models = [...new Set(log.match(/user \S+@/g) ?? [])];
  } finally { chrome.kill(); await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} }
} catch (err) { bad++; console.log('✘', err.stack ?? err.message); }
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/inboxsync-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/inboxsync-real-relay.log', log);
fs.writeFileSync('out/inboxsync-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/inboxsync-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
