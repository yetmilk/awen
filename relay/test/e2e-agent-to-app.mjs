// 源码版电脑端转成安装包版，真跑一遍（不碰真机）：源码版上有一个执行在跑 → 请它交接并 SIGTERM（同 launchctl bootout）→
// 按 gitconvert 的配置用 App 的守护起打包好的电脑端 → 服务器看到还是同一台、执行没断、结果照常回来；新执行的命令行拿不到 Electron 的环境变量；旧附件能读。
// 用法：node relay/test/e2e-agent-to-app.mjs <打包好的 agent 目录> [App 的可执行文件]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
const require = createRequire(import.meta.url);
const { AgentHost } = require('../../desktop-app/src/agenthost.js');
const gitconvert = require('../../desktop-app/src/gitconvert.js');

const [bundled, exe = process.execPath] = process.argv.slice(2);
const ROOT = path.resolve(import.meta.dirname, '../..');
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-to-app-')));
const home = path.join(T, 'home'), proj = path.join(T, 'proj');
for (const d of [home, proj]) fs.mkdirSync(d);
const claude = path.join(T, 'claude');
fs.writeFileSync(claude, `#!${process.execPath}
const fs=require('fs');const out=o=>process.stdout.write(JSON.stringify(o)+'\\n');const sid='${randomUUID()}';
if(process.argv.includes('auth')){console.log('{"loggedIn":true}');process.exit(0)}
fs.appendFileSync(${JSON.stringify(path.join(T, 'env.jsonl'))},JSON.stringify(process.env)+'\\n');
require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);
 if(m.type==='control_request')return out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[],models:[],account:{},output_style:'default',available_output_styles:[]}}});
 if(m.type!=='user')return;const slow=JSON.stringify(m).includes('SLOW');
 out({type:'system',subtype:'init',session_id:sid,cwd:process.cwd(),tools:[],mcp_servers:[],model:'claude-haiku-5-5',permissionMode:'bypassPermissions',slash_commands:[],apiKeySource:'none',uuid:sid,output_style:'default',skills:[],plugins:[],claude_code_version:'2.9.0'});
 setTimeout(()=>out({type:'result',subtype:'success',is_error:false,result:slow?'SLOW_OK':'NEW_OK',duration_ms:1,duration_api_ms:1,num_turns:1,session_id:sid,uuid:sid,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1,cache_creation_input_tokens:0,cache_read_input_tokens:0},modelUsage:{},permission_denials:[]}),slow?15000:200)});
`, { mode: 0o755 });

const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => wss.once('listening', r));
const hellos = [], got = [];
let ws;
wss.on('connection', (s) => {
  ws = s;
  s.on('message', (d, bin) => {
    if (bin) return got.push({ t: 'chunk', body: d });
    const m = JSON.parse(String(d));
    if (m.delivery) s.send(JSON.stringify({ t: 'host_ack', ...m.delivery }));
    if (m.t === 'hello') { hellos.push(m); s.send(JSON.stringify({ t: 'host_ready' })); }
    got.push(m);
  });
});
const until = async (f, what, ms = 40_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = f(); if (v) return v; } throw new Error('等不到：' + what + '\n' + log.slice(-3000)); };

