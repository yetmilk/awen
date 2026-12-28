// 端到端：Claude 登录失效不当成额度用完（agent/src/accounts.ts + relay/src/quotaswitch.ts）。
// 真 relay + 真电脑端进程，三家命令行是假的、对外请求全部拦掉，不碰真实账号（环境和 e2e-quota-switch.mjs 一样）。
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-quota-login.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-quota-login-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = 3600_000;
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const home = path.join(TMP, 'home'), bin = path.join(TMP, 'bin'), data = path.join(TMP, 'data'), proj = path.join(TMP, 'demo');
for (const d of [home, bin, data, proj, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
const quotaFile = path.join(TMP, 'quota.json'), callLog = path.join(TMP, 'calls.log');
const setQuota = (o) => fs.writeFileSync(quotaFile, JSON.stringify(o));
const calls = () => fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8') : '';

// ---- 假的三家命令行 ----
const exe = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs=require('fs');const Q=()=>JSON.parse(fs.readFileSync(${JSON.stringify(quotaFile)},'utf8'));const args=process.argv.slice(2);const log=(s)=>fs.appendFileSync(${JSON.stringify(callLog)},${JSON.stringify(name)}+' '+s+'\\n');log(JSON.stringify(args));\nconst lines=(f)=>require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}f(m)});const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');\n${body}`, { mode: 0o755 });
exe('claude', `
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'demo@example.com'}));process.exit(0)}
if(args.includes('--version')){console.log('2.9.0 (Claude Code)');process.exit(0)}
lines(m=>{if(m.type!=='control_request'){log('stdin '+JSON.stringify(m).slice(0,200));if(m.type==='user'){const u=require('crypto').randomUUID,sid=u(),bad=!Q().claude,text=bad?'Not logged in · Please run /login':'好了';
 out({type:'system',subtype:'init',session_id:sid,uuid:u(),cwd:process.cwd(),tools:[],mcp_servers:[],model:'claude-opus-5-6',permissionMode:'default',slash_commands:[],apiKeySource:'none',output_style:'default',skills:[],plugins:[]});
 out({type:'assistant',session_id:sid,uuid:u(),parent_tool_use_id:null,...(bad?{error:'authentication_failed'}:{}),message:{id:'m'+Date.now(),type:'message',role:'assistant',model:'claude-opus-5-6',content:[{type:'text',text}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});
 out({type:'result',subtype:'success',is_error:bad,result:text,session_id:sid,uuid:u(),duration_ms:1,duration_api_ms:0,num_turns:1,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},modelUsage:{},permission_denials:[]})}return}
 const s=m.request.subtype;let response={commands:[],models:[],account:{},output_style:'default',available_output_styles:[]};
 if(s==='get_usage'){const c=Q().claude;log('get_usage '+Date.now());response={rate_limits_available:!!c,subscription_type:'max',rate_limits:c&&{five_hour:{utilization:c.five,resets_at:new Date(c.reset).toISOString()},seven_day:{utilization:c.week??30,resets_at:new Date(Date.now()+72*36e5).toISOString()}}}}
 out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}})});`);
exe('codex', `
if(args.includes('--version')){console.log('codex-cli 0.177.1');process.exit(0)}
lines(m=>{if(m.method==='account/rateLimits/read'){const c=Q().codex;log('rateLimits');out({id:m.id,result:{rateLimits:{limitId:'codex',planType:'plus',primary:{usedPercent:c.five,windowDurationMins:300,resetsAt:Math.floor((Date.now()+2*36e5)/1000)},secondary:{usedPercent:20,windowDurationMins:10080,resetsAt:Math.floor((Date.now()+9e7)/1000)}}}})}
 else if(m.id!==undefined){log('rpc '+JSON.stringify(m).slice(0,600));out({id:m.id,result:{}})}});`);
