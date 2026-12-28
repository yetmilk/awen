// 端到端：电脑重启 / 断线打断的事项自动接着做，点一次“都接着做”全部启动，亲手停的不动（relay/src/restartcut.ts）。
// 真 relay + 真电脑端进程（真的杀掉、真的重启），HOME / 数据目录 / 项目都是临时的，三家命令行是假的（不花额度）；
// 跑没跑、跑了几次按假命令行自己记的进程起止算，不看界面。
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-restart-resume-real.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-restart-resume-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const home = path.join(TMP, 'home'), bin = path.join(TMP, 'bin'), data = path.join(TMP, 'data'), proj = path.join(TMP, 'demo');
for (const d of [home, bin, data, proj, path.join(home, '.codex'), path.join(home, '.claude')]) fs.mkdirSync(d, { recursive: true });
for (const g of [['init', '-q', '-b', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', proj, ...g]);
const runLog = path.join(TMP, 'runs.log');

// ---- 假的三家命令行：提示里有 HOLD-<名字> 就一直“干活”，直到出现 go-<名字> ----
const exe = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}
const fs=require('fs'),path=require('path');const args=process.argv.slice(2),TMP=${JSON.stringify(TMP)};const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');let live='';
const ev=(k,x='')=>fs.appendFileSync(path.join(TMP,'runs.log'),[k,live,process.pid,x].join(' ')+'\\n');const end=()=>{if(live){ev('end');live=''}};
process.on('SIGTERM',()=>{end();process.exit(0)});
const parent=process.ppid;setInterval(()=>{if(process.ppid!==parent){end();process.exit(0)}},200).unref();
const hold=(t,done)=>{const h=/HOLD-(\\w+)/.exec(t);if(!h)return done('');live=h[1];ev('start',(/继续(刚才)?被打断/.test(t)?'again':'first')+' ${name}');const i=setInterval(()=>{if(process.ppid!==parent){end();process.exit(0)}if(fs.existsSync(path.join(TMP,'go-'+live))){clearInterval(i);const n=live;end();done(n)}},100)};
${body}`, { mode: 0o755 });
exe('claude', `
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:'demo@example.com'}));process.exit(0)}
if(args.includes('--version')){console.log('2.9.0 (Claude Code)');process.exit(0)}
const sid=(args.find(a=>a.startsWith('--resume='))||'').slice(9)||(args.includes('--resume')?args[args.indexOf('--resume')+1]:require('crypto').randomUUID());
process.stdin.on('end',()=>{end();process.exit(0)});
require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}
 const base={session_id:sid,uuid:require('crypto').randomUUID(),parent_tool_use_id:null};
 if(m.type==='user'){out({type:'system',subtype:'init',...base,model:'claude-opus-5-6',cwd:process.cwd(),tools:[],mcp_servers:[],slash_commands:[],permissionMode:'bypassPermissions',apiKeySource:'none',claude_code_version:'2.9.0',output_style:'default',agents:[],skills:[],plugins:[]});
  const exec=args.join(' ').includes('mcp__errand__report_status');
  return hold(exec?JSON.stringify(m.message):'',()=>{out({type:'assistant',...base,message:{id:'m'+Date.now(),type:'message',role:'assistant',model:'claude-opus-5-6',content:[{type:'text',text:'好了'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});out({type:'result',subtype:'success',...base,is_error:false,duration_ms:1,duration_api_ms:1,num_turns:1,result:'好了',stop_reason:'end_turn',total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},modelUsage:{},permission_denials:[]})})}
 if(m.type!=='control_request')return;
 let response={commands:[],models:[],account:{},output_style:'default',available_output_styles:[]};
 if(m.request.subtype==='get_usage')response={rate_limits_available:true,subscription_type:'max',rate_limits:{five_hour:{utilization:10,resets_at:new Date(Date.now()+3*36e5).toISOString()},seven_day:{utilization:10,resets_at:new Date(Date.now()+72*36e5).toISOString()}}};
 out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}})});`);
exe('codex', `
if(args.includes('--version')){console.log('codex-cli 0.177.1');process.exit(0)}
if(!args.includes('exec')){if(args.includes('--listen'))process.exit(2);
 require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}
  if(m.method==='account/rateLimits/read')out({id:m.id,result:{rateLimits:{limitId:'codex',planType:'plus',primary:{usedPercent:10,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+7200},secondary:{usedPercent:10,windowDurationMins:10080,resetsAt:Math.floor(Date.now()/1000)+90000}}}});
  else if(/^thread\\//.test(m.method||''))process.exit(2);else if(m.id!==undefined)out({id:m.id,result:{}})});process.stdin.on('end',()=>process.exit(0));
}else{let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{out({type:'thread.started',thread_id:'thr-1'});out({type:'turn.started'});
 hold(input,()=>{out({type:'item.completed',item:{id:'i4',type:'agent_message',text:JSON.stringify({status:'done',message:'好了',options:[],tests:null,commit:null,deliverables:[]})}});out({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});process.exit(0)})})}`);
exe('agy', `
const a=args.join(' ');
if(a==='--version'){console.log('1.5.31');process.exit(0)}
if(a==='login --status'){console.log('Signed in as demo@example.com');process.exit(0)}
if(a==='models'){console.log('gemini-4-neon-high  Neon (High)\\ngemini-4-neon-medium  Neon');process.exit(0)}
if(a==='usage --json'){const r=new Date(Date.now()+3*36e5).toISOString();console.log(JSON.stringify({tier:'Google AI Pro',quotas:[{model_group:'Gemini 4 Neon / Carbon',limit_name:'Five Hour Limit',remaining_percent:90,reset_time:r},{model_group:'Gemini 4 Neon / Carbon',limit_name:'Weekly Limit',remaining_percent:90,reset_time:r}]}));process.exit(0)}
const p=args.find(x=>x.startsWith('-p='));if(!p)process.exit(2);
const go=(t)=>{out({event:'init',conversation_id:'gem-1',init:{model:'gemini-4-neon-high'}});hold(t,()=>{out({event:'result',result:{status:'SUCCESS',conversation_id:'gem-1',response:JSON.stringify({status:'done',message:'好了',options:[],tests:null,commit:null,deliverables:[]})}});process.exit(0)})};
if(p.length>3)go(p);else{let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>go(s))}`);
exe('security', `process.exit(44);`);
exe('curl', `process.exit(7);`);
fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake', refresh_token: 'fake' } }));
fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: ['gpt-6.3-astra', 'gpt-6.2-sol'].map((slug, i) => ({ slug, priority: i, visibility: 'list' })) }));
fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
fs.writeFileSync(path.join(TMP, 'nofetch.mjs'), `const real=globalThis.fetch;globalThis.fetch=async(u,i)=>{const s=String(u?.url??u);if(s.startsWith('http://127.0.0.1'))return real(u,i);
if(s.startsWith('https://api.anthropic.com/v1/models'))return new Response(JSON.stringify({data:['claude-opus-5-6','claude-sonnet-5-5'].map(id=>({id}))}));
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
      CLAUDE_CAP_TICK_MS: '1000', AUTO_RESUME_TICK_MS: '300', AUTO_RESUME_RESTART_MS: '300', MACHINE_DROP_GRACE_MS: '500' } });
  relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {} await sleep(150); }
  throw new Error('relay 没起来\n' + log);
};
const stop = (p, sig = 'SIGTERM') => new Promise((r) => { if (!p || p.exitCode !== null || p.signalCode) return r(); p.once('exit', r); p.kill(sig); setTimeout(() => p.kill('SIGKILL'), 8000).unref(); });
const startAgent = () => {
  const { HOME, USERPROFILE, NODE_ENV } = testAgentEnv(home, path.join(TMP, 'config.json'));
  agent = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(TMP, 'nofetch.mjs'), 'src/index.ts', path.join(TMP, 'config.json')], { cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...base, HOME, USERPROFILE, NODE_ENV, AGY_BIN: path.join(bin, 'agy'), ERRAND_HOME: path.join(home, '.errand'), ERRAND_SESSION_HOST: '0' } });
  agent.stdout.on('data', (d) => (log += d)); agent.stderr.on('data', (d) => (log += d));
};
let client, sup, online = false, sessions = new Map(), events = new Map(), rq = 0; const waits = new Map();
const connect = async () => {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return waits.get(m.reqId)?.(m);
    if (m.t === 'supervisor') sup = m.supervisor;
    if (m.t === 'state') { for (const s of m.sessions ?? []) sessions.set(s.id, s); online = !!m.machines?.some((x) => x.online); }
    if (m.t === 'session') sessions.set(m.session.id, m.session);
    if (m.t === 'events') events.set(m.sessionId, [...(events.get(m.sessionId) ?? []), ...m.events]);
  };
  await new Promise((r) => (client.onopen = r));
};
const ask = async (m) => { const reqId = `r${++rq}`; const p = new Promise((r) => waits.set(reqId, r)); client.send(JSON.stringify({ ...m, reqId })); return Promise.race([p, sleep(20_000).then(() => ({ ok: false, error: '超时' }))]); };
const request = async (m) => { const r = await ask(m); assert.ok(r.ok, `${m.t}: ${r.error}`); return r.data; };
const until = async (f, what, ms = 30_000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(100); } throw new Error(`等不到：${what}\n${JSON.stringify([...sessions.values()].map((s) => [s.title, s.state, s.model, s.pending?.text, s.autoResume, s.resWait, s.stopAsked]))}\nruns=${fs.existsSync(runLog) ? fs.readFileSync(runLog, 'utf8') : ''}\n${log.slice(-2500)}`); };
const runs = () => fs.existsSync(runLog) ? fs.readFileSync(runLog, 'utf8').trim().split('\n').map((l) => l.split(' ')) : [];
const live = () => { const m = new Map(); for (const [k, n, pid] of runs()) k === 'start' ? m.set(pid, n) : m.delete(pid); return [...m.values()].sort(); };
const count = (n) => runs().filter(([k, x]) => k === 'start' && x === n).length;
const T = {};
const hold = async (n, extra = {}) => { const { task } = await request({ t: 'task_create', projectId: 'demo-mac/demo', title: `HOLD-${n}`, text: `HOLD-${n}`, ...extra }); T[n] = { task: task.id, sid: task.sessionIds[0] }; await until(() => live().includes(n), n + ' 真的跑起来'); await until(() => S(n)?.state === 'running', n + ' 显示在跑'); };
const S = (n) => sessions.get(T[n].sid);
const ok = (s) => console.log('✔', s);
const go = (n) => fs.writeFileSync(path.join(TMP, 'go-' + n), '');
const has = (xs) => xs.every((n) => live().includes(n));

