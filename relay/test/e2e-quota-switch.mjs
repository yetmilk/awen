// 端到端：按额度自动换模型（relay/src/quotaswitch.ts），走真实的采集上报。
// 真 relay + 真电脑端进程（agent/src/index.ts，HOME / 数据目录 / 项目都是临时的），只有三家命令行是假的：claude / codex / agy 按 quota.json 回答额度；
// 对外的 fetch、curl、security 全部拦掉，不碰真实账号。电脑端自己查额度 → 上报 → relay 换模型、知会 → 新开事项真的用临时型号 → 额度恢复换回。
// 加 --slim 跑大窗口接力和两家均衡。
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-quota-switch.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-quota-switch-')));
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
lines(m=>{if(m.type!=='control_request'){log('stdin '+JSON.stringify(m).slice(0,200));return}
 const s=m.request.subtype;let response={commands:[],models:[],account:{},output_style:'default',available_output_styles:[]};
 if(s==='get_usage'){const c=Q().claude;log('get_usage '+Date.now());response={rate_limits_available:!!c,subscription_type:'max',rate_limits:c&&{five_hour:{utilization:c.five,resets_at:new Date(c.reset).toISOString()},seven_day:{utilization:c.week??30,resets_at:new Date(Date.now()+72*36e5).toISOString()}}}}
 out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}})});`);
exe('codex', `
if(args.includes('--version')){console.log('codex-cli 0.177.1');process.exit(0)}
lines(m=>{if(m.method==='account/rateLimits/read'){const c=Q().codex;log('rateLimits');out({id:m.id,result:{rateLimits:{limitId:'codex',planType:'plus',credits:c.credits,spendControlReached:false,primary:{usedPercent:c.five,windowDurationMins:300,resetsAt:Math.floor((Date.now()+2*36e5)/1000)},secondary:{usedPercent:c.week??20,windowDurationMins:10080,resetsAt:Math.floor((Date.now()+9e7)/1000)}}}})}
 else if(m.id!==undefined){log('rpc '+JSON.stringify(m).slice(0,600));out({id:m.id,result:{}})}});`);
exe('agy', `
const a=args.join(' ');
if(a==='--version'){console.log('1.5.31');process.exit(0)}
if(a==='login --status'){console.log('Signed in as demo@example.com');process.exit(0)}
if(a==='models'){console.log('gemini-4-neon-high  Neon (High)\\ngemini-4-neon-medium  Neon\\ngemini-4-carbon-low  Carbon (Low)');process.exit(0)}
if(a==='usage --json'){const g=Q().gemini;const r=new Date(Date.now()+3*36e5).toISOString();console.log(JSON.stringify({tier:'Google AI Pro',quotas:[{model_group:'Gemini 4 Neon / Carbon',limit_name:'Five Hour Limit',remaining_percent:100-g.five,reset_time:r},{model_group:'Gemini 4 Neon / Carbon',limit_name:'Weekly Limit',remaining_percent:100-(g.week??20),reset_time:r}]}));process.exit(0)}
if(args.includes('acp') && Q().slim){
 let sid;
 lines(({method,id,params})=>{
   if(id==null)return;
   let result={};
   if(method==='initialize')result={protocolVersion:1};
   if(method==='session/new'||method==='session/resume'){
     sid=params.sessionId||require('crypto').randomUUID();
     result={sessionId:sid,models:{currentModelId:'gemini-4-neon-high'}};
   }
   if(method==='session/prompt'){
     const prompt=params.prompt[0].text;
     log('turn '+JSON.stringify({sid,prompt}));
     const update=update=>out({jsonrpc:'2.0',method:'session/update',params:{sessionId:sid,update}});
     update({sessionUpdate:'usage_update',used:prompt.includes('阶段交接记录')?35000:410000,size:1048576});
     update({sessionUpdate:'agent_message_chunk',messageId:'one',content:{type:'text',text:JSON.stringify({status:'done',message:'成果 slides/page1.html',goal_done:false,tests:'页面已核对',options:[],deliverables:[]})}});
     result={stopReason:'end_turn',usage:{inputTokens:400,outputTokens:20}};
   }
   out({id,jsonrpc:'2.0',result});
 });
}else {process.stdin.on('data',d=>log('stdin '+String(d).slice(0,600)));setTimeout(()=>process.exit(1),3000);}`);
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
      QUOTA_SWITCH_SETTLE_MS: '1500', QUOTA_SWITCH_TICK_MS: '1000', QUOTA_SWITCH_NOTICE_GAP_MS: '1' } });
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
const notices = () => msgs.filter((e) => e.kind === 'sup_msg' && /额度/.test(e.title ?? ''));
const newTask = async (title) => { const { task } = await request({ t: 'task_create', projectId: 'demo-mac/demo', title, text: title }); return until(() => sessions.get(task.sessionIds[0]), '事项会话'); };
const ok = (s) => console.log('✔', s);
const full = { claude: { five: 30, reset: Date.now() + 3 * H }, codex: { five: 55 }, gemini: { five: 20 } };

try {
  const slim = process.argv.includes('--slim');
  setQuota(slim ? { ...full, slim, gemini:{five:5,week:51}, codex:{five:5,week:10} } : full);

  await startRelay(); await connect(); startAgent();
  await until(() => calls().includes('claude get_usage') && calls().includes('rateLimits') && calls().includes('usage'), '电脑端真的查了三家额度');
  if (slim) {
    const leadModel = 'gemini-4-neon-high';
    const switching = {claude:'ask', codex:'auto', gemini:'auto', order:['google']};
    await request({t:'set_supervisor', model:leadModel, leadModel, switching});
    await sleep(3500);
    assert.ok(!temp().task);
    await request({t:'quota_switch',job:'task',act:'pin'});
    await request({t:'set_supervisor',switching:{...switching,order:['google','openai']}});
    await sleep(3000);
    assert.ok(!temp().task);
    const task = await newTask('晋升 PPT 每次只做一页');
    const turns = () => calls().split('\n').filter(l=>l.startsWith('agy turn ')).map(l=>JSON.parse(l.slice(9)));
    const idle = n => until(()=>turns().length>=n && sessions.get(task.id)?.state==='idle','完成第'+n+'轮',18000);
    await idle(1);
    await request({t:'quota_switch',job:'task',act:'unpin'});
    await until(()=>temp().task?.to==='gpt-6.3-astra','均衡',12000);
    assert.equal(sup.settings.model,leadModel);
    assert.match(temp().task.why,/49%.*90%/);
    for(const [index,text] of ['继续第二页','核对标题'].entries()){
      await request({t:'send',sessionId:task.id,text});
      await idle(index+2);
    }
    const [a,b,c] = turns();
    assert.equal(log.match(/\[context-slim\]/g)?.length, 1);
    assert.notEqual(a.sid,b.sid);
    assert.equal(b.sid,c.sid);
    for(const part of ['晋升 PPT 每次只做一页','slides/page1.html','页面已核对','继续第二页']) assert.ok(b.prompt.includes(part),part);
    assert.ok(!c.prompt.includes('阶段交接记录'));
    assert.equal((await newTask('均衡后新事项')).model,'gpt-6.3-astra');
    ok('低水位换线程一次、保留决策与验证、固定和禁用保护、均衡只分新事项');
  } else await emergencySwitch();
  console.log('E2E PASS');
} catch (err) {
  console.error('✘', err); process.exitCode = 1;
} finally {
  await stop(agent); await stop(relay); client?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
}

async function emergencySwitch() {
  const AUX = ['call', 'quick_query', 'background', 'manager', 'accept', 'voice', 'habits'];
  await request({ t: 'set_supervisor', model: 'claude-opus-5-6', leadModel: 'claude-opus-5-6' });
  await request({ t: 'set_awen_models', models: Object.fromEntries(AUX.map((j) => [j, 'claude-haiku-5-5'])) });
  await sleep(4000);
  assert.deepEqual(temp(), {}); assert.equal(notices().length, 0);
  const before = await newTask('额度够时开的事项');
  assert.equal(before.model, 'claude-opus-5-6');
  ok('额度够：不换、不打扰，事项用首选');

  await recollect({ ...full, claude: { five: 93, reset: Date.now() + 2 * H } });
  await until(() => temp().task, 'Claude 剩 7% 后自动换');
  assert.equal(temp().task.to, 'gemini-4-neon-high');
  assert.deepEqual(AUX.map((j) => temp()[j]?.to), AUX.map(() => 'gemini-4-carbon-low'));
  assert.equal(sup.settings.models.lead, 'claude-opus-5-6'); assert.equal(sup.settings.model, 'claude-opus-5-6'); assert.equal(sup.settings.awenModels.manager, 'claude-haiku-5-5');
  await sleep(4000);
  assert.equal(notices().length, 1, '8 类合成一条'); console.log(notices()[0].text.replace(/^/gm, '   | '));
  ok('真实采集 → 上报 → 自动换到剩得最多、档位相当的一家；首选没改写，聊天没动，知会一条');

  const during = await newTask('额度不足时开的事项');
  assert.equal(during.model, 'gemini-4-neon-high'); assert.ok(!during.fixedModel);
  await until(() => calls().split('\n').some((l) => l.startsWith('agy') && l.includes('gemini-4-neon-high')), 'agy 收到临时型号');
  assert.equal(sessions.get(before.id).model, 'claude-opus-5-6');
  ok('新开的事项真的把临时型号交给了 agy；之前开的事项不动');

  await stop(agent); await sleep(4000);
  assert.ok(temp().task, '电脑离线：保持');
  await stop(relay); await startRelay(); await connect(); msgs = [];
  await until(() => sup, '重连'); assert.ok(temp().task, 'relay 重启：保持');
  ok('电脑离线、relay 重启：保持现状，不误切');

  await recollect({ ...full, claude: null });
  await sleep(9000);
  assert.ok(temp().task, 'Claude 额度查不到：保持');
  await recollect({ ...full, claude: { five: 80, reset: Date.now() + 2 * H } });
  await sleep(9000);
  assert.ok(temp().task, '剩 20%：没到 30%，不换回'); assert.equal(notices().length, 0);
  ok('额度查不到、只恢复到 20%：都不换回');

  await recollect({ ...full, claude: { five: 2, reset: Date.now() + 5 * H } });
  await until(() => sup.settings.quotaSwitch === undefined, '恢复后换回');
  await until(() => notices().length === 1, '换回的知会'); console.log(notices()[0].text.replace(/^/gm, '   | '));
  const after = await newTask('恢复后开的事项');
  assert.equal(after.model, 'claude-opus-5-6');
  const cont = await until(() => sessions.get(during.id) ?? true, '会话');
  if (cont !== true) assert.equal(cont.model, 'gemini-4-neon-high');
  ok('重置后自动换回首选，知会一条；额度不足时开的事项保持原型号');
  await until(() => sessions.get(during.id)?.state !== 'running', '那个事项停下');
  sessions.delete(during.id);
  await request({ t: 'send', sessionId: during.id, text: '接着做' });
  assert.equal((await until(() => sessions.get(during.id), '接着发一句')).model, 'gemini-4-neon-high');
  ok('在那个事项里接着发话：还是它开始时的型号，不跟着切回');

  // 严谨档：先挂确认卡；换回首选不用确认。固定的不动
  let mem = await request({ t: 'mem_get' });
  mem = await request({ t: 'mem_set', layer: 'autonomy_preset', id: 'strict', version: mem.version });
  await request({ t: 'quota_switch', job: 'voice', act: 'pin' });
  await recollect({ ...full, claude: { five: 94, reset: Date.now() + 2 * H } });
  const card = await until(() => sup.confirm?.action === 'quota_switch' && sup.confirm, '确认卡');
  assert.match(card.label, /事项默认模型 → gemini-4-neon-high/); assert.ok(!card.label.includes('替系统转告'));
  assert.deepEqual(temp(), {});
  await request({ t: 'sup_confirm', id: card.id, act: 'approve' });
  await until(() => temp().task && temp().manager && !temp().voice && !sup.confirm, '同意后才换，固定的不换');
  await request({ t: 'quota_switch', job: 'manager', act: 'back' });
  await sleep(4000);
  assert.ok(!temp().manager && temp().task && !sup.confirm, '用户点了换回：额度还不足也不再换走、不再问');
  await recollect({ ...full, claude: { five: 5, reset: Date.now() + 5 * H } });
  await until(() => !temp().task && !sup.confirm, '换回');
  await request({ t: 'mem_set', layer: 'autonomy_preset', id: 'delegate', version: mem.version });
  await request({ t: 'quota_switch', job: 'voice', act: 'unpin' });
  assert.equal(await until(() => sup.settings.quotaSwitch === undefined && 'none', '清干净'), 'none');
  ok('严谨档先问、同意才换；固定的、用户点了换回的不动；换回首选不用问');

  // 重置点：数据里写着几秒后重置，到点不用等下一次采集
  const resetAt = Date.now() + 25_000;
  await recollect({ ...full, claude: { five: 95, week: 40, reset: resetAt } });
  await until(() => temp().task, '又快用完');
  await until(() => sup.settings.quotaSwitch === undefined, '到了重置点换回', 45_000);
  assert.ok(Date.now() >= resetAt); assert.ok(Number(calls().match(/get_usage \d+/g).at(-1).split(' ')[1]) < resetAt, '没有靠重置后的新采集');
  ok('到了重置点马上换回，不等下一次采集');

  await recollect({ claude: { five: 95, reset: Date.now() + 2 * H }, codex: { five: 75 }, gemini: { five: 95 } });
  await sleep(10_000);
  assert.deepEqual(temp(), {});
  ok('三家都不够：不乱切');
  const depleted = { claude: { five: 95, reset: Date.now() + 2 * H }, gemini: { five: 95 } };
  await recollect({ ...depleted, codex: { five: 40, week: 100, credits: { hasCredits: true, unlimited: false, balance: '42.75' } } });
  await until(() => temp().task?.to === 'gpt-6.3-astra', '周订阅用完，积分可用，自动选 GPT');
  const creditTask = await newTask('积分可用时开的事项');
  assert.equal(creditTask.model, 'gpt-6.3-astra');
  await until(() => calls().split('\n').some(l => l.startsWith('codex') && l.includes('gpt-6.3-astra')), 'Codex 收到选中的型号');
  ok('周订阅 0%，积分可用，自动替补和真实事项派发都选 GPT');
}
