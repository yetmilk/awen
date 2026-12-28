import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：临时 relay + 真的电脑端 + 真模型，不替 Awen 说话。
// 手机分享一个聊天记录压缩包（里面一件对得上已有事项、一件是新事）→ 只读查询直接读出来 → 她自己分：旧的转过去、新的开事项
// → 结果回聊天、带收件箱卡片 → 收件箱那条在新事项做完之前是“还在办”，做完才是“办好”。
// 用法（仓库根目录，本机登录过 Claude Code）：node relay/test/e2e-filetriage-real.mjs relay
// 数据都在临时目录，不碰本机正在跑的电脑端。结果：out/filetriage-real.json
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-triage-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-triage-agent-'));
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
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, 'README.md'), '# 官网改版\n');
execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm init'], { cwd: proj });
const zip = path.join(agentData, '群聊记录.zip');
execFileSync('/usr/bin/python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w")\nz.writestr("群聊记录/群聊.txt",sys.argv[2])', zip,
  '「官网改版」产品群\n小林：首页标题要带上“十周年”三个字，小明你那边首页文案记得加\n小周：另外官网仓库里还缺一个 CHANGELOG.md，写一行“十周年改版”就行，本地写好不用提交\n小林：对，就这两件，别的先不动\n']);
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
  throw new Error(what + '：等超时了');
};
const tasksNow = () => lastOf('tasks', 'tasks')?.tasks ?? [];
try {
  for (let i = 0; i < 120 && !/电脑已连接/.test(log); i++) await sleep(500);
  check(/电脑已连接/.test(log), '真的电脑端连上了 relay', alog.slice(-800));
  await sleep(4000);

  const item = async (id) => (await lastList()).find((x) => x.id === id);
  const supMsgs = () => allEv().filter((e) => e.kind === 'sup_msg');

  const quiet = async (ms = 8000) => { let n = -1, t = Date.now(); while (Date.now() - t < ms) { const k = allEv().length; if (k !== n) { n = k; t = Date.now(); } await sleep(500); } };
  web.send(JSON.stringify({ t: 'sup_presence', present: true }));

  // 先有一件对得上的事项
  web.send(JSON.stringify({ t: 'sup_send', text: '在「官网改版」项目开个事项：写首页文案草稿 copy.md：先把仓库读一遍，再写 8 个备选标题，每个配 100 字说明和适用场景，逐个自查措辞，不要提交' }));
  await waitFor(() => tasksNow().some((t) => /文案|首页/.test(t.title)), '已有一件首页文案的事项');
  // 不等它做完：停在“等你看一眼”的事项只有用户本人能答，Awen 转不进去（会给按钮）
  const old = tasksNow().find((t) => /文案|首页/.test(t.title));

  // 手机分享：先传文件，再投进收件箱，不写要干什么
  const up = await (await fetch(`${base}/api/inbox/blob?name=${encodeURIComponent('群聊记录.zip')}`, { method: 'POST', headers: { ...auth, 'content-type': 'application/zip' }, body: fs.readFileSync(zip) })).json();
  const id = (await (await fetch(`${base}/api/inbox`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ blobs: [up.id ?? up.blob], via: 'share', source: '微信' }) })).json()).id;
  // 系统记的（handed），或她自己合成一句写的“转给了 #1”
  const toOld = (o) => (o.handed && o.refNo === old.no) || (o.by === 'awen' && new RegExp(`转给了?.{0,6}(#${old.no}\\b|${old.title})`).test(o.text));
  const seen = [];
  const mine = () => tasksNow().filter((t) => t.id !== old.id && (t.fromInbox?.includes(id) || t.fromQuick));
  const watch = async () => {
    const x = await item(id), open = mine().some((t) => t.status !== 'closed');
    const k = `${x.status}${open ? '+新事项没做完' : ''}`;
    if (seen.at(-1) !== k) { seen.push(k); console.log('  状态：', k, '|', x.outcomes.at(-1)?.text?.slice(0, 80) ?? ''); }
    return x;
  };
  await waitFor(async () => { await watch(); return mine().length > 0; }, '新的事开了事项', 150_000);
  await waitFor(async () => (await watch()).outcomes.some(toOld), '对得上的转给了已有事项', 300_000);
  // 留着没合并的改动，系统照规矩请用户看一眼：像用户那样点“验收通过”
  const pass = async (find) => {
    const t = find();
    if (t && t.status !== 'closed' && /等你看一眼再关|等你验收/.test(t.statusText ?? '') && !pass.did?.has(t.id)) { (pass.did ??= new Set()).add(t.id); console.log('  点了验收通过：', t.title); web.send(JSON.stringify({ t: 'send', sessionId: t.sessionIds[0], text: '验收通过' })); }
  };
  await waitFor(async () => { await pass(() => mine()[0]); const x = await watch(); return x.status === 'done' && mine().every((t) => t.status === 'closed'); }, '新事项做完，收件箱那条办好', 420_000);
  await waitFor(() => supMsgs().some((m) => m.inboxCards?.some((c) => c.id === id)), '结果消息带着收件箱卡片', 240_000);
  await quiet();
  const x = await watch();
  const quicks = wmsgs.filter((m) => m.t === 'session' && m.session?.quick).map((m) => m.session.quick);
  evidence.result = { seen, item: x, tasks: tasksNow().map(({ no, title, status, fromQuick, fromInbox }) => ({ no, title, status, fromQuick, fromInbox })), msgs: supMsgs().map((m) => ({ text: m.text, cards: m.inboxCards, tasks: m.taskCards })), quick: quicks.at(-1) };
  // tasked 且没有 back.was：查到以后她自己拿它开的事项；被拦、查不完自动转的有 was
  check(quicks.length > 0 && (quicks.at(-1).state === 'done' || (quicks.at(-1).state === 'tasked' && quicks.at(-1).answer && !quicks.at(-1).back?.was)), '只读查询直接读出了压缩包，没被拦、没转成事项', JSON.stringify(quicks.at(-1)));
  check(!seen.includes('done+新事项没做完'), '新事项没做完时不显示办好', seen.join(' → '));
  check(x.outcomes.some(toOld), '去向写明转给了已有事项', JSON.stringify(x.outcomes));
  check(/十周年/.test(fs.existsSync(path.join(proj, 'CHANGELOG.md')) ? fs.readFileSync(path.join(proj, 'CHANGELOG.md'), 'utf8') : execFileSync('sh', ['-c', `find "${agentData}" "${AGENT}/.local" -name CHANGELOG.md -not -path '*/node_modules/*' -exec cat {} +`]).toString()), '新事项真的办了');
  check(/十周年/.test(execFileSync('sh', ['-c', `find "${agentData}" "${AGENT}/.local" -name copy.md -not -path '*/node_modules/*' -newer '${zip}' -exec cat {} +`]).toString()), '旧事项真的收到并改了标题');
  const said = supMsgs().map((m) => m.text).join('\n');
  check(!/(?:要不要|需要)我.{0,6}(?:处理|开事项|转|办|做什么)|想让我(?:做|干)/.test(said), '没有反过来问要干什么', said.slice(0, 800));

  // 直接转来一段文字聊天记录（没有附件、不经过查询）：也直接分发
  const n0 = tasksNow().length;
  const t2 = (await (await fetch(`${base}/api/inbox`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ via: 'share', source: '微信', text: '「官网改版」产品群\n小周：官网仓库的 README 末尾补一行“联系我们：示例邮箱”，本地写好就行，不用提交' }) })).json()).id;
  await waitFor(() => tasksNow().length > n0, '文字聊天记录也直接开了事项', 180_000);
  await waitFor(async () => { await pass(() => tasksNow().find((t) => t.fromInbox?.includes(t2))); return (await item(t2)).status === 'done'; }, '做完后那条办好', 400_000);
  evidence.text = { item: await item(t2), task: tasksNow().find((t) => t.fromInbox?.includes(t2))?.title };
  check(!!evidence.text.task, '事项记着来自哪条', JSON.stringify(evidence.text));
} catch (err) {
  bad++;
  console.log('✘', err.stack ?? err.message, log.slice(-1500));
  evidence.stuck = { tasks: tasksNow().map(({ no, title, status, statusText, pending, confirm, awaiting, outcome, handoff, backToAwen }) => ({ no, title, status, statusText, pending, confirm, awaiting, outcome, handoff, backToAwen })), asks: wmsgs.filter((m) => m.t === 'asks' || m.t === 'user_asks').at(-1), items: await lastList(), msgs: allEv().filter((e) => ['sup_msg', 'quick_back'].includes(e.kind)).map((m) => ({ kind: m.kind, text: m.text ?? m.answer })) };
}
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/filetriage-real.json', JSON.stringify(evidence, null, 2));
fs.writeFileSync('out/filetriage-real-relay.log', log);
fs.writeFileSync('out/filetriage-real-agent.log', alog);
console.log(`\n${ok} 通过，${bad} 失败（证据 out/filetriage-real.json）`);
agent.kill(); relay.kill();
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(agentData, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
