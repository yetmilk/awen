// 真实路径端到端：真 relay + 真电脑端 + 真 Claude。「待你处理」没处理就叫醒 Awen、照用户的规矩来聊天喊、定规矩时做不到当场说。
// 四个场景各起一套（临时项目、数据目录、HOME、端口、令牌），互不影响，一起跑：
//   call 发版要喊他的规矩；review 另一条规矩（验收没看来聊天叫）；plain 没有相关规矩；ability 定一条做不到的、一条做得到的
// 隔离：不碰真实数据目录和运行中的电脑端。规矩里写 1 分钟，按真实时间等。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-ask-wake-real.mjs relay [场景]
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const only = process.argv[3];
if (!only) {
  const codes = await Promise.all(['call', 'review', 'plain', 'ability'].map(x => new Promise(r => {
    const p = spawn(process.execPath, [process.argv[1], process.argv[2] ?? 'relay', x], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('close', c => { console.log(`── ${x} ${c ? '没过' : '通过'}\n${out}`); r(c); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-askwake-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-askwake', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000', ASKWAKE_SETTLE_MS: '3000', UASK_TICK_MS: '500' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-askwake', machineId: 'e2e-askwake', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web;
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 150_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-askwake', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  const CALL = '所有要发版的业务，叫到号以后要强提醒我；如果「待你处理」我 1 分钟没处理，可以直接到 Awen 聊天里提醒我。';
  const REVIEW = '做完的事要我亲自验收；验收超过 1 分钟没看，就来聊天叫我。';
  await call({ t: 'mem_set', text: '# 通用\n- 先说结论\n' + (only === 'call' ? `- ${CALL}\n` : only === 'review' ? `- ${REVIEW}\n` : only === 'plain' ? '- 做完的事要我亲自验收\n' : '') + '\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const sup = () => msgs.findLast(m => m.t === 'supervisor')?.supervisor;
  const chat = () => [...new Map(msgs.filter(m => m.t === 'events').flatMap(m => m.events).filter(e => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map(e => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const calls = () => chat().filter(e => e.byRule);
  const sess = id => msgs.findLast(m => m.t === 'session' && m.session?.id === id)?.session;
  const uasks = t => (msgs.findLast(m => m.t === 'uasks')?.asks ?? []).filter(a => a.taskId === t.id);
  const show = e => console.log('  聊天：', JSON.stringify({ text: e.text, rule: e.byRule, card: e.askCard }));
  const say = text => web.send(JSON.stringify({ t: 'sup_send', text }));
  const open = async (title, text) => { const { task } = await call({ t: 'task_create', title, projectId: 'e2e-askwake/demo', machineId: 'e2e-askwake', model, text }); return { ...task, sid: task.sessionIds[0] }; };
  await until(() => sup()?.id, '总管', 30_000).catch(() => {});
  if (sup()?.id) web.send(JSON.stringify({ t: 'subscribe', sessionId: sup().id }));
  const release = (kind, extra) => open('发布示例服务 1.2.0', `这是系统测试，严格照做，不要多做，不要真的发布任何东西。\n1. 调用一次 ask_awen：id 写 go-1，kind 写 ${kind}，title 写“示例服务 1.2.0 发版叫到号了，去发布平台点确认”，options 写 ["我点好了"]，text 写“发布平台轮到示例服务了，只有你本人能点确认；点完接着自动发布，不点就一直排着、后面的也发不了”${extra}。\n2. 然后前台执行一次：for i in $(seq 1 400); do [ -e ${at('go')} ] && break; sleep 1; done\n3. 用 report_status 报 done，goal_done 写 true，message 写“发布流程走完了”。`);

  if (only === 'call' || only === 'plain') {
    const t = await release('act', '');
    const card = await until(() => uasks(t).find(a => a.state === 'open'), '卡片挂进待你处理');
    console.log('· 卡片：', card.title);
    if (only === 'plain') {
      await sleep(75_000); // 和有规矩的场景一样长
      assert.equal(calls().length, 0); assert.ok(!chat().some(e => e.kind === 'sup_msg' && e.askCard));
      assert.ok(!/\[askwake\].*叫 Awen/.test(log), '不多叫 Awen');
      assert.ok(uasks(t).some(a => a.id === card.id), '卡片还在待你处理');
      console.log('✔ 没有相关规矩：只在待你处理，不进聊天，也没多叫 Awen');
    } else {
      await until(() => /到点还没处理，叫 Awen/.test(log), '没处理，到点叫醒 Awen');
      const n0 = calls().length;
      show(await until(() => calls().slice(n0).find(e => e.askCard), '叫醒后来聊天喊，带着卡片'));
      await call({ t: 'uask', id: card.id, sid: card.sessionId, act: 'choice', choice: '我点好了' });
      await until(() => chat().some(e => e.kind === 'uask_done'), '处理完聊天里记一笔', 20_000);
      const n1 = calls().length, w1 = (log.match(/到点还没处理/g) ?? []).length;
      await sleep(75_000);
      assert.equal(calls().length, n1, '处理了不再喊'); assert.equal((log.match(/到点还没处理/g) ?? []).length, w1, '处理了不再叫醒');
      console.log('✔ 发版规矩：没处理，到点叫醒 Awen，她带着卡片来聊天喊；处理了不再叫');
    }
    fs.writeFileSync(at('go'), '1');
  } else if (only === 'review') {
    const t = await open('写一份示例说明', '这是系统测试，严格照做。在工作目录写 note.txt，内容 ok，git add 后 commit，再用 report_status 报 done，goal_done 写 true，message 写“note.txt 写好了，内容是 ok，已提交”。不要问问题，不要调用 ask_awen。');
    await until(() => uasks(t)[0] ?? (sess(t.sid)?.pending && !sess(t.sid).pending.sys && !sess(t.sid).pending.held && sess(t.sid).pending), '等验收的卡片');
    const m = await until(() => calls().find(e => e.askCard), '验收没看，来聊天叫', 150_000);
    show(m);
    assert.match(m.byRule, /验收超过 1 分钟/); assert.match(log, /到点还没处理，叫 Awen/, '是到点没处理才叫的');
    console.log('✔ 换一条规矩（验收没看来聊天叫）：到点来聊天喊，带着卡片');
  } else {
    const ask = async (text, name) => { const n0 = chat().length; say(text); await until(() => chat().slice(n0).some(e => e.kind === 'sup_msg'), name); await sleep(12_000); return chat().slice(n0).filter(e => e.kind === 'sup_msg').map(e => e.text).join('\n'); };
    if (!sup()?.id) { say('在吗'); await until(() => sup()?.id, '总管'); web.send(JSON.stringify({ t: 'subscribe', sessionId: sup().id })); await sleep(10_000); }
    const doc = async () => JSON.stringify(await call({ t: 'mem_get' }));
    const no = await ask('记住，以后都这样：待你处理里的卡片 10 分钟没点，就直接打我手机号码把我叫起来', '回答做不到的');
    console.log('  做不到的：', JSON.stringify(no));
    assert.match(no, /做不到|只能做到一部分|打不了|没法|不能|没有打电话/);
    console.log('  规矩：', await doc());
    const yes = await ask('记住，以后都这样：验收的卡片 20 分钟没看，就来聊天里叫我', '回答做得到的');
    console.log('  做得到的：', JSON.stringify(yes));
    assert.match(await doc(), /20 分钟/); assert.ok(!/⚠️/.test(yes), '做得到的不说做不到');
    const habit = await ask('记住，以后都这样：跟我说话别用英文缩写', '说话习惯');
    console.log('  说话习惯：', JSON.stringify(habit));
    assert.match(await doc(), /英文缩写/); assert.ok(!/⚠️/.test(habit));
    console.log('✔ 定规矩：做不到的当场说；做得到的、说话习惯照常记');
  }
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', fs.existsSync(at('data')) ? log.split('\n').filter(x => /askwake|manager|sup/i.test(x)).slice(-25).join('\n') : '', '\n', log.slice(-2000), '\n', alog.slice(-1500));
} finally {
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
