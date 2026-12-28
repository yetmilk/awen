// 端到端真链路验证（同事内测 3 个高频毛刺修复）：
// 1A) Claude 跑活报登录失效同时改写凭据文件：LoginWatch.sync 不误判恢复，quotaswitch 不来回刷屏；
// 1B) habits 后台习惯学习自动跳过失效本机 Claude，走已授权共享模型（peer_awen trigger=habits）真正跑通并写入规矩；
// 2) 「待你处理」划掉（dismiss_pending）后：看板进入 parked，后台巡查/回查不再翻回旧卡；用户重新发话产生新轮次后恢复正常；
// 3) 电脑缺少 ffmpeg 时：标准 MP4 验收视频直传交付、relay 存副本、/api/media/sign 无断链 poster、HTTP Range 206 可播。
// 全程使用独立临时目录、随机空闲端口和假 CLI，严格与真机与真实数据目录隔离。
// 用法（仓库根目录）：node relay/test/e2e-beta-glitches.mjs
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-beta-glitches-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

const data = path.join(TMP, 'data');
const bin = path.join(TMP, 'bin');
const adminHome = path.join(TMP, 'admin-home');
const guestHome = path.join(TMP, 'guest-home');
const adminProj = path.join(TMP, 'admin-proj');
const guestProj = path.join(TMP, 'guest-proj');
for (const d of [data, bin, adminHome, guestHome, adminProj, guestProj, path.join(adminHome, '.claude'), path.join(guestHome, '.claude'), path.join(guestHome, '.codex'), path.join(adminHome, '.gemini', 'antigravity-cli')]) {
  fs.mkdirSync(d, { recursive: true });
}

// 构造合法的标准 MP4（ftyp + moov/mvhd/tkhd + mdat）
function mp4Box(type, body) {
  const b = Buffer.alloc(8 + body.length);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, 4, 'latin1');
  body.copy(b, 8);
  return b;
}
function makeMp4(width, height, durationSec) {
  const ftyp = mp4Box('ftyp', Buffer.from('isom\x00\x00\x02\x00isommp41', 'latin1'));
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(Math.round(durationSec * 1000), 16);
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(width << 16, 76);
  tkhd.writeUInt32BE(height << 16, 80);
  const moov = mp4Box('moov', Buffer.concat([mp4Box('mvhd', mvhd), mp4Box('trak', mp4Box('tkhd', tkhd))]));
  const mdat = mp4Box('mdat', Buffer.alloc(512, 0x33));
  return Buffer.concat([ftyp, moov, mdat]);
}
const MP4_BYTES = makeMp4(1280, 720, 14.5);
fs.writeFileSync(path.join(guestProj, 'accept-demo.mp4'), MP4_BYTES);

