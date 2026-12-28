// 端到端：Claude 并发上限（relay/src/claudecap.ts），走真实的开事项 → 派发 → 电脑端起进程。
// 真 relay + 真电脑端进程，HOME / 数据目录 / 项目都是临时的，只有三家命令行是假的；同时跑几个按假 claude 自己记的进程起止算，不看界面。
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-claude-cap.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-claude-cap-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const H = 3600_000;
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const home = path.join(TMP, 'home'), bin = path.join(TMP, 'bin'), data = path.join(TMP, 'data'), proj = path.join(TMP, 'demo');
for (const d of [home, bin, data, proj, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
for (const g of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', proj, ...g]);
const quotaFile = path.join(TMP, 'quota.json'), callLog = path.join(TMP, 'calls.log');
const setQuota = (o) => fs.writeFileSync(quotaFile, JSON.stringify(o));
const calls = () => fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8') : '';

// ---- 假的三家命令行 ----
const exe = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs=require('fs');const Q=()=>JSON.parse(fs.readFileSync(${JSON.stringify(quotaFile)},'utf8'));const args=process.argv.slice(2);const log=(s)=>fs.appendFileSync(${JSON.stringify(callLog)},${JSON.stringify(name)}+' '+s+'\\n');log(JSON.stringify(args));\nconst lines=(f)=>require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}f(m)});const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');\n${body}`, { mode: 0o755 });
exe('claude', `
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'demo@example.com'}));process.exit(0)}
if(args.includes('--version')){console.log('2.9.0 (Claude Code)');process.exit(0)}
const path=require('path');const sid=(args.find(a=>a.startsWith('--resume='))||'').slice(9)||(args.includes('--resume')?args[args.indexOf('--resume')+1]:require('crypto').randomUUID());
const TMP=${JSON.stringify(TMP)};let live='';const ev=(k)=>fs.appendFileSync(path.join(TMP,'runs.log'),k+' '+live+' '+process.pid+'\\n');
process.on('SIGTERM',()=>{if(live)ev('end');process.exit(0)});process.stdin.on('end',()=>{if(live)ev('end');process.exit(0)});
lines(m=>{if(m.type==='user'){const t=JSON.stringify(m.message);const exec=args.join(' ').includes('mcp__errand__report_status');const h=exec&&/HOLD-(\\w+)/.exec(t);
 const base={session_id:sid,uuid:require('crypto').randomUUID(),parent_tool_use_id:null};
 out({type:'system',subtype:'init',...base,model:'claude-opus-5-6',cwd:process.cwd(),tools:[],mcp_servers:[],slash_commands:[],permissionMode:'bypassPermissions',apiKeySource:'none',claude_code_version:'2.9.0',output_style:'default',agents:[],skills:[],plugins:[]});
 const done=()=>{if(live){ev('end');live=''}out({type:'assistant',...base,message:{id:'m'+Date.now(),type:'message',role:'assistant',model:'claude-opus-5-6',content:[{type:'text',text:'好了'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});out({type:'result',subtype:'success',...base,is_error:false,duration_ms:1,duration_api_ms:1,num_turns:1,result:'好了',stop_reason:'end_turn',total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},modelUsage:{},permission_denials:[]})};
 const again=exec&&/继续刚才被打断/.test(t);const name=h?h[1]:again?'again-'+sid.slice(0,6):'';
 if(!name)return done();live=name;ev('start');const tick=setInterval(()=>{if(fs.existsSync(path.join(TMP,'go-'+(h?name:'again')))){clearInterval(tick);done()}},100);return}
 if(m.type!=='control_request')return;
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
      QUOTA_SWITCH_SETTLE_MS: '1500', CLAUDE_CAP_TICK_MS: '2000', AUTO_RESUME_TICK_MS: '500', AUTO_RESUME_RESTART_MS: '500', QUOTA_SWITCH_TICK_MS: '1000', QUOTA_SWITCH_NOTICE_GAP_MS: '1' } });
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
const until = async (f, what, ms = 25_000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(200); } throw new Error(`等不到：${what}\n排队=${JSON.stringify([...sessions.values()].map((s) => [s.title, s.state, s.model, s.resWait]))}\nsettings=${JSON.stringify(sup?.settings)}\n${log.slice(-3000)}\ncalls=${calls().slice(-1500)}`); };
const temp = () => sup?.settings?.quotaSwitch?.slots ?? {};
const notices = () => msgs.filter((e) => e.kind === 'sup_msg' && /额度/.test(e.title ?? ''));
const newTask = async (title) => { const { task } = await request({ t: 'task_create', projectId: 'demo-mac/demo', title, text: title }); return until(() => sessions.get(task.sessionIds[0]), '事项会话'); };
const ok = (s) => console.log('✔', s);
const full = { claude: { five: 30, reset: Date.now() + 3 * H }, codex: { five: 55 }, gemini: { five: 20 } };

const go = (n) => fs.writeFileSync(path.join(TMP, 'go-' + n), '');
const runs = () => fs.existsSync(path.join(TMP, 'runs.log')) ? fs.readFileSync(path.join(TMP, 'runs.log'), 'utf8').trim().split('\n').map((l) => l.split(' ')) : [];
const liveNow = () => { const m = new Map(); for (const [k, n, pid] of runs()) k === 'start' ? m.set(pid, n) : m.delete(pid); return [...m.values()]; };
const peak = () => { const m = new Set(); let p = 0; for (const [k, , pid] of runs()) { k === 'start' ? m.add(pid) : m.delete(pid); p = Math.max(p, m.size); } return p; };
const hold = (n, extra = {}) => request({ t: 'task_create', projectId: 'demo-mac/demo', title: `HOLD-${n}`, text: `HOLD-${n}`, ...extra }).then(({ task }) => task.sessionIds[0]);
const S_ = (id) => sessions.get(id);
const low = { ...full, codex: { five: 99 }, gemini: { five: 85 } };

try {
  setQuota(full);
  await startRelay(); await connect(); startAgent();
  await until(() => calls().includes('claude get_usage') && calls().includes('rateLimits') && calls().includes('usage'), '电脑端查了三家额度');
  await request({ t: 'set_supervisor', model: 'gemini-4-neon-high', leadModel: 'claude-opus-5-6' });
  await sleep(3000);
  assert.equal(sup.settings.claudeMax, undefined);
  await request({ t: 'set_supervisor', claudeMax: 5 });
  await until(() => sup.settings.claudeMax === 5, '上限存下');

  // 一口气同时开 6 个
  const six = await Promise.all(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((n) => hold(n)));
  await until(() => liveNow().length === 5 && six.every((id) => S_(id)), '5 个真的在 Claude 上跑');
  const moved = six.filter((id) => S_(id).model !== 'claude-opus-5-6' && S_(id).model);
  assert.equal(moved.length, 1); assert.equal(S_(moved[0]).model, 'gemini-4-neon-high'); assert.ok(!S_(moved[0]).fixedModel);
  assert.ok(msgs.some((e) => e.kind === 'notice' && /已到上限（5 个），这个事项换用 gemini-4-neon-high/.test(e.text ?? '')), '事项页写了换到哪个型号');
  await until(() => calls().split('\n').some((l) => l.startsWith('agy') && l.includes('gemini-4-neon-high')), 'agy 真的接到了第 6 个');
  ok('同时开 6 个：5 个跑 Claude，第 6 个换到额度够、同档的 gemini-4-neon-high');

  const cdx = await Promise.all([1, 2, 3].map((n) => hold('x' + n, { model: 'gpt-6.2-sol' })));
  await until(() => cdx.every((id) => S_(id) && !S_(id).resWait), 'Codex 的不排队');
  ok('满了以后点名 Codex 的 3 个照常开始，不受限');

  const pinned = await hold('pin', { model: 'claude-opus-5-6' });
  await until(() => S_(pinned)?.resWait?.cap, '点名 Claude 的排队');
  assert.equal(S_(pinned).model, 'claude-opus-5-6');
  ok('点名用 Claude 的不换模型，排队');

  // 别家都不够：排队，不丢
  await recollect(low);
  // 电脑端重启：在跑的 5 个被打断、一起恢复，加上排着的，仍然不超过 5
  await until(() => liveNow().length === 5, '重启后恢复到 5 个', 40_000);
  await sleep(6000);
  assert.equal(liveNow().length, 5); assert.equal(peak(), 5);
  const q1 = await hold('b1'), q2 = await hold('b2');
  await until(() => S_(q1)?.resWait?.cap && S_(q2)?.resWait?.cap, '没得换：排队');
  const waiting = [...sessions.values()].filter((s) => s.resWait?.cap).map((s) => s.title);
  assert.ok(waiting.includes('HOLD-b1') && waiting.includes('HOLD-b2')); assert.equal(liveNow().length, 5);
  ok(`电脑端重启、一起恢复没有超过 5 个；别家额度不够时新开的排队：${waiting.join('、')}`);

  // relay 重启：排队的还在
  await stop(relay); sessions = new Map(); await startRelay(); await connect();
  await sleep(6000);
  assert.ok(peak() <= 5, 'relay 重启不超限：' + JSON.stringify([runs().slice(-14), [...sessions.values()].map((x) => [x.title, x.id.slice(0, 8), x.state, x.model, x.resWait?.since])]) + log.slice(-2500)); assert.equal(liveNow().length, 5);
  ok('relay 重启：在跑的照跑，排队的不丢，不超限');

  // 放行：一个个空出来，全部轮到
  for (const n of ['again', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'pin']) go(n);
  await until(() => runs().some(([k, n]) => k === 'start' && n === 'b1') && runs().some(([k, n]) => k === 'start' && n === 'b2'), '空出来后自动开始', 40_000);
  assert.ok(runs().some(([k, n]) => k === 'start' && n === 'pin'));
  go('b1'); go('b2');
  await until(() => liveNow().length === 0, '都做完');
  assert.equal(peak(), 5);
  ok('空出来自动开始，排队的都跑到了；全程按进程算最多 5 个');

  // 进程崩了也释放；放宽上限马上接着开
  await request({ t: 'set_supervisor', claudeMax: 1 });
  const c1 = await hold('c1'); await until(() => liveNow().includes('c1'), 'c1 在跑');
  await hold('c2'); await hold('c3'); await hold('c4'); await sleep(1500); assert.deepEqual(liveNow(), ['c1']);
  const pid = runs().filter(([k, n]) => k === 'start' && n === 'c1').at(-1)[2];
  fs.appendFileSync(path.join(TMP, 'runs.log'), `end c1 ${pid}\n`); process.kill(Number(pid), 'SIGKILL');
  await until(() => liveNow().includes('c2'), 'c1 崩了，c2 顶上');
  assert.equal(liveNow().length, 1);
  await request({ t: 'set_supervisor', claudeMax: 0 });
  await until(() => liveNow().includes('c3') && liveNow().includes('c4'), '改成不限：排着的都开始');
  ok('进程崩溃释放名额；改成不限，排着的马上开始');

  // 排着的时候改默认模型：直接用新默认开始，消息只发一遍；取消、插队
  go('c2'); go('c3'); go('c4'); await until(() => liveNow().length === 0, 'c 都做完');
  await request({ t: 'set_supervisor', claudeMax: 1 });
  const d1 = await hold('d1'); await until(() => liveNow().includes('d1'), 'd1 在跑');
  const d2 = await hold('d2'), d3 = await hold('d3');
  await until(() => S_(d2)?.resWait?.cap && S_(d3)?.resWait?.cap, 'd2 d3 排队');
  client.send(JSON.stringify({ t: 'stop', sessionId: d2 }));
  await until(() => S_(d2).queuePaused, '停掉排队的');
  go('d1'); await until(() => liveNow().includes('d3'), '停掉的让开，d3 先跑'); await sleep(2500);
  assert.deepEqual(liveNow(), ['d3']);
  await request({ t: 'set_supervisor', leadModel: 'gpt-6.2-sol' });
  client.send(JSON.stringify({ t: 'queue', sessionId: d2, id: S_(d2).queued[0].id, action: 'run' }));
  await until(() => S_(d2).model === 'gpt-6.2-sol' && !S_(d2).resWait, '默认换成 Codex：不再等 Claude');
  assert.equal(msgs.filter((e) => e.kind === 'user' && e.text === 'HOLD-d2').length <= 1, true, '不重复发');
  go('d3');
  ok('停掉的不占位也不自动开始；排队时默认换成别家，直接开始，消息不重复');
  console.log('E2E PASS');
} catch (err) {
  console.error('✘', err); process.exitCode = 1;
} finally {
  await stop(agent); await stop(relay); client?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
}
