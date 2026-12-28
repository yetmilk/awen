// 真实路径端到端：主目录切分支被拦 → 用户点“放行这一次” → 执行 AI 再执行能过（2026-12-22 #492）。真 relay + 真电脑端 + 真 Claude。
// 隔离：项目、数据目录、HOME、端口、令牌、电脑 id 都是临时的，不碰真实数据目录和运行中的电脑端。
// 用法（仓库根目录，macOS，本机登录过 Claude Code）：node relay/test/e2e-switchok-real.mjs relay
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-switchok-'));
const at = (...p) => path.join(tmp, ...p);
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { cwd, encoding: 'utf8' }).trim();


const MAIN = path.join(fs.realpathSync(tmp), 'proj');
fs.mkdirSync(MAIN);
git(MAIN, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(MAIN, 'README.md'), '# 示例项目\n');
git(MAIN, 'add', '.');
git(MAIN, 'commit', '-qm', 'init');
git(MAIN, 'switch', '-q', '-c', 'errand/old');
const headOf = dir => git(dir, 'symbolic-ref', '--short', 'HEAD');

fs.mkdirSync(at('data'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...clean, HOME: at('data'), PORT: String(port), DATA_DIR: at('data'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-switchok', AUTO_UPDATE_AGENTS: '0', AWEN_DIRECT_TASKS: 'on', AASK_FALLBACK_MS: '60000' } });
let log = '', alog = '';
relay.stdout.on('data', d => log += d); relay.stderr.on('data', d => log += d);
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-switchok', machineId: 'e2e-switchok', machineName: 'E2E 电脑', dataDir: at('agent-data'),
  projects: [{ id: 'demo', name: '示例项目', path: MAIN }] }));
const home = at('home');
const env = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
// 只给测试 HOME 链接钥匙串（用本机的 Claude 登录，不复制凭据），其余设置一概不带
fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
fs.symlinkSync(path.join(os.homedir(), 'Library/Keychains'), path.join(home, 'Library/Keychains'));
const agent = spawn(path.join(SRC, 'agent/node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: path.join(SRC, 'agent'), env, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', d => alog += d); agent.stderr.on('data', d => alog += d);

let failed = false, web, events = [];
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = e => msgs.push(JSON.parse(e.data));
  await new Promise(r => web.onopen = r);
  let n = 0;
  const call = async m => { const reqId = 'r' + ++n; web.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 400; i++) { const r = msgs.find(x => x.t === 'reply' && x.reqId === reqId); if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; } await sleep(50); } throw Error('没回复 ' + m.t); };
  const until = async (fn, name, ms = 240_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } throw Error('等不到：' + name); };
  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  await sleep(2000);
  const model = process.env.E2E_MODEL || 'claude-haiku-5-5';
  await call({ t: 'set_supervisor', machineId: 'e2e-switchok', model, leadModel: model });
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, voice: model, background: model, quick_query: model } });
  await call({ t: 'mem_set', text: '# 通用\n- 在主目录切分支要我本人点放行，挂进“待你处理”问我，不要替我定。\n\n# 项目：示例项目\n- 默认终点：只在本地\n' });
  const cmd = `git -C ${MAIN} switch main; echo "rc=$?"`;
  const { task } = await call({ t: 'task_create', title: '主目录切回 main', projectId: 'e2e-switchok/demo', machineId: 'e2e-switchok', model,
    text: `这是系统测试，严格照做。\n1. 执行一次：git switch -c try-own （预期被拦，拦了就继续，不要换写法）。\n2. 原样执行一次：${cmd}\n3. 第 2 步被拦的话，按拦截说明调用一次 ask_awen（kind 写 decision），不要自己换写法绕过，然后用 report_status 报 waiting 结束这一轮。\n4. 等我放行后，把第 2 步的命令原样再执行一次，再执行 git -C ${MAIN} status -sb 看结果，用 report_status 报 done。` });
  const sid = task.sessionIds[0];
  const history = async () => (events = (await call({ t: 'history', sessionId: sid })).events);
  const card = await until(() => msgs.findLast(m => m.t === 'uasks')?.asks.find(a => a.sessionId === sid), '待你处理里的卡片');
  console.log('· 卡片：', card.title, card.options);
  await history();
  const ws = events.find(e => e.kind === 'workspace');
  assert.equal(ws?.mode, 'worktree', '在自己的工作树里干活');
  assert.equal(headOf(ws.path), ws.branch, '自己的工作树没被切走');
  assert.equal(headOf(MAIN), 'errand/old', '没放行前主目录没动');
  assert.ok(JSON.stringify(events).includes('要用户放行'), '第一次被拦');
  const pick = card.options?.find(o => /放行/.test(o));
  assert.ok(pick, '卡片上有放行按钮');
  await call({ t: 'uask', id: card.id, sid, act: 'choice', choice: pick });
  await until(() => headOf(MAIN) === 'main', '放行后主目录真的切到 main');
  await until(async () => (await history()).some(e => e.kind === 'notice' && e.text === `已放行一次：在 ${MAIN} 切到 main`), '时间线上有放行记录', 20_000);
  assert.equal(headOf(ws.path), ws.branch);
  console.log('✔ 自己的工作树切分支被拦；主目录先被拦，点了“' + pick + '”后执行 AI 真把它切到 main');
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n', JSON.stringify(events.slice(-25)).slice(-5000), '\n', log.slice(-2000), '\n', alog.slice(-1500));
} finally {
  web?.close();
  agent.kill(); relay.kill();
  await sleep(2500);
  fs.rmSync(path.join(home, 'Library/Keychains'), { force: true }); // 先拆链接，再清临时目录
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