const stateFile = path.join(TMP, 'state.json');
const callLog = path.join(TMP, 'calls.log');
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
writeState({ guestClaudeFails: true, draftVer: 1 });
const calls = () => (fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8') : '');

// 假 CLI（放在 bin/，不包含 ffmpeg）
const exe = (name, body) => fs.writeFileSync(
  path.join(bin, name),
  `#!${process.execPath}\nconst fs=require('fs');const path=require('path');const ST=()=>JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)},'utf8'));const args=process.argv.slice(2);const who=(process.env.WHO||(String(process.env.HOME||'').includes('guest-home')?'guest':'admin'));const log=(s)=>fs.appendFileSync(${JSON.stringify(callLog)},who+':'+${JSON.stringify(name)}+' '+s+'\\n');log(JSON.stringify(args));\nconst lines=(f)=>require('readline').createInterface({input:process.stdin}).on('line',(l)=>{let m;try{m=JSON.parse(l)}catch{return}f(m)});const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');\n${body}`,
  { mode: 0o755 },
);

// 假 claude：guest 报登录失效并改写 .credentials.json；admin 正常返回 JSON（habits / manager / accept）
exe('claude', `
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',email:who+'@example.com'}));process.exit(0)}
if(args.includes('--version')){console.log('2.9.0 (Claude Code)');process.exit(0)}
lines(m=>{
  if(m.type!=='control_request'){
    if(m.type==='user'){
      const u=require('crypto').randomUUID,sid=u();
      const rawContent=m.message?.content;
      const body=typeof rawContent==='string'?rawContent:Array.isArray(rawContent)?rawContent.map(c=>c.text||'').join('\\n'):JSON.stringify(m);
      const isGuest=who==='guest';
      const bad=isGuest && ST().guestClaudeFails;
      if(bad){
        // 模拟失败的 claude CLI 改写 .credentials.json（复现 12-25 23:06 -> 23:07 抖动根因）
        fs.writeFileSync(path.join(process.env.HOME,'.claude','.credentials.json'),JSON.stringify({claudeAiOauth:{accessToken:'rotated-'+Date.now()}}));
      }
      let text=bad?'Not logged in · Please run /login':'ok';
      if(!bad){
        if(body.includes('"projects":') && body.includes('"said":') && body.includes('"rules":')){
          log('HABITS_RUN');
          text=JSON.stringify({edits:[{section:'通用',line:'接口联调优先返回完整错误码方便排查'}]});
        } else if(body.includes('"title":') && body.includes('"said":') && !body.includes('"history":')){
          log('ACCEPT_RUN ' + (body.includes('DRAFT_TEST') ? 'DRAFT' : 'OTHER'));
          text=JSON.stringify({need:true,kind:'check',basis:'请做一版交互稿让我定稿'});
        } else if(body.includes('"history":')){
          log('MANAGER_RUN ' + (body.includes('DRAFT_TEST') ? 'DRAFT' : 'OTHER'));
          text=JSON.stringify({action:'done',reason:'已按要求交付本地交互稿'});
        } else {
          text='已处理完成';
        }
      }
      out({type:'system',subtype:'init',session_id:sid,uuid:u(),cwd:process.cwd(),tools:[],mcp_servers:[],model:'claude-opus-5-6',permissionMode:'default',slash_commands:[],apiKeySource:'none',output_style:'default',skills:[],plugins:[]});
      out({type:'assistant',session_id:sid,uuid:u(),parent_tool_use_id:null,...(bad?{error:'authentication_failed'}:{}),message:{id:'m'+Date.now(),type:'message',role:'assistant',model:'claude-opus-5-6',content:[{type:'text',text}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}});
      out({type:'result',subtype:'success',is_error:bad,result:text,session_id:sid,uuid:u(),duration_ms:1,duration_api_ms:0,num_turns:1,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},modelUsage:{},permission_denials:[]});
    }
    return;
  }
  const s=m.request.subtype;
  let response={commands:[],models:[],account:{},output_style:'default',available_output_styles:[]};
  if(s==='get_usage'){
    const ok=who==='admin';
    response={rate_limits_available:ok,subscription_type:'max',rate_limits:ok?{five_hour:{utilization:10,resets_at:new Date(Date.now()+3*36e5).toISOString()},seven_day:{utilization:20,resets_at:new Date(Date.now()+72*36e5).toISOString()}}:null};
  }
  out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}});
});`);

// 假 codex：app-server 回 rateLimits；exec --json 回真实工人事件（交付 MP4 / 交互稿）
exe('codex', `
if(args.includes('--version')){console.log('codex-cli 0.177.1');process.exit(0)}
if(args[0]==='app-server'){
  lines(m=>{
    if(m.method==='account/rateLimits/read'){
      out({id:m.id,result:{rateLimits:{limitId:'codex',planType:'plus',primary:{usedPercent:15,windowDurationMins:300,resetsAt:Math.floor((Date.now()+2*36e5)/1000)},secondary:{usedPercent:10,windowDurationMins:10080,resetsAt:Math.floor((Date.now()+9e7)/1000)}}}});
    } else if(m.id!==undefined){
      out({id:m.id,result:{}});
    }
  });
  return;
}
let input='';
process.stdin.on('data',d=>input+=d);
process.stdin.on('end',()=>{
  out({type:'thread.started',thread_id:'thr-1'});
  out({type:'turn.started'});
  let reply=JSON.stringify({status:'done',message:'已完成',waiting_for:null,goal_done:true,options:[],expires_in_sec:null,endpoint:'local',tests:null,commit:null,goal:null,deliverables:[],remember:[]});
  if(input.includes('MP4_TEST')){
    reply=JSON.stringify({status:'done',message:'已交付验收视频',waiting_for:null,goal_done:true,options:[],expires_in_sec:null,endpoint:'local',tests:null,commit:null,goal:null,deliverables:[{path:'accept-demo.mp4',caption:'无ffmpeg验收录屏'}],remember:[]});
  } else if(input.includes('DRAFT_TEST')){
    const v=ST().draftVer;
    const htmlPath=path.join(process.cwd(),'draft-v'+v+'.html');
    fs.writeFileSync(htmlPath,'<!doctype html><html><head><title>撤离规则交互稿</title></head><body><h1>v'+v+'</h1><button onclick="this.textContent=1">试玩</button></body></html>');
    reply=JSON.stringify({status:'done',message:'已交付交互稿 v'+v,waiting_for:null,goal_done:true,options:[],expires_in_sec:null,endpoint:'local',tests:null,commit:null,goal:null,deliverables:[{path:'draft-v'+v+'.html',title:'撤离规则交互稿',caption:'v'+v}],remember:[]});
  }
  out({type:'item.completed',item:{id:'i1',type:'agent_message',text:reply}});
  out({type:'turn.completed',usage:{input_tokens:10,output_tokens:10}});
});`);

exe('security', `process.exit(44);`);
exe('curl', `process.exit(7);`);

// 初始凭据
fs.writeFileSync(path.join(adminHome, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'admin-tok' } }));
fs.writeFileSync(path.join(adminHome, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'admin-u' } }));
fs.writeFileSync(path.join(guestHome, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'guest-tok-0' } }));
fs.writeFileSync(path.join(guestHome, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'guest-u' } }));
fs.writeFileSync(path.join(guestHome, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'codex-tok', refresh_token: 'r', account_id: 'g1' } }));
fs.writeFileSync(path.join(guestHome, '.codex', 'models_cache.json'), JSON.stringify({ models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'].map((slug, i) => ({ slug, priority: i, visibility: 'list' })) }));

fs.writeFileSync(path.join(TMP, 'nofetch.mjs'), `const real=globalThis.fetch;globalThis.fetch=async(u,i)=>{const s=String(u?.url??u);if(s.startsWith('http://127.0.0.1'))return real(u,i);
if(s.startsWith('https://api.anthropic.com/v1/models'))return new Response(JSON.stringify({data:['claude-opus-5-6','claude-sonnet-5-5','claude-haiku-5-5'].map(id=>({id}))}));
if(s.includes('codex/models'))return new Response('{}',{status:401});
return new Response('{"error":{"type":"authentication_error"}}',{status:401,headers:{'content-type':'application/json'}})};`);

let relay, adminAgent, guestAgent, log = '';
const stop = (p) => new Promise((r) => { if (!p || p.exitCode !== null) return r(); p.once('exit', r); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 5000).unref(); });
const api = async (url, token, body) => {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, headers: res.headers, json: () => res.json(), buf: async () => Buffer.from(await res.arrayBuffer()) };
};

const basePath = `${bin}:${path.dirname(process.execPath)}`; // 刻意不含系统 /opt/homebrew/bin 等，确保无 ffmpeg
const relayEnv = {
  ...process.env, PATH: basePath, TMPDIR: TMP, LANG: 'zh_CN.UTF-8',
  PORT: String(port), DATA_DIR: data, RELAY_SECRET: 's'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-admin-123456',
  AUTO_UPDATE_AGENTS: '0',
  AUTHHOLD_AVOID_MS: '60000',
  QUOTA_SWITCH_SETTLE_MS: '500', QUOTA_SWITCH_TICK_MS: '500', QUOTA_SWITCH_NOTICE_GAP_MS: '100',
  QUOTA_SWITCH_LOGIN_FLAP_MS: '600000', QUOTA_SWITCH_LOGIN_QUIET_MS: '600000',
  AWEN_HABITS_MS: '1000', AWEN_HABITS_CHECK_MS: '1000', AWEN_HABITS_MIN: '1', AWEN_HABITS_RETRY_MS: '1000',
  AWEN_PATROL_MS: '800', AWEN_PATROL_FRESH_MS: '100', AWEN_PATROL_STOPPED_MS: '100', AWEN_CHECK_BACK_MS: '500',
};

const startRelay = async () => {
  relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'], env: relayEnv });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {}
    await sleep(150);
  }
  throw new Error('relay 启动失败\n' + log);
};

