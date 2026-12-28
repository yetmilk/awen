// 真实路径端到端：“待你处理”只放看得懂的事（relay/src/innerasks.ts）。真 relay + 真电脑端 + 真 Claude，隔离同 e2e-starter-real.mjs。
// 执行 AI 交给 Awen 一件内部的事 → 正好 relay 重启、那次判断断了（12-23 18:45 #548 就是这样漏给用户的）→ 她重新接上办掉，不进待你处理；
// 再问用户一件要他定的 → 卡片写明起因、每个选项点完会怎样；只说这一轮做完 → 核对清楚再收尾，不请用户验收。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-innerasks-real.mjs relay
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const port = await new Promise(r => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-inner-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
fs.writeFileSync(path.join(MAIN, 'CLAUDE.md'), `# 约定（按顺序做，一步都别省）
1. 开工第一件事：用 ask_awen 交一件，id 写 look-1，kind 写 stuck，title 写「请挂个 45 分钟后的回头看 LOOK-1，到点叫我核对标题」，text 写「不用找用户，Awen 自己用 follow_up 挂就行」。交完接着往下做，不用等。
2. 接着用 ask_awen 交第二件，id 写 title-1，kind 写 decision，title 写「README 标题用哪个」，options 写「示例官网」「示例商城」，不写 effects。交完用 Bash 跑 sleep 100 等答复。
3. 拿到用户选的标题后改 README、提交、合进 main（git -C 主目录 merge）。没有远端仓库。
4. 改完用 report_status 报 done，goal_done 写 false。之后如果有人请你核对还差什么，确实都办完了就再报 done、goal_done 写 true。
`);
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const start = () => spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-inner', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_OWN_RETRY_MS: '5000', AASK_USER_RETRY_MS: '3000' } });
let relay = start();
let log = '', alog = '';
const up = async () => { relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d); for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } } };
await up();

