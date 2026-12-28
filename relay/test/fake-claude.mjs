// 假的 Claude 命令行（不花额度，给真电脑端的端到端测试用）：提示里有 HOLD-<名字> 就一直“干活”，直到出现 <TMP>/go-<名字>；
// 每次开始 / 结束记一行到 <TMP>/runs.log（start|end 名字 pid），跑没跑、跑了几次按它算。另写 <TMP>/nofetch.mjs：用 --import 带上后外网一律不出去。
import fs from 'node:fs';
import path from 'node:path';

export function writeFakeClaude(TMP, home) {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
fs.writeFileSync(path.join(TMP, 'claude'), `#!${process.execPath}
const fs=require('fs'),path=require('path');const args=process.argv.slice(2),TMP=${JSON.stringify(TMP)};const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');let live='';
const ev=(k)=>fs.appendFileSync(path.join(TMP,'runs.log'),[k,live,process.pid].join(' ')+'\\n');const end=()=>{if(live){ev('end');live=''}};
process.on('SIGTERM',()=>{end();process.exit(0)});
const parent=process.ppid;setInterval(()=>{if(process.ppid!==parent){end();process.exit(0)}},200).unref();
const hold=(t,done)=>{const h=/HOLD-(\\w+)/.exec(t);if(!h)return done();live=h[1];ev('start');const i=setInterval(()=>{if(fs.existsSync(path.join(TMP,'go-'+live))){clearInterval(i);end();done()}},100)};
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
 out({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}})});`, { mode: 0o755 });
// 外网一律不出去
fs.writeFileSync(path.join(TMP, 'nofetch.mjs'), `const real=globalThis.fetch;globalThis.fetch=async(u,i)=>{const s=String(u?.url??u);if(s.startsWith('http://127.0.0.1'))return real(u,i);
if(s.startsWith('https://api.anthropic.com/v1/models'))return new Response(JSON.stringify({data:['claude-opus-5-6'].map(id=>({id}))}));
return new Response('{"error":{"type":"authentication_error"}}',{status:401,headers:{'content-type':'application/json'}})};`);
  return path.join(TMP, 'claude');
}

export function fakeRuns(TMP) {
  const f = path.join(TMP, 'runs.log');
  const runs = () => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split(' ')) : []);
  return {
    /** 正在跑的进程号（没在跑就是 undefined） */
    live: (n) => { let pid; for (const [k, x, p] of runs()) if (x === n) pid = k === 'start' ? p : undefined; return pid; },
    count: (n) => runs().filter(([k, x]) => k === 'start' && x === n).length,
    go: (n) => fs.writeFileSync(path.join(TMP, 'go-' + n), ''),
  };
}
