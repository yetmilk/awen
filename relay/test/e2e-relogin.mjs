// 端到端：在 Awen 外面重新登录 / 换号后，电脑端自己发现并上报，不重启、不手动刷新（agent/src/loginwatch.ts）。三家都测。
// 真 relay + 真电脑端进程，三家命令行是假的、对外请求全部拦掉，用临时家目录，不碰真实账号（环境和 e2e-quota-login.mjs 一样）。
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-relogin.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-relogin-')));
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
if(args[0]==='auth'){const w=Q().who.claude;console.log(JSON.stringify({loggedIn:!!w,authMethod:'claude.ai',apiProvider:'firstParty',email:w}));process.exit(w?0:1)}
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
if(a==='login --status'){const w=Q().who.gemini;if(w)console.log('Signed in as '+w);process.exit(w?0:1)}
if(a==='models'){console.log('gemini-4-neon-high  Neon (High)\\ngemini-4-neon-medium  Neon\\ngemini-4-carbon-low  Carbon (Low)');process.exit(0)}
if(a==='usage --json'){const g=Q().gemini;const r=new Date(Date.now()+3*36e5).toISOString();console.log(JSON.stringify({tier:'Google AI Pro',quotas:[{model_group:'Gemini 4 Neon / Carbon',limit_name:'Five Hour Limit',remaining_percent:100-g.five,reset_time:r},{model_group:'Gemini 4 Neon / Carbon',limit_name:'Weekly Limit',remaining_percent:80,reset_time:r}]}));process.exit(0)}
process.stdin.on('data',d=>log('stdin '+String(d).slice(0,600)));setTimeout(()=>process.exit(1),3000);`);
exe('security', `process.exit(44);`);
exe('curl', `process.exit(7);`);
fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'].map((slug, i) => ({ slug, priority: i, visibility: 'list' })) }));
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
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
  agent = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(TMP, 'nofetch.mjs'), 'src/index.ts', path.join(TMP, 'config.json')], { cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...base, HOME, USERPROFILE, NODE_ENV, AGY_BIN: path.join(bin, 'agy'), ERRAND_HOME: path.join(home, '.errand'), ERRAND_SESSION_HOST: '0', LOGIN_WATCH_MS: '1000' } });
  agent.stdout.on('data', (d) => (log += d)); agent.stderr.on('data', (d) => (log += d));
};
let client, sup, msgs = [], sessions = new Map(), machines = new Map(), rq = 0; const waits = new Map();
const connect = async () => {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return waits.get(m.reqId)?.(m);
    for (const x of m.machines ?? (m.t === 'machine' ? [m.machine] : [])) machines.set(x.id, x);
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

/** 在 Awen 外面登录：只改命令行自己的凭据文件 */
const who = {};
const save = () => setQuota({ claude: who.claude ? { five: who.claude.startsWith('old') ? 100 : 10, reset: Date.now() + 48 * H } : null, codex: { five: 10 }, gemini: { five: 10 }, who });
const gemDir = path.join(home, '.gemini', 'antigravity-cli'); fs.mkdirSync(gemDir, { recursive: true });
const login = {
  claude(email) { who.claude = email; save(); fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-' + email } })); fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: email } })); },
  codex(id) { fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake-' + id, refresh_token: 'fake', account_id: id } })); },
  gemini(email) { who.gemini = email; save(); fs.writeFileSync(path.join(gemDir, 'antigravity-oauth-token-unified'), 'fake-' + email); },
};
const machine = async () => (await request({ t: 'connect_get' })).machines[0];
const provider = async (id) => (await machine())?.providers.find((p) => p.id === id);
const usable = (p) => !!p?.ready && p.lists.some((l) => l.usable > 0);

try {
  save();
  await startRelay(); await connect(); startAgent();
  await until(async () => (await provider('claude'))?.ready === false, 'Claude 报没登录');
  await sleep(3000);
  assert.equal(await provider('openai'), undefined); assert.equal(await provider('google'), undefined);
  const pid = agent.pid;
  ok('开始时三家都没登录，服务器都标成不可用');

  for (const [id, go] of [['claude', () => login.claude('old@example.com')], ['openai', () => login.codex('one')], ['google', () => login.gemini('old@example.com')]]) {
    const t = Date.now(); go();
    await until(async () => usable(await provider(id)), `${id} 自动恢复`, 30_000);
    ok(`${id}：外部登录后 ${((Date.now() - t) / 1000).toFixed(1)} 秒服务器上可用、型号齐了`);
  }

  const profile = () => machines.get('demo-mac')?.claudeAccounts?.profiles[0];
  await until(() => machines.get('demo-mac')?.usage?.windows.some((w) => w.percent === 100), '旧号额度用完');
  login.claude('new@example.com');
  await until(() => profile()?.identity === 'ne…@example.com' && machines.get('demo-mac').usage?.windows.every((w) => w.percent < 100), 'Claude 换号后账号和额度都是新的', 30_000);
  login.gemini('new@example.com');
  await until(async () => /new@example/.test((await provider('google'))?.note), 'Gemini 换号', 30_000);
  ok('Claude、Gemini 换号后账号和额度自动换成新的');

  await request({ t: 'set_supervisor', model: 'claude-opus-5-6', leadModel: 'claude-opus-5-6' });
  const s = await newTask('换号后开的事项');
  assert.equal(s.model, 'claude-opus-5-6');
  await until(() => calls().includes('claude stdin'), 'Claude 真的跑起来');
  ok('换号后开的事项直接用 Claude 跑');

  // 跑活时报登录失效：整台电脑的 Claude 暂停；凭据没变不解除，外部换号后马上解除
  setQuota({ claude: null, codex: { five: 10 }, gemini: { five: 10 }, who });
  await newTask('登录失效时开的事项');
  await until(async () => (await provider('claude'))?.ready === false && profile()?.loginFailedAt, '报登录失效后暂停');
  await sleep(5000); assert.equal((await provider('claude')).ready, false, '凭据没变：继续暂停');
  login.claude('third@example.com');
  await until(async () => usable(await provider('claude')) && !profile().loginFailedAt && profile().identity === 'th…@example.com', '换号后解除暂停', 30_000);
  await until(() => !temp().task, '临时换走的默认型号自动换回 Claude', 30_000);
  const before = calls().split('claude stdin').length;
  assert.equal((await newTask('解除暂停后开的事项')).model, 'claude-opus-5-6');
  await until(() => calls().split('claude stdin').length > before, '解除后 Claude 真的又跑了');
  ok('跑活报登录失效后暂停；外部换号后自动解除，新事项又能用 Claude 跑');

  fs.rmSync(path.join(home, '.codex', 'auth.json')); await until(async () => !(await provider('openai')), 'Codex 退出', 30_000);
  ok('外部退出 Codex 后自动标成不可用');
  const n = calls().split('\n').filter((l) => /"auth","status"|"login","--status"/.test(l)).length;
  await sleep(10_000);
  assert.equal(calls().split('\n').filter((l) => /"auth","status"|"login","--status"/.test(l)).length, n, '没变化时不反复拉起命令行');
  assert.equal(agent.pid, pid); assert.equal(agent.exitCode, null);
  ok('没变化时盯了 10 次一次命令行都没起；全程同一个电脑端进程');
  console.log('E2E PASS');
} catch (err) {
  console.error('✘', err); process.exitCode = 1;
} finally {
  await stop(agent); await stop(relay); client?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
}