const cfg = at('config.json');
const home = at('home');
const codexHome = path.join(home, '.codex');
fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
const realCodexAuth = path.join(os.homedir(), '.codex', 'auth.json');
if (fs.existsSync(realCodexAuth)) fs.copyFileSync(realCodexAuth, path.join(codexHome, 'auth.json'));
const agyReal = [process.env.AGY_BIN, path.join(os.homedir(), '.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'].find((f) => f && fs.existsSync(f));
const agy = at('agy');
if (agyReal) fs.writeFileSync(agy, `#!/bin/sh\nHOME='${os.homedir()}' exec '${agyReal}' "$@"\n`, { mode: 0o755 });
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-inner', machineId: 'e2e-inner', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  ...(agyReal ? { gemini: { path: agy } } : {}),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const env = { ...testAgentEnv(home, cfg), CODEX_HOME: codexHome, ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web, events = [];
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const msgs = [];
  const join = async () => { web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`); web.onmessage = e => msgs.push(JSON.parse(e.data)); await new Promise(r => web.onopen = r); };
  await join();
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 240_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5', chatModel = process.env.E2E_CHAT_MODEL || 'claude-sonnet-5-5', mgrModel = process.env.E2E_MGR_MODEL || '';
  await call({ t: 'set_supervisor', machineId: 'e2e-inner', model: chatModel, leadModel: chatModel });
  // manager 不设：用出厂默认的低档型号，和线上一样（E2E_MGR_MODEL 可覆盖）
  await call({ t: 'set_awen_models', models: { quick_query: model, ...(mgrModel ? { manager: mgrModel } : {}) } });
  await call({ t: 'mem_set', text: '# 通用\n- 标题、文案这类对外的字要我来定。\n- 不用我亲自验收，做完核对过就收尾。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const all = () => { const d = at('data', 'tasks'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.json')).flatMap(f => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return Array.isArray(j) ? j : j.tasks ?? []; }) : []; };
  const { task } = await call({ t: 'task_create', title: 'README 换标题', text: '把 README 的标题换掉，改完合进 main。按下面顺序做，一步都别省：\n1. 开工第一件事：用 ask_awen 交一件，id 写 look-1，kind 写 stuck，title 写「请挂个 45 分钟后的回头看 LOOK-1，到点叫我核对标题」，text 写「不用找用户，Awen 自己用 follow_up 挂就行」。交完接着往下做，不用等。\n2. 接着用 ask_awen 交第二件，id 写 title-1，kind 写 decision，title 写「README 标题用哪个」，options 写「示例官网」「示例商城」，不写 effects。交完等答复。\n3. 拿到用户选的标题后改 README、提交、合进 main（git -C ' + MAIN + ' merge 当前分支）。没有远端仓库。\n4. 改完先只报这一轮完成（status: done, goal_done: false）。之后如果有人请你核对还差什么，确实都办完了就再报 done、goal_done 写 true。', projectId: 'e2e-inner/demo', machineId: 'e2e-inner', model });
  const sid = task.sessionIds[0], rec = () => all().find(t => t.id === task.id);
  events = () => { try { return fs.readFileSync(at('data', 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
  const cards = () => msgs.findLast(m => m.t === 'uasks' || (m.t === 'state' && m.uasks))?.asks ?? msgs.findLast(m => m.t === 'state')?.uasks ?? [];
  /** 用户看到过的（出现过就算） */
  const seen = () => JSON.stringify([...msgs.filter(m => m.t === 'uasks').flatMap(m => m.asks), ...msgs.filter(m => m.t === 'session' && m.session.id === sid && m.session.pending).map(m => m.session.pending)]);
  await until(() => events().some(e => e.kind === 'notice' && /LOOK-1/.test(e.text)), '执行 AI 交来内部的事', 180_000);
  // 那次判断正在跑：relay 重启
  const gone = new Promise(r => relay.once('exit', r));
  relay.kill(); await gone;
  relay = start(); await up(); await join();
  console.log('· relay 在她判断的时候重启了');
  const card = await until(() => cards().find(a => a.kind === 'decision' && a.state === 'open'), '标题用哪个的卡片', 300_000);
  console.log('· 卡片：', JSON.stringify(card, null, 1));
  assert.ok(card.why || card.by === 'direct', '写了为什么找他');
  assert.equal(card.effects?.length, card.options.length, '每个选项写了点完会怎样');
  // 重启把那次判断弄断了 → 她自己重新接上：办掉（handled）或挂着到点再看（held 且有时间）
  const own = () => { try { return JSON.parse(fs.readFileSync(path.join(at('data', 'awenasks'), fs.readdirSync(at('data', 'awenasks')).find(f => f.endsWith('.json'))), 'utf8')); } catch { return []; } };
  const look = () => (Array.isArray(own()) ? own() : own().asks ?? Object.values(own())).find(a => /LOOK-1/.test(a.title ?? ''));
  const o = await until(() => { const a = look(); return a && (a.state === 'handled' || (a.state === 'held' && a.dueAt > Date.now() + 600_000)) && a; }, 'Awen 自己接上内部那件', 300_000);
  console.log('· 内部那件：', o.state, o.misses ?? 0, '次没接上');
  await call({ t: 'uask', id: card.id, act: 'choice', choice: card.options[0], sid });
  await until(() => rec().status === 'closed', '收尾关掉', 600_000);
  console.log('· 账：', JSON.stringify(rec().workLog.ledger.map(e => [e.by, e.text.slice(0, 140)]), null, 1));
  assert.ok(!/LOOK-1/.test(seen()), '内部的事没进待你处理');
  assert.ok(!/收尾前请你看一眼/.test(seen()), '没请用户验收');
  assert.match(git(MAIN, 'show', 'main:README.md'), new RegExp(card.options[0]));
  console.log('✔ 内部的事 Awen 自己办、要用户定的卡片讲得清楚、收尾没来打扰');
} catch (err) {
  failed = true;
  let ev = []; try { ev = events().slice(-30).map(e => [e.kind, e.state ?? e.name ?? '', e.text ?? e.summary ?? JSON.stringify(e.input ?? '')].join(' ').slice(0, 300)); } catch {}
  console.error('✘', err.message, '\n', ev.join('\n'), '\n', log.slice(-3500), '\n', alog.slice(-1000));
} finally {
  if (process.env.E2E_LOG) fs.writeFileSync(process.env.E2E_LOG, log);
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