exe('agy', `
const a=args.join(' ');
if(a==='--version'){console.log('1.5.31');process.exit(0)}
if(a==='login --status'){console.log('Signed in as demo@example.com');process.exit(0)}
if(a==='models'){console.log('gemini-4-neon-high  Neon (High)\\ngemini-4-neon-medium  Neon\\ngemini-4-carbon-low  Carbon (Low)');process.exit(0)}
if(a==='usage --json'){const g=Q().gemini;const r=new Date(Date.now()+3*36e5).toISOString();console.log(JSON.stringify({tier:'Google AI Pro',quotas:[{model_group:'Gemini 4 Neon / Carbon',limit_name:'Five Hour Limit',remaining_percent:100-g.five,reset_time:r},{model_group:'Gemini 4 Neon / Carbon',limit_name:'Weekly Limit',remaining_percent:80,reset_time:r}]}));process.exit(0)}
process.stdin.on('data',d=>log('stdin '+String(d).slice(0,600)));setTimeout(()=>process.exit(1),3000);`);
exe('security', `process.exit(44);`);
exe('curl', `process.exit(7);`);
fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake', refresh_token: 'fake' } }));
fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'].map((slug, i) => ({ slug, priority: i, visibility: 'list' })) }));
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
// 对外请求全部由这里回答：型号列表给假的，引擎探测回 401（= 通），其余失败
fs.writeFileSync(path.join(TMP, 'nofetch.mjs'), `const real=globalThis.fetch;globalThis.fetch=async(u,i)=>{const s=String(u?.url??u);if(s.startsWith('http://127.0.0.1'))return real(u,i);
if(s.startsWith('https://api.anthropic.com/v1/models'))return new Response(JSON.stringify({data:['claude-opus-5-6','claude-sonnet-5-5','claude-haiku-5-5'].map(id=>({id}))}));
if(s.includes('codex/models'))return new Response('{}',{status:401});
return new Response('{"error":{"type":"authentication_error"}}',{status:401,headers:{'content-type':'application/json'}})};`);
fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-e2e-123456', machineId: 'demo-mac', machineName: '示例电脑', claudePath: path.join(bin, 'claude'),
  openai: { codexPath: path.join(bin, 'codex'), codexHome: path.join(home, '.codex') }, gemini: { path: path.join(bin, 'agy') },
  dataDir: path.join(home, '.errand'), projects: [{ id: 'demo', name: '订单系统', path: proj }],
}));
const base = { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: TMP, LANG: 'zh_CN.UTF-8', USER: 'demo' };

let relay, agent, log = '';
const startRelay = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...base, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-123456', AUTO_UPDATE_AGENTS: '0',
      AUTHHOLD_AVOID_MS: '20000', QUOTA_SWITCH_SETTLE_MS: '1500', QUOTA_SWITCH_TICK_MS: '1000', QUOTA_SWITCH_NOTICE_GAP_MS: '1' } });
  relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {} await sleep(150); }
  throw new Error('relay 没起来\n' + log);
};
const stop = (p) => new Promise((r) => { if (!p || p.exitCode !== null) return r(); p.once('exit', r); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 8000).unref(); });
const startAgent = () => {
  const { HOME, USERPROFILE, NODE_ENV } = testAgentEnv(home, path.join(TMP, 'config.json'));
  agent = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(TMP, 'nofetch.mjs'), 'src/index.ts', path.join(TMP, 'config.json')], { cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...base, HOME, USERPROFILE, NODE_ENV, AGY_BIN: path.join(bin, 'agy'), ERRAND_HOME: path.join(home, '.errand'), ERRAND_SESSION_HOST: '0' } });
  agent.stdout.on('data', (d) => (log += d)); agent.stderr.on('data', (d) => (log += d));
};
/** 重启电脑端 = 立刻重新查一遍三家额度（平时每 10 分钟查） */
const recollect = async (q) => { await stop(agent); setQuota(q); startAgent(); };

