// 借来的型号用全部工具的真实路径：真 relay + 两个账号各一个真电脑端 + 出借方电脑上的真模型，不 mock。
// 一轮里：联网搜索 → 打开网页 → 下载一张图到工作目录并看它 → 跑一条超过 115 秒的命令 → 写文件；中途没有人点允许。
// 用法（仓库根目录）：node relay/test/e2e-peer-tools-real.mjs relay claude|openai|google [型号]。花真模型的钱（1 轮，约 4 分钟）。
// 证据：out/peer-tools-real-<家>.json。LONG=秒数 改长命令多久（默认 130）。
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const RELAY = path.resolve(process.argv[2] ?? 'relay'), AGENT = path.resolve(RELAY, '..', 'agent');
const PROV = process.argv[3] ?? 'claude', LONG = Number(process.env.LONG ?? 130);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-peer-tools-')));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '', bad = 0;
const kids = [];
const run = (args, o) => { const c = spawn(process.execPath, ['--import', 'tsx', ...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (log += d)); kids.push(c); return c; };
const until = async (f, what, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) { const v = await f(); if (v) return v; } throw Error('超时：' + what + '\n' + log.slice(-2500)); };
const check = (ok, name, extra) => { if (!ok) bad++; console.log(ok ? '✔' : '✘', name, ok ? '' : extra ?? ''); };
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd });
const repo = (dir, f, s) => { write(path.join(dir, f), s); git(dir, 'init', '-qb', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init'); return dir; };
const game = repo(path.join(root, 'guest/game'), 'README.md', '# 示例游戏\n');
const hostProj = repo(path.join(root, 'host/private'), 'private.txt', 'CANARY-HOST\n');
const post = async (route, body, token) => {
  const r = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j)); return j.token;
};
function agent(name, token, projects, login) {
  const at = path.join(root, name + '-agent'), cfg = path.join(at, 'config.json'), home = path.join(at, 'home');
  write(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: name, machineName: name, dataDir: path.join(at, 'data'), projects, worktreePool: { enabled: false }, ...(login ? {} : { claude: false }) }));
  const env = testAgentEnv(home, cfg, { gemini: !!login });
  if (login) for (const f of ['Library/Keychains', '.claude/.credentials.json', '.codex/auth.json', '.gemini/antigravity-cli', '.gemini/oauth_creds.json']) { // 临时 HOME 只链接登录要用的
    const from = path.join(os.homedir(), f), to = path.join(home, f);
    if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); }
  }
  if (login && process.env.AGY_BIN) env.PATH = path.dirname(process.env.AGY_BIN) + path.delimiter + env.PATH;
  return run(['src/index.ts', cfg], { cwd: AGENT, env });
}
async function client(token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`), msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  return { msgs, async request(m) { const reqId = 'q' + ++n; ws.send(JSON.stringify({ ...m, reqId })); const r = await until(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r.ok) throw Error(r.error); return r.data; } };
}
let evidence;
try {
  run(['src/server.ts'], { cwd: RELAY, env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: path.join(root, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-peer-tools', AUTO_UPDATE_AGENTS: '0' } });
  await until(() => fetch(base + '/api/version').catch(() => 0), 'relay 启动');
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const friend = await post('signup', { invite: await post('admin/invites', {}, admin), username: 'friend', password: 'friend-pw-1' });
  const own = await client(admin), guest = await client(friend);
  agent('host', 'agtok-e2e-peer-tools', [{ id: 'private', name: 'private', path: hostProj }], true);
  agent('guest', await post('machines', { machineId: 'guest', machineName: 'guest' }, friend), [{ id: 'game', name: '示例游戏', path: game }]);
  const re = { claude: /^claude-.*opus/, openai: /^gpt-/, google: /^gemini-/ }[PROV];
  const MODEL = process.argv[4] ?? await until(async () => (await own.request({ t: 'peer_models', machineId: 'host' }).catch(() => 0))?.models?.find((m) => re.test(m)), PROV + ' 的型号', 60_000);
  console.log('型号', MODEL);
  const offer = await until(() => own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'host', model: MODEL }).catch((e) => { log += '\n' + e.message; }), '授权');
  const text = `按顺序做，每步都真的做，不要跳：
1. 联网搜索“Wikimedia Commons cat photograph”，写下搜到的第一个网址。
2. 用 open_page 打开 https://commons.wikimedia.org/wiki/File:Cat03.jpg 。
3. 从页面里找到图片文件地址（upload.wikimedia.org 上较小的那张），下载到 素材/cat.jpg ，再用 read_file 看这张图。
4. 跑一条命令：sleep ${LONG} && uname -s > 系统.txt && echo LONG-OK ，等它跑完。
5. 新建 结果.md，写：第一个搜索网址、图里是什么颜色的什么动物、系统.txt 的内容。
做完用 report_status 报结果。`;
  const t0 = Date.now();
  const { task } = await until(() => guest.request({ t: 'task_create', title: '查素材', text, projectId: 'guest/game', machineId: 'guest', peerId: offer.id, peerScope: 'full' }).catch((e) => { log += '\n' + e.message; }), '开事项');
  const sid = task.sessionIds[0];
  const events = () => [...new Map(guest.msgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events).map((e) => [e.seq, e])).values()];
  await until(() => events().some((e) => e.kind === 'status' && e.state !== 'running'), '跑完', (LONG + 420) * 1000);
  const ev = events(), dir = ev.find((e) => e.kind === 'workspace')?.path ?? game;
  const calls = ev.filter((e) => e.kind === 'tool').map((e) => { const r = ev.find((x) => x.kind === 'tool_result' && x.id === e.id); return { tool: e.name, args: JSON.stringify(e.input).slice(0, 300), ok: r?.ok, result: r?.output?.slice(0, 400), sec: r && Math.round((r.ts - e.ts) / 1000) }; });
  const read = (f) => { try { return fs.readFileSync(path.join(dir, f)); } catch { return Buffer.alloc(0); } };
  const md = read('结果.md').toString(), jpg = read('素材/cat.jpg');
  const views = guest.msgs.filter((m) => m.t === 'peer_view');
  evidence = { model: MODEL, seconds: Math.round((Date.now() - t0) / 1000), calls, errors: ev.filter((e) => e.kind === 'error').map((e) => e.message), report: ev.filter((e) => e.kind === 'report'), text: ev.findLast((e) => e.kind === 'text')?.text, md };
  console.log(calls.map((c) => `${c.ok ? 'ok ' : 'ERR'} ${c.sec}s ${c.tool} ${c.args.slice(0, 160)}${c.ok ? '' : ' => ' + c.result}`).join('\n') + '\n--- 结果.md\n' + md + '\n---\n' + evidence.text);
  const did = (n) => calls.some((c) => c.ok && c.tool === n);
  check(did('WebFetch'), '打开了网页');
  check(did('download_file') && jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.length > 2000, `图片下载到了工作目录（${jpg.length} 字节）`);
  check(calls.some((c) => c.ok && /LONG-OK/.test(c.result ?? '')), `${LONG} 秒的命令跑完了`);
  check(/https?:\/\//.test(md) && /猫|cat/i.test(md), '搜到的网址、图里的动物写进了文件');
  check(read('系统.txt').toString().trim() === { darwin: 'Darwin', linux: 'Linux' }[process.platform], '命令在发起人的工作目录里跑');
  check(evidence.errors.length === 0 && evidence.report.at(-1)?.status === 'done', '整轮没断', JSON.stringify([evidence.errors, evidence.report]));
  check(views.every((v) => !v.peer.reviews?.length), '中途没有要点确认的');
  check(git(hostProj, 'status', '--porcelain').length === 0 && fs.readdirSync(hostProj).sort().join() === '.git,private.txt', '出借方的项目没动');
  check(!/CANARY/.test(JSON.stringify(guest.msgs)), '出借方的文件没出现在发起人这边');
} catch (err) { bad++; console.error(err); }
finally {
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/peer-tools-real-${PROV}.json`, JSON.stringify(evidence ?? { log: log.slice(-4000) }, null, 1));
  for (const k of kids.reverse()) { const done = new Promise((r) => k.once('exit', r)); k.kill(); await Promise.race([done, sleep(8000).then(() => k.kill('SIGKILL'))]); }
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(bad ? `✘ ${bad} 项没过` : '✔ 全过');
process.exit(bad ? 1 : 0);