// 源码版：单独一份配置，数据目录写在配置里
const src = path.join(T, 'src-agent');
fs.mkdirSync(path.join(src, '.local', 'uploads'), { recursive: true });
fs.writeFileSync(path.join(src, '.local', 'uploads', 'old.png'), Buffer.from('iVBORw0KGgo=', 'base64'));
const cfg = path.join(src, 'config.json');
fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${wss.address().port}/ws`, agentToken: randomUUID(), machineId: 'mac', machineName: '示例电脑', claudePath: claude, dataDir: path.join(home, '.errand'), projects: [{ id: 'p', name: '示例', path: proj }] }));
const env = { ...testAgentEnv(home, cfg), AGY_WARM: '0' };
delete env.NODE_ENV; // 会话套接字走正式的 /tmp（test 时放各自的工作目录，两种电脑端对不上）
let log = '';
const agent = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts', cfg], { cwd: path.join(ROOT, 'agent'), env: { ...env, ERRAND_MANAGED: 'launchd' }, stdio: ['ignore', 'pipe', 'pipe'] });
for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => (log += d));
let host;
const request = path.join(ROOT, 'agent', '.local', 'handover-request');
try {
  await until(() => hellos.length, '源码版连上');
  const run = (id, text) => ws.send(JSON.stringify({ t: 'run', sessionId: id, projectId: 'p', text, executionId: randomUUID() }));
  const slow = randomUUID();
  run(slow, 'SLOW');
  await until(() => got.find((m) => m.t === 'event' && m.sessionId === slow && m.event.kind === 'init'), '执行开始');

  fs.mkdirSync(path.dirname(request), { recursive: true });
  fs.writeFileSync(request, JSON.stringify({ why: '测试', at: Date.now(), handoff: true }));
  const gone = new Promise((r) => agent.once('exit', r));
  agent.kill('SIGTERM');
  await gone;
  assert.ok(got.some((m) => m.t === 'handoff') && !got.some((m) => m.t === 'bye'), '按交接退出，不是断开');
  console.log('✔ 源码版交接退出');

  const p = gitconvert.plan({ dir: src }, home);
  const pkgHome = path.join(home, 'agent-home');
  gitconvert.writeConfig(path.join(pkgHome, 'config.json'), p.config);
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]; // 守护按 process.env 起，这里只留隔离过的
  Object.assign(process.env, env);
  host = new AgentHost({ home: pkgHome, bundledDir: path.resolve(bundled), execPath: exe, env: { ERRAND_DATA_DIR: p.local.dataDir } });
  host.start();
  const hello = await until(() => hellos[1], '安装包版连上');
  assert.equal(hello.managed, 'app');
  assert.equal(hello.machine.id, 'mac');
  assert.deepEqual(hello.running, [slow], '在跑的执行接回来了');
  assert.equal(hello.uploadDir, path.join(pkgHome, 'local', 'uploads'));
  const end = await until(() => got.find((m) => m.t === 'event' && m.sessionId === slow && ['result', 'error'].includes(m.event.kind)), '原来的执行有结果');
  assert.match(JSON.stringify(end.event), /SLOW_OK/);
  console.log('✔ 同一台电脑、执行没断、结果回来了');

  const id = randomUUID();
  run(id, 'NEW');
  await until(() => got.find((m) => m.t === 'event' && m.sessionId === id && m.event.kind === 'result'), '新执行有结果');
  const seen = JSON.parse(fs.readFileSync(path.join(T, 'env.jsonl'), 'utf8').trim().split('\n').pop());
  for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_PATH', 'ERRAND_PACKAGED', 'ERRAND_PKG_HOME', 'ERRAND_DATA_DIR']) assert.equal(seen[k], undefined, k);
  assert.equal(seen.ERRAND_HOME, p.local.dataDir);
  console.log('✔ 新执行环境干净');

  const n = got.length;
  ws.send(JSON.stringify({ t: 'read_file', reqId: 'f', projectId: 'p', sessionId: id, path: path.join(src, '.local', 'uploads', 'old.png'), start: 0, length: 100 }));
  const chunk = await until(() => got.slice(n).find((m) => m.t === 'chunk' || m.reqId === 'f'), '读旧附件');
  assert.match(String(chunk.body ?? JSON.stringify(chunk)), /"reqId":"f".*"size"/);
  assert.doesNotMatch(String(chunk.body), /"error"/);
  console.log('✔ 以前的附件能读');
} catch (err) {
  console.error(err, '\n', fs.existsSync(path.join(home, 'agent-home/logs/agent.log')) ? fs.readFileSync(path.join(home, 'agent-home/logs/agent.log'), 'utf8').slice(-3000) : '');
  process.exitCode = 1;
} finally {
  if (agent.exitCode === null) agent.kill('SIGTERM');
  if (host) await host.stop();
  fs.rmSync(request, { force: true });
  wss.close();
  fs.rmSync(T, { recursive: true, force: true });
  process.exit();
}