let client, sup, msgs = [], sessions = new Map(), rq = 0; const waits = new Map();
const connect = async () => {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return waits.get(m.reqId)?.(m);
    if (m.t === 'supervisor') sup = m.supervisor;
    if (m.t === 'session') sessions.set(m.session.id, m.session);
    if (m.t === 'events') msgs.push(...m.events);
  };
  await new Promise((r) => (client.onopen = r));
};
const request = async (m) => { const reqId = `r${++rq}`; const p = new Promise((r) => waits.set(reqId, r)); client.send(JSON.stringify({ ...m, reqId })); const r = await Promise.race([p, sleep(20_000).then(() => ({ ok: false, error: '超时' }))]); assert.ok(r.ok, `${m.t}: ${r.error}`); return r.data; };
const until = async (f, what, ms = 60_000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(200); } throw new Error(`等不到：${what}\n排队=${JSON.stringify([...sessions.values()].map((s) => [s.title, s.state, s.model, s.resWait]))}\nsettings=${JSON.stringify(sup?.settings)}\n${log.slice(-3000)}\ncalls=${calls().slice(-1500)}`); };
const temp = () => sup?.settings?.quotaSwitch?.slots ?? {};
const notices = () => msgs.filter((e) => e.kind === 'sup_msg' && /额度|登录/.test(e.title ?? ''));
const newTask = async (title) => { const { task } = await request({ t: 'task_create', projectId: 'demo-mac/demo', title, text: title }); return until(() => sessions.get(task.sessionIds[0]), '事项会话'); };
const ok = (s) => console.log('✔', s);
const full = { claude: { five: 30, reset: Date.now() + 3 * H }, codex: { five: 55 }, gemini: { five: 20 } };

try {
  // Claude 的状态命令说“已登录”，但真跑起来报登录失效、额度也查不到（12-22 zifufu 那台就是这样）
  setQuota({ ...full, claude: null });
  await startRelay(); await connect(); startAgent();
  await until(() => calls().includes('claude get_usage') && calls().includes('rateLimits') && calls().includes('usage'), '电脑端查了三家额度');
  await request({ t: 'set_supervisor', model: 'claude-opus-5-6', leadModel: 'claude-opus-5-6' });
  await sleep(4000);
  assert.deepEqual(temp(), {}, '还没失败过：不动');
  const first = await newTask('登录失效时开的事项');
  assert.equal(first.model, 'claude-opus-5-6');
  await until(() => temp().task, '跑一轮报登录失效后换走');
  assert.equal(temp().task.to, 'gemini-4-neon-high'); assert.equal(temp().task.login, true);
  await until(() => notices().length, '知会'); console.log(notices()[0].text.replace(/^/gm, '   | '));
  assert.match(notices()[0].title, /Claude 登录失效/); assert.doesNotMatch(notices()[0].text, /额度用完|\d 重置/);
  ok('真电脑端报登录失效：换走，照实说是登录的事，没有假的重置时间');

  await sleep(65_000);
  assert.ok(temp().task, '60 秒冷却过了：不换回');
  assert.equal((await newTask('冷却过后开的事项')).model, 'gemini-4-neon-high');
  await recollect({ ...full, claude: null }); await sleep(9000);
  assert.ok(temp().task, '电脑端重启、额度还是查不到：不换回'); assert.equal(notices().length, 1);
  ok('冷却过了、电脑端重启都不误换回，新事项用能跑的型号');

  await recollect({ ...full, claude: { five: 80, reset: Date.now() + 2 * H } });
  await until(() => sup.settings.quotaSwitch === undefined, '登录好了换回', 90_000);
  await until(() => notices().length === 2, '换回的知会'); console.log(notices()[1].text.replace(/^/gm, '   | '));
  assert.match(notices()[1].title, /登录恢复/);
  const after = await newTask('登录好后开的事项');
  assert.equal(after.model, 'claude-opus-5-6');
  ok('登录好了自动换回首选');
  console.log('E2E PASS');
} catch (err) {
  console.error('✘', err); process.exitCode = 1;
} finally {
  await stop(agent); await stop(relay); client?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
}