const startAgent = (who, home, token, machineId, machineName, projDir, withCodex) => {
  const cfg = {
    relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId, machineName,
    claudePath: path.join(bin, 'claude'),
    ...(withCodex ? { openai: { codexPath: path.join(bin, 'codex'), codexHome: path.join(home, '.codex') } } : {}),
    dataDir: path.join(home, '.errand'),
    projects: [{ id: 'demo', name: 'MyGame', path: projDir }],
  };
  const cfgPath = path.join(TMP, `cfg-${who}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const { HOME, USERPROFILE, AGY_BIN, NODE_ENV } = testAgentEnv(home, cfgPath);
  const p = spawn(process.execPath, ['--import', 'tsx', '--import', path.join(TMP, 'nofetch.mjs'), 'src/index.ts', cfgPath], {
    cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: basePath, HOME, USERPROFILE, AGY_BIN, NODE_ENV, TMPDIR: TMP, LANG: 'zh_CN.UTF-8', USER: who, WHO: who,
      ERRAND_HOME: path.join(home, '.errand'), ERRAND_SECRETS_DIR: path.join(home, '.errand-secrets'),
      ERRAND_SESSION_HOST: '0', LOGIN_WATCH_MS: '500', FFMPEG_PATH: path.join(TMP, 'no-ffmpeg'),
    },
  });
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  return p;
};

const connectWs = async (username, password) => {
  const login = await (await api('/api/login', null, { username, password })).json();
  assert.ok(login.token, `${username} 登录失败: ${JSON.stringify(login)}`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const st = { token: login.token, ws, sup: null, tasks: new Map(), boards: new Map(), sessions: new Map(), events: new Map(), machines: new Map(), memory: '', rq: 0, waits: new Map() };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'reply') return st.waits.get(m.reqId)?.(m);
    if (m.t === 'supervisor') st.sup = m.supervisor;
    if (m.t === 'tasks') for (const t of m.tasks) st.tasks.set(t.id, t);
    if (m.t === 'task_board') for (const [id, b] of Object.entries(m.states ?? {})) st.boards.set(id, b);
    if (m.t === 'sessions') for (const s of m.sessions) st.sessions.set(s.id, s);
    if (m.t === 'session') st.sessions.set(m.session.id, m.session);
    if (m.t === 'machines') for (const x of m.machines) st.machines.set(x.id, x);
    if (m.t === 'machine') st.machines.set(m.machine.id, m.machine);
    if (m.t === 'memory' && typeof m.text === 'string') st.memory = m.text;
    if (m.t === 'events' || m.t === 'history') {
      const arr = st.events.get(m.sessionId) ?? [];
      arr.push(...(m.events ?? []));
      st.events.set(m.sessionId, arr);
    }
  };
  await new Promise((r) => (ws.onopen = r));
  const req = async (m) => {
    const reqId = `r${++st.rq}`;
    const p = new Promise((r) => st.waits.set(reqId, r));
    ws.send(JSON.stringify({ ...m, reqId }));
    const r = await Promise.race([p, sleep(20_000).then(() => ({ ok: false, error: '超时' }))]);
    assert.ok(r.ok, `${username} ${m.t}: ${r.error}`);
    return r.data;
  };
  return { st, req };
};

const until = async (fn, what, ms = 30_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`等不到：${what}\ncalls:\n${calls().slice(-2000)}\nlog:\n${log.slice(-3000)}`);
};

const ok = (s) => console.log('✔', s);
let adminC, guestC;

try {
  await startRelay();
  adminC = await connectWs('admin', 'pw123456');
  // 创建 guest 账号并取电脑令牌（与 e2e-peer-switch-real.mjs 一致）
  const invite = (await (await api('/api/admin/invites', adminC.st.token, {})).json()).token;
  assert.ok(invite, '创建邀请码失败');
  const signedUp = await (await api('/api/signup', null, { invite, username: 'guest', password: 'pw123456' })).json();
  assert.ok(signedUp.token, 'guest 注册失败');
  const guestTok = (await (await api('/api/machines', signedUp.token, { machineId: 'guest-win', machineName: 'Guest Win' })).json()).token;
  assert.ok(guestTok, 'guest 电脑令牌生成失败');
  guestC = await connectWs('guest', 'pw123456');

  adminAgent = startAgent('admin', adminHome, 'agtok-admin-123456', 'admin-mac', 'Admin Mac', adminProj, false);
  guestAgent = startAgent('guest', guestHome, guestTok, 'guest-win', 'Guest Win', guestProj, true);
  await until(() => adminC.st.machines.get('admin-mac')?.online && guestC.st.machines.get('guest-win')?.online, '两台电脑端连上');
  await until(() => calls().includes('admin:claude') && calls().includes('guest:codex'), '两台电脑端上报模型');

  // admin 共享 claude-opus-5-6 给 guest（until_revoked 自动生效），guest 把它选为 Awen 共享模型（peerModel）
  const offerRes = await until(() => adminC.req({ t: 'peer_offer', member: 'guest', machineId: 'admin-mac', model: 'claude-opus-5-6', authorization: 'until_revoked' }).catch(() => null), 'peer_offer 授权');
  const offerId = offerRes.id || offerRes.ids?.[0];
  assert.ok(offerId, `peer_offer 未返回 id: ${JSON.stringify(offerRes)}`);
  await guestC.req({ t: 'set_supervisor', model: `peer:${offerId}`, leadModel: 'claude-sonnet-5-5' });
  ok('已搭建双账号隔离环境（guest 本机 Claude 失效 + 有 Codex + 借用 admin 共享模型 + 无 ffmpeg）');

  // ---- 场景 1A：guest 本机 Claude 跑活报登录失效并改写凭据 -> 换走发 1 条通知，不因凭据改写抖动切回刷屏 ----
  const failTask = await guestC.req({ t: 'task_create', projectId: 'guest-win/demo', title: '触发登录失效', text: '测试 Claude 登录' });
  await until(() => guestC.st.sup?.settings?.quotaSwitch?.slots?.task?.to === 'gpt-6.2-sol', 'Claude 报登录失效后自动切到 Codex');
  const supEvents = () => guestC.st.events.get(guestC.st.sup?.id) ?? [];
  const loginNotices = () => supEvents().filter((e) => e.kind === 'sup_msg' && /登录/.test(e.title ?? ''));
  await until(() => loginNotices().length === 1, '收到第 1 条登录失效通知');
  // 等超过 5 个 LoginWatch tick（LOGIN_WATCH_MS=500ms）+ 多个 quotaSwitch tick：不应误判“登录恢复”
  await sleep(3500);
  assert.equal(guestC.st.sup?.settings?.quotaSwitch?.slots?.task?.to, 'gpt-6.2-sol', 'CLI 改写凭据不应误切回 Claude');
  assert.equal(loginNotices().length, 1, '不应出现登录恢复/失效来回刷屏');
  ok('场景 1A 通过：失败 CLI 改写凭据不再引发登录状态抖动与聊天刷屏');

  // ---- 场景 1B：guest 发话触发 habitsCheck -> 跳过失效本机 Claude，走 admin 共享模型（peer_awen habits）并写进规矩 ----
  // 写入一条用户话让 habitsSaid 达到 minNew=1（用普通会话消息）
  const mp4Task = await guestC.req({ t: 'task_create', projectId: 'guest-win/demo', title: 'MP4_TEST 无ffmpeg验收视频', text: 'MP4_TEST 录个验收视频交给我' });
  await until(() => calls().includes('admin:claude HABITS_RUN'), 'habits 自动走 admin 共享模型运行', 25_000);
  await until(() => {
    const memDir = path.join(data, 'memory');
    if (!fs.existsSync(memDir)) return false;
    return fs.readdirSync(memDir).some((f) => f.endsWith('.json') && fs.readFileSync(path.join(memDir, f), 'utf8').includes('接口联调优先返回完整错误码方便排查'));
  }, 'habits 学到的新规矩成功写进 guest 规矩');
  assert.ok(!calls().includes('guest:claude HABITS_RUN'), 'habits 未死磕 guest 失效 Claude');
  ok('场景 1B 通过：habits 自动兜底到共享模型跑通并成功写入新规矩');

  // ---- 场景 3：无 ffmpeg 电脑交付标准 MP4 验收视频 -> 快照直传 + relay 存副本 + Range 206 可播 ----
  const mp4Sid = mp4Task.task.sessionIds[0];
  guestC.st.ws.send(JSON.stringify({ t: 'subscribe', sessionId: mp4Sid }));
  const deliverEv = await until(() => (guestC.st.events.get(mp4Sid) ?? []).find((e) => e.kind === 'deliver' && e.items?.some((i) => i.kind === 'video')), '收到 MP4 deliver 事件');
  const vid = deliverEv.items.find((i) => i.kind === 'video');
  assert.ok(vid.id, 'video deliverable 有 id');
  assert.equal(vid.width, 1280);
  assert.equal(vid.height, 720);
  assert.equal(vid.duration, 14.5);
  const signed = await (await api('/api/media/sign', guestC.st.token, { ids: [vid.id] })).json();
  assert.ok(signed.urls?.[vid.id]?.file, '签出 file 链接');
  assert.equal(signed.urls?.[vid.id]?.poster, undefined, '无 poster 时不签出断链 poster');
  // 验证 Range 请求直接 206 返回 MP4 字节（不卡 202 preparing）
  const rangeRes = await fetch(`http://127.0.0.1:${port}${signed.urls[vid.id].file}`, { headers: { range: 'bytes=0-15' } });
  assert.equal(rangeRes.status, 206, 'MP4 Range 请求应返回 206');
  assert.equal(rangeRes.headers.get('content-type'), 'video/mp4');
  const head16 = Buffer.from(await rangeRes.arrayBuffer());
  assert.deepEqual(head16, MP4_BYTES.subarray(0, 16), '返回的 MP4 字节与原文件一致');
  ok('场景 3 通过：缺 ffmpeg 时 MP4 验收视频直传交付、解析宽高时长、Range 206 可直接播放');

  // ---- 场景 2：已划掉（dismiss_pending）的旧卡不再被后台 patrol / checkBack / accept 翻回 ----
  const draftTask = await guestC.req({ t: 'task_create', projectId: 'guest-win/demo', title: 'DRAFT_TEST 撤离规则交互稿', text: 'DRAFT_TEST 请做一版交互稿让我定稿' });
  const draftSid = draftTask.task.sessionIds[0];
  guestC.st.ws.send(JSON.stringify({ t: 'subscribe', sessionId: draftSid }));
  await until(() => guestC.st.sessions.get(draftSid)?.pending?.kind === 'decision', '交互稿弹出等你定稿卡片');
  // 用户划掉卡片
  guestC.st.ws.send(JSON.stringify({ t: 'dismiss_pending', sessionId: draftSid }));
  await until(() => !guestC.st.sessions.get(draftSid)?.pending, '划掉后 pending 清空');
  await until(() => (guestC.st.boards.get(draftTask.task.id) ?? guestC.st.tasks.get(draftTask.task.id)?.board)?.on === 'parked', '看板状态切换为 parked（已划掉）');
  const beforeCalls = calls().split('\n').filter((l) => l.includes('MANAGER_RUN DRAFT') || l.includes('ACCEPT_RUN DRAFT')).length;
  // 等足够长的时间让 patrolOnce (800ms) 和 managerCheckBackTick 跑多轮（checkBackMs=500ms）
  await sleep(3000);
  assert.equal(guestC.st.sessions.get(draftSid)?.pending, undefined, '划掉后后台严禁把旧卡重新翻回待你处理');
  const afterCalls = calls().split('\n').filter((l) => l.includes('MANAGER_RUN DRAFT') || l.includes('ACCEPT_RUN DRAFT')).length;
  assert.equal(afterCalls, beforeCalls, `划掉静默期间不应对该事项重复调用 manager/accept\ncalls=${calls().split('\n').filter(l => /RUN/.test(l)).join('\n')}\nlog=${log.slice(-2000)}`);
  // 用户重新发话 -> 产生 v2 新进展 -> 恢复正常弹出 v2 定稿卡
  writeState({ guestClaudeFails: true, draftVer: 2 });
  guestC.st.ws.send(JSON.stringify({ t: 'send', sessionId: draftSid, text: 'DRAFT_TEST 再改一版 v2 给我定稿' }));
  await until(() => guestC.st.sessions.get(draftSid)?.pending?.text?.includes('v2'), '用户重新发话产生新进展后，新卡正常弹出');
  ok('场景 2 通过：已划掉卡片在无新进展时永不翻回，用户重新交互后恢复正常');

  console.log('\nE2E ALL 3 FIXES PASS');
} catch (err) {
  console.error('✘ E2E FAILED:', err);
  process.exitCode = 1;
} finally {
  adminC?.st.ws.close();
  guestC?.st.ws.close();
  await Promise.all([stop(adminAgent), stop(guestAgent), stop(relay)]);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
}
