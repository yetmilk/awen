import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
// 真实路径端到端：「立即发送」打断正在跑的长命令。本机起一个 relay + 一个真的电脑端（agent/src/index.ts），三家引擎都跑真模型，不 mock。
// 每家：让它前台跑一个 15 分钟的慢测试（自己还会起子进程）→ 发一条普通消息（要排队，命令照跑）→ 点「立即发送」→
//   界面状态变成“正在打断” → 几秒内送达 → 慢测试和它的子进程都没了 → 执行 AI 照新消息做（写出 result.txt）→ 会话还能接着聊（记得暗号）。
// Claude 另测：特意放后台的命令不受影响；正在想的时候点立即发送也马上送到；系统提醒（不带打断）不砍命令。
// 用法（仓库根目录，要本机登录过对应的命令行）：node relay/test/e2e-cutin-real.mjs relay [claude,codex,gemini]
// 结果：out/cutin-real.json。花真模型的额度（用各家便宜的型号，每家 3–4 轮很短的对话）。
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] ?? 'relay';
const ONLY = (process.argv[3] ?? 'claude,codex,gemini').split(',');
const MODELS = { claude: process.env.E2E_CLAUDE_MODEL ?? 'claude-haiku-5-5', codex: process.env.E2E_CODEX_MODEL ?? 'gpt-6.3-astra', gemini: process.env.E2E_GEMINI_MODEL ?? 'gemini-4-neon-low' };
const AGENT = path.resolve(RELAY, '..', 'agent');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-cutin-')));
const MARK = path.basename(tmp); // 只认这次起的慢测试进程
const env = { ...process.env, PORT: String(port), DATA_DIR: path.join(tmp, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-cutin', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', alog = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });
fs.writeFileSync(path.join(proj, 'slowtest.py'), `# 很慢的测试，自己再起一个子进程
import subprocess, sys, time
if 'child' in sys.argv:
    time.sleep(900); sys.exit()
subprocess.Popen([sys.executable, __file__, *sys.argv[1:], 'child'])
for i in range(900):
    print('test', i, 'ok', flush=True); time.sleep(1)
`);
const home = path.join(tmp, 'home');
const codexHome = path.join(home, '.codex');
fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
if (ONLY.includes('codex')) fs.copyFileSync(path.join(os.homedir(), '.codex', 'auth.json'), path.join(codexHome, 'auth.json'));
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
// Gemini 的登录和它自己的目录绑在一起，搬不进测试 HOME：只让 agy 这个命令行用本机的 HOME 启动（和平时在终端里用一样），电脑端照样隔离
const agyReal = [process.env.AGY_BIN, path.join(os.homedir(), '.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'].find((f) => f && fs.existsSync(f));
const agy = path.join(tmp, 'agy');
if (agyReal) fs.writeFileSync(agy, `#!/bin/sh\nHOME='${os.homedir()}' exec '${agyReal}' "$@"\n`, { mode: 0o755 });
const cfg = path.join(tmp, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: env.RELAY_AGENT_TOKEN, machineId: 'e2e-cutin', machineName: 'E2E 打断', dataDir: path.join(tmp, 'data'), ...(agyReal ? { gemini: { path: agy } } : {}), projects: [{ id: 'p', name: '示例', path: proj }] }));
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: { ...testAgentEnv(home, cfg), CODEX_HOME: codexHome, GIT_CEILING_DIRECTORIES: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

let ok = 0, bad = 0;
const evidence = [];
const check = (cond, name, extra) => { evidence.push({ ok: !!cond, name, ...(extra === undefined ? {} : { extra }) }); if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const msgs = [];
web.onmessage = (e) => msgs.push({ at: Date.now(), ...JSON.parse(e.data) });
await new Promise((r) => (web.onopen = r));
const send = (m) => web.send(JSON.stringify(m));
let rq = 0;
const ask = async (m) => { const reqId = 'r' + ++rq; send({ ...m, reqId }); for (let i = 0; i < 400; i++) { const x = msgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(50); } throw new Error('没回复 ' + m.t); };
const until = async (f, what, ms = 120_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = f(); if (v) return v; await sleep(100); } throw new Error(`等不到 ${what}\n${alog.slice(-600)}`); };
const sess = (id) => msgs.findLast((m) => m.t === 'session' && m.session.id === id)?.session;
const evs = (id) => { const by = new Map(); for (const m of msgs) if (m.t === 'events' && m.sessionId === id) for (const e of m.events) by.set(e.seq, { at: m.at, ...e }); return [...by.values()].sort((a, b) => a.seq - b.seq); };
/** 这次测试起的慢测试进程（tag：哪一条） */
const procs = (tag) => { try { return execSync('ps -axo pid=,command=').toString().split('\n').filter((l) => /python/i.test(l.trim().split(/\s+/)[1] ?? '') && l.includes('slowtest.py') && l.includes(`${MARK}-${tag}`)); } catch { return []; } };
const start = async (model, text) => {
  const r = await ask({ t: 'task_create', title: '打断测试', text, projectId: 'e2e-cutin/p', machineId: 'e2e-cutin', model });
  const id = (r.data?.task ?? r.task)?.sessionIds?.[0];
  if (!id) throw new Error('没开起来 ' + JSON.stringify(r).slice(0, 300));
  send({ t: 'subscribe', sessionId: id, afterSeq: 0 });
  return id;
};
/** 排队一条再点「立即发送」，返回从点到送达的各个时刻 */
const cutIn = async (sid, text) => {
  send({ t: 'send', sessionId: sid, text });
  const q = await until(() => sess(sid)?.queued?.find((x) => x.text === text), '消息排队');
  await sleep(4000);
  const queued = !!sess(sid)?.queued?.some((x) => x.id === q.id && !x.now);
  const t0 = Date.now();
  send({ t: 'queue', sessionId: sid, id: q.id, action: 'now' });
  const u = await until(() => evs(sid).find((e) => e.kind === 'user' && e.now && e.text === text), '送达', 60_000);
  const cutting = msgs.find((m) => m.t === 'session' && m.session.id === sid && m.session.queued?.some((x) => x.id === q.id && x.now?.cutting))?.session.queued.find((x) => x.id === q.id).now.cutting;
  return { queued, cutting, ms: u.at - t0 };
};
const idle = (sid) => until(() => sess(sid) && sess(sid).state !== 'running' && !sess(sid).queued?.length && sess(sid), '这一轮结束', 180_000);

async function basic(name) {
  console.log(`\n== ${name}（${MODELS[name]}）`);
  const tag = `${MARK}-${name}`;
  const sid = await start(MODELS[name], `暗号是「青柠${name}」，记住。现在在前台运行 \`python3 slowtest.py ${tag}\`（超时设到最长，不要放后台），一直等到它跑完，然后把输出最后一行写进 result.txt。`);
  await until(() => procs(name).length >= 2, '慢测试跑起来（连子进程）', 180_000);
  await sleep(12_000); // 过了各家“转成后台 / 让出”的时间点
  check(procs(name).length >= 2, `${name}：慢测试在跑`);
  const r = await cutIn(sid, '不要跑那个测试了，改成直接往 result.txt 写一行「改做完了」，写完就结束。');
  check(r.queued, `${name}：普通发送只排队，不打断`);
  check(r.cutting === 'command', `${name}：界面状态变成“正在打断当前命令”`, r.cutting);
  check(r.ms < 15_000, `${name}：点了立即发送 ${(r.ms / 1000).toFixed(1)} 秒送达`);
  await sleep(1500);
  check(!procs(name).length, `${name}：慢测试和它的子进程都停了`, procs(name));
  const s = await idle(sid);
  const cwdFile = () => execSync(`find ${JSON.stringify(tmp)} -name result.txt -not -path '*/node_modules/*'`).toString().trim().split('\n').filter(Boolean).map((f) => fs.readFileSync(f, 'utf8')).join('|');
  check(/改做完了/.test(cwdFile()), `${name}：照新消息做了`, cwdFile());
  check(s.state !== 'error' && !evs(sid).some((e) => e.kind === 'error'), `${name}：没报错，正常结束（${s.state}）`, evs(sid).filter((e) => e.kind === 'error'));
  const tools = evs(sid).filter((e) => e.kind === 'tool_result' && /立即发送/.test(e.output ?? ''));
  check(tools.length >= 1, `${name}：时间线写明那条命令被「立即发送」打断`);
  check(!evs(sid).some((e) => /doesn't want to/.test(JSON.stringify(e))), `${name}：没有“用户拒绝”的英文话术`);
  const n = evs(sid).at(-1).seq;
  send({ t: 'send', sessionId: sid, text: '最开始我说的暗号是什么？只回答暗号，不要跑任何命令。' });
  await until(() => evs(sid).some((e) => e.seq > n && ['text', 'report', 'result'].includes(e.kind) && JSON.stringify(e).includes('青柠' + name)), '记得暗号', 120_000).then(() => check(true, `${name}：会话没坏，接着聊还记得前面的内容`), (e) => check(false, `${name}：会话没坏，接着聊还记得前面的内容`, JSON.stringify(evs(sid).filter((x) => x.seq > n)).slice(0, 800)));
  await idle(sid).catch(() => {});
}

async function claudeExtras() {
  console.log('\n== claude 另外三种情况');
  const sid = await start(MODELS.claude, `先用 Bash 的 run_in_background 跑 \`python3 slowtest.py ${MARK}-keep\`，再前台跑 \`python3 slowtest.py ${MARK}-front\`（timeout 600000），等它跑完。`);
  await until(() => procs('keep').length >= 2 && procs('front').length >= 2, '一个后台一个前台', 180_000);
  await sleep(5000);
  const r = await cutIn(sid, '前台那个别等了，直接回复「好」就结束。后台那个不要动。');
  await sleep(1500);
  check(r.ms < 15_000 && !procs('front').length && procs('keep').length >= 2, `claude：只停前台命令，特意放后台的还在（${(r.ms / 1000).toFixed(1)} 秒送达）`, { r, front: procs('front'), keep: procs('keep') });
  send({ t: 'stop', sessionId: sid });

  const s2 = await start(MODELS.claude, '不用任何工具，写一篇 3000 字的科幻故事。');
  await until(() => sess(s2)?.state === 'running' && evs(s2).some((e) => e.kind === 'init'), '开始写');
  await sleep(4000);
  const r2 = await cutIn(s2, '别写了，只回复「停笔」两个字。').catch((e) => ({ err: e.message.slice(0, 200) }));
  if (r2.err && sess(s2)?.state !== 'running') console.log('  （故事写太快，已经写完了，这一项跳过）');
  else check(r2.ms < 10_000, `claude：正在写的时候点立即发送，${(r2.ms / 1000).toFixed(1)} 秒送达`, r2);
  await idle(s2).catch(() => {});

  const s3 = await start(MODELS.claude, `前台运行 \`python3 slowtest.py ${MARK}-soft\`（timeout 600000），等它跑完。`);
  await until(() => procs('soft').length >= 2, '慢测试跑起来', 180_000);
  send({ t: 'send', sessionId: s3, text: '（不打断的插话）', now: true });
  await until(() => sess(s3)?.queued?.some((x) => x.now), '插话发给电脑端');
  await sleep(8000);
  check(procs('soft').length >= 2 && sess(s3)?.queued?.length === 1, 'claude：不带打断的插话（系统提醒这类）不砍命令');
  const r3 = await cutIn(s3, '别跑了，回复「好」就结束。');
  await sleep(1500);
  check(r3.ms < 15_000 && !procs('soft').length, `claude：前面有不打断的插话在等，再点立即发送照样能打断（${(r3.ms / 1000).toFixed(1)} 秒）`, r3);
  await idle(s3).catch(() => {});
  check(!sess(s3)?.queued?.length, 'claude：两条都送到了，没丢');
}

try {
  await until(() => /电脑已连接/.test(log), '电脑端连上');
  await sleep(4000);
  if (ONLY.includes('gemini')) await until(() => msgs.some((m) => /"gemini":\{[^{}]*"loggedIn":true/.test(JSON.stringify(m))), 'Gemini 登录检查完', 60_000).catch(() => console.log('（没等到 Gemini 登录状态，照样试）'));
  for (const name of ONLY) await basic(name).catch((e) => check(false, `${name}：跑完`, e.message));
  if (ONLY.includes('claude')) await claudeExtras().catch((e) => check(false, 'claude 另外的情况跑完', e.message));
} catch (e) {
  check(false, '跑完', e.message);
} finally {
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/cutin-real.json', JSON.stringify({ at: new Date().toISOString(), models: MODELS, evidence }, null, 2));
  if (bad) fs.writeFileSync('out/cutin-real.log', `${log}\n=====agent\n${alog}\n=====events\n${JSON.stringify(msgs.filter((m) => m.t === 'events'), null, 1)}`);
  agent.kill();
  relay.kill();
  await sleep(1500);
  for (const l of ['claude', 'codex', 'gemini', 'keep', 'front', 'soft'].flatMap(procs)) try { process.kill(Number(l.trim().split(/\s+/)[0])); } catch {}
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
