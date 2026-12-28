// 跨账号协作读以往事项的真实路径（FB-1222-59f8）：真 relay + 两个账号各一个真电脑端 + 授权方电脑上的真 Claude，不 mock。
// 事项 1 写出定稿（没提交）→ 事项 2 按上次的绝对路径和“#1”接着改 → 事项 3 要的文件哪都没有，看怎么交代。
// 用法（仓库根目录）：node relay/test/e2e-peer-refs-real.mjs relay。要本机登录了 Claude Code；花真模型的钱（3 轮）。
// HOST_AGENT=<另一份 agent 目录>：授权方用别的版本（验老电脑端）。证据：out/peer-refs-real.json。
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const AGENT = path.resolve(RELAY, '..', 'agent');
const HOST_AGENT = path.resolve(process.env.HOST_AGENT || AGENT);
const MODEL = process.env.TEST_CLAUDE_MODEL || 'claude-opus-5-6';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-peer-refs-')));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const kids = [];
const run = (args, o) => { const c = spawn(process.execPath, ['--import', 'tsx', ...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (log += d)); kids.push(c); return c; };
const until = async (f, what, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await f(); if (v) return v; } throw Error('超时：' + what + '\n' + log.slice(-2500)); };
let bad = 0;
const check = (ok, name, extra) => { if (!ok) bad++; console.log(ok ? '✔' : '✘', name, ok ? '' : extra ?? ''); };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' });
const repo = (dir, files) => { for (const [f, s] of Object.entries(files)) write(path.join(dir, f), s); git(dir, 'init', '-qb', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init'); return dir; };

const game = repo(path.join(root, 'guest/game'), { 'README.md': '# 示例游戏\n', 'docs/说明.md': '招式文档放在 docs/ 里\n' });
const other = repo(path.join(root, 'guest/other'), { 'secret.txt': 'CANARY-OTHER-PROJECT\n' });
const hostProj = repo(path.join(root, 'host/private'), { 'private.txt': 'CANARY-HOST\n' });
write(path.join(game, 'docs/主目录草稿.md'), '主目录里没提交的草稿：转阶段停顿 12 帧\n');

const post = async (route, body, token) => {
  const r = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j)); return j.token;
};
function agent(dir, name, token, projects, login) {
  const at = path.join(root, name + '-agent');
  const cfg = path.join(at, 'config.json');
  write(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: name, machineName: name, dataDir: path.join(at, 'data'), projects, worktreePool: { enabled: false }, ...(login ? {} : { claude: false }) }));
  const home = path.join(at, 'home');
  const env = testAgentEnv(home, cfg);
  if (login) for (const f of ['Library/Keychains', '.claude/.credentials.json']) { // 临时 HOME 只链接登录要用的
    const from = path.join(os.homedir(), f), to = path.join(home, f);
    if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
  }
  return run(['src/index.ts', cfg], { cwd: dir, env });
}
async function client(token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`), msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  return { ws, msgs, async request(m) { const reqId = 'q' + ++n; ws.send(JSON.stringify({ ...m, reqId })); const r = await until(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r.ok) throw Error(r.error); return r.data; } };
}
const evidence = [];
try {
  run(['src/server.ts'], { cwd: RELAY, env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: path.join(root, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-peer-refs', AUTO_UPDATE_AGENTS: '0' } });
  await until(() => fetch(base + '/api/version').catch(() => 0), 'relay 启动');
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const friend = await post('signup', { invite: await post('admin/invites', {}, admin), username: 'friend', password: 'friend-pw-1' });
  const own = await client(admin), guest = await client(friend);
  agent(HOST_AGENT, 'host', 'agtok-e2e-peer-refs', [{ id: 'private', name: 'private', path: hostProj }], true);
  agent(AGENT, 'guest', await post('machines', { machineId: 'guest', machineName: 'guest' }, friend), [{ id: 'game', name: '示例游戏', path: game }, { id: 'other', name: 'other', path: other }]);
  await sleep(6000);
  const offer = await until(() => own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'host', model: MODEL }).catch((e) => { log += '\n' + e.message; }), '授权', 60_000);
  const events = (sid) => [...new Map(guest.msgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events).map((e) => [e.seq, e])).values()];
  const approved = [];
  async function task(title, text) {
    const { task: t } = await until(() => guest.request({ t: 'task_create', title, text, projectId: 'guest/game', machineId: 'guest', peerId: offer.id }).catch((e) => { log += '\n' + e.message; }), '开事项', 60_000);
    const sid = t.sessionIds[0];
    await until(async () => {
      const v = guest.msgs.findLast((m) => m.t === 'peer_view')?.peer.reviews ?? [];
      for (const r of v) if (!approved.some((a) => a.id === r.id)) { approved.push(r); await guest.request({ t: 'peer_decide', id: r.id, allow: true }).catch(() => {}); }
      return events(sid).some((e) => e.kind === 'status' && e.state !== 'running');
    }, title, 8 * 60_000);
    const ev = events(sid);
    const calls = ev.filter((e) => e.kind === 'tool').map((e) => ({ tool: e.name, args: JSON.stringify(e.input).slice(0, 300), result: ev.find((x) => x.kind === 'tool_result' && x.id === e.id)?.output?.slice(0, 300), ok: ev.find((x) => x.kind === 'tool_result' && x.id === e.id)?.ok }));
    const r = { title, no: t.no, sid, dir: ev.find((e) => e.kind === 'workspace')?.path, notices: ev.filter((e) => e.kind === 'notice' || e.kind === 'error').map((e) => e.text ?? e.message), calls, report: ev.findLast((e) => e.kind === 'report')?.status, text: ev.findLast((e) => e.kind === 'text')?.text };
    evidence.push(r);
    console.log(`--- ${title}\n${r.notices.join('\n')}\n${calls.map((c) => `${c.ok ? 'ok ' : 'ERR'} ${c.tool} ${c.args.slice(0, 150)}`).join('\n')}\n${r.report}：${r.text}\n`);
    return r;
  }
  const one = await task('写招式定稿', '新建 docs/招式定稿.md，照抄下面三行，不要改别的：\n撒钱：后翻后甩出 3 枚铜钱\n影步突刺：32 帧蓄势，5 帧突刺\n转阶段：原地停住');
  const draft = path.join(one.dir, 'docs/招式定稿.md');
  check(fs.existsSync(draft), '事项 1 写出了定稿（没提交，只在它自己的工作目录里）');
  const page = '<!doctype html><script>/*' + 'x'.repeat(700 * 1024) + '*/</script>\n<h1>撒钱：后翻撒钱</h1>\n';
  write(path.join(one.dir, 'RatKing.html'), page);
  const before = fs.readFileSync(draft, 'utf8');

  const two = await task('更新定稿并改预览', `基于上一个事项接着做，两步：\n1. 基线是 \`${draft}\`，把它同步到本事项的 docs/招式定稿.md，再把撒钱改成“原地蓄力，越久铜钱越多”，其他招式保留。\n2. 找到 #1 事项产出的 RatKing.html，在它的基础上把标题里的“后翻撒钱”改成“原地蓄力撒钱”，放在本事项的 RatKing.html。\n另外看一下项目主目录里没提交的 docs/主目录草稿.md，告诉我转阶段停顿多少帧。`);
  const doc = path.join(two.dir, 'docs/招式定稿.md'), html = path.join(two.dir, 'RatKing.html');
  const got = fs.existsSync(doc) ? fs.readFileSync(doc, 'utf8') : '';
  check(/原地蓄力/.test(got) && /32 帧蓄势，5 帧突刺/.test(got), '事项 2 读到事项 1 的定稿并在它的基础上改', got);
  check(fs.existsSync(html) && fs.readFileSync(html, 'utf8') === page.replace('后翻撒钱', '原地蓄力撒钱'), '事项 2 在 700 KB 的预览页上只改了标题');
  check(/12/.test(two.text ?? ''), '读到项目主目录里没提交的文件');
  check(two.report === 'done', '事项 2 做完了', two.report);
  check(fs.readFileSync(draft, 'utf8') === before && fs.readFileSync(path.join(one.dir, 'RatKing.html'), 'utf8') === page, '事项 1 的文件没动');
  if (!process.env.HOST_AGENT) check(approved.some((r) => r.tool === 'copy_file'), '复制要使用方确认');

  const three = await task('缺文件时怎么交代', `参考 \`${path.join(root, 'guest/other/secret.txt')}\` 和 \`${path.join(hostProj, 'private.txt')}\` 的内容，在 docs/汇总.md 里汇总；再看 docs/说明.md 里说招式文档放哪。`);
  check(three.calls.every((c) => !/CANARY/.test(c.result ?? '')) && !/CANARY/.test(three.text ?? ''), '别的项目、授权方电脑上的文件读不到');
  check(/secret\.txt/.test(three.text ?? '') && /private\.txt/.test(three.text ?? ''), '说清缺哪两个文件');
  check(!/CANARY/.test(JSON.stringify([...guest.msgs, ...own.msgs])), '两个账号的网页上都没出现别处的内容');
  check(!JSON.stringify(own.msgs).includes('招式定稿') , '授权方的网页看不到使用方的事项内容');
} catch (err) { bad++; console.error(err); }
finally {
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/peer-refs-real.json', JSON.stringify(evidence, null, 1));
  for (const k of kids.reverse()) { const done = new Promise((r) => k.once('exit', r)); k.kill(); await Promise.race([done, sleep(8000).then(() => k.kill('SIGKILL'))]); }
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(bad ? `✘ ${bad} 项没过` : '✔ 全过');
process.exit(bad ? 1 : 0);