let failed = false;
try {
  await startRelay(); await connect(); startAgent();
  await until(() => online || sup?.online, '电脑连上'); await sleep(2500);
  await request({ t: 'set_supervisor', leadModel: 'claude-opus-5-6' });
  await Promise.all([hold('c1', { model: 'claude-opus-5-6' }), hold('x1', { model: 'gpt-6.2-sol' }), hold('g1', { model: 'gemini-4-neon-high' }), hold('s1', { model: 'claude-opus-5-6' }), hold('s2', { model: 'claude-opus-5-6' })]);
  assert.deepEqual(['c1', 'x1', 'g1'].map((n) => runs().find(([k, x]) => k === 'start' && x === n)[4]), ['claude', 'codex', 'agy']);

  // 一、崩溃：s1 先亲手停好；s2 点了停止、电脑端还没收到就崩了
  client.send(JSON.stringify({ t: 'stop', sessionId: T.s1.sid }));
  await until(() => S('s1').state === 'stopped' && !live().includes('s1'), 's1 停下');
  agent.kill('SIGSTOP');
  client.send(JSON.stringify({ t: 'stop', sessionId: T.s2.sid }));
  await until(() => S('s2').stopAsked, 's2 记下是你停的');
  await stop(agent, 'SIGKILL');
  await until(() => ['c1', 'x1', 'g1'].every((n) => S(n).state === 'error' && S(n).autoResume?.reason === 'restart'), '三家的都标成被打断（不是已停止）');
  await until(() => live().length === 0, '老进程都没了');
  assert.equal(S('s2').state, 'stopped'); assert.ok(!S('s2').pending && !S('s2').autoResume);
  startAgent();
  await until(() => has(['c1', 'x1', 'g1']), '崩溃重启后三家自动接着做');
  await sleep(2500);
  assert.deepEqual(live(), ['c1', 'g1', 'x1']); assert.deepEqual(['c1', 'x1', 'g1', 's1', 's2'].map(count), [2, 2, 2, 1, 1]);
  ok('电脑端崩溃再启动：Claude / Codex / Gemini 三家都自动接着做，各只启动一次；亲手停的、停到一半就崩了的都没动');

  // 二、正常退出再启动
  await stop(agent); await until(() => live().length === 0, '退出时都停了');
  startAgent();
  await until(() => has(['c1', 'x1', 'g1']), '正常重启后自动接着做'); await sleep(2000);
  assert.deepEqual(['c1', 'x1', 'g1', 's1', 's2'].map(count), [3, 3, 3, 1, 1]);
  ok('电脑端正常退出再启动：同样自动接上，不重复；停的还停着');

  // 三、没自动接上的（线上那 4 件的样子：断线打断却记成 stopped；放了两天的不自动动），点一次全部启动
  await Promise.all(['c2', 'c3', 'c4', 'c5'].map((n) => hold(n, { model: 'claude-opus-5-6' })));
  await hold('p1', { model: 'claude-opus-5-6' }); await hold('k1', { model: 'claude-opus-5-6' }); await hold('c6', { model: 'claude-opus-5-6' });
  await request({ t: 'task_pause', taskId: T.p1.task, pause: true });
  await request({ t: 'task_status', taskId: T.k1.task, status: 'closed' });
  await until(() => !live().includes('p1') && !live().includes('k1'), 'p1 暂停、k1 关闭');
  await request({ t: 'set_supervisor', claudeMax: 5 });
  await stop(agent, 'SIGKILL');
  const cut = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'x1', 'g1'];
  await until(() => cut.every((n) => S(n).state === 'error'), '8 件被打断');
  await sleep(1500); await stop(relay);
  const f = path.join(data, 'sessions.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
  let acc;
  for (const s of Array.isArray(j) ? j : j.sessions ?? Object.values(j)) if (cut.some((n) => T[n].sid === s.id)) { acc = s.accountId; s.state = 'stopped'; s.pending.since -= 48 * 3600_000; }
  fs.writeFileSync(f, JSON.stringify(j));
  fs.mkdirSync(path.join(data, 'userasks'), { recursive: true });
  fs.writeFileSync(path.join(data, 'userasks', acc + '.json'), JSON.stringify({ asks: [{ id: 'resume-1', sessionId: '', kind: 'act', title: '几件事被电脑重启打断了，要接着做吗？', options: ['都接着做', '先停着'], recommend: '都接着做', since: Date.now(), state: 'open', by: 'awen', resume: [...cut, 's1', 's2', 'p1', 'k1'].map((n) => T[n].task) }], reminded: [] }));
  const before = Object.fromEntries(Object.keys(T).map((n) => [n, count(n)]));
  sessions = new Map(); events = new Map(); online = false;
  await startRelay(); await connect(); startAgent();
  await until(() => online, '电脑连上'); await sleep(4000);
  assert.deepEqual(live(), [], '放了两天的不自动启动');
  await request({ t: 'uask', id: 'resume-1', act: 'choice', choice: '都接着做' });
  await until(() => has(['x1', 'g1']) && live().length === 7, '点一次：Codex、Gemini 各 1 件，Claude 5 件');
  await sleep(1500);
  assert.equal(live().filter((n) => n[0] === 'c').length, 5, 'Claude 不超过 5 个');
  const said = [...events.values()].flat().find((e) => e.kind === 'user' && e.ask === 'resume-1')?.text ?? '';
  console.log(said);
  assert.match(said, /系统已处理 8 件/); assert.match(said, /排上队了/); assert.match(said, /没启动的 4 件/);
  assert.match(said, /HOLD-s1」：是你亲手停的/); assert.match(said, /HOLD-s2」：是你亲手停的/); assert.match(said, /HOLD-p1」：是你暂停的/); assert.match(said, /HOLD-k1」：已经关闭/);
  assert.equal((await ask({ t: 'uask', id: 'resume-1', act: 'choice', choice: '都接着做' })).ok, false, '再点一次：已经处理过');
  const waiting = cut.find((n) => !live().includes(n));
  const first = live().find((n) => n[0] === 'c'); go(first);
  await until(() => live().includes(waiting), '空出名额，第 6 件自动开始');
  for (const n of cut) assert.equal(count(n), before[n] + 1, n + ' 只启动一次');
  for (const n of ['s1', 's2', 'p1', 'k1']) assert.equal(count(n), before[n], n + ' 没动');
  ok('点一次“都接着做”：8 件全部接上（Claude 同时最多 5 个，第 6 件排队后自动开始），各只启动一次；停的、暂停的、关了的没动，并逐件说明');
  console.log('E2E PASS');
} catch (err) { failed = true; console.log('✘', err.stack ?? err); }
client?.close(); await Promise.all([stop(agent), stop(relay)]); await sleep(500);
fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
