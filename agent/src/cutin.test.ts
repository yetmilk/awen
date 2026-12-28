// 「立即发送」打断长命令（cutin.ts / codexserver.ts / geminiacp.ts）：npx tsx --test src/cutin.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';
import { CUT_RESULT, ClaudeCutIn, cutText, type Step } from './cutin';
import { runServer, type Steer } from './codexserver';
import { runGeminiAcp } from './geminiacp';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const use = (id: string, command: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const done = (id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });

function claude(over: { interrupt?: () => Promise<unknown>; push?: boolean } = {}) {
  const log: string[] = [];
  const texts: string[] = [];
  const c = new ClaudeCutIn({
    push: (id, text) => (log.push('push ' + id), texts.push(text), over.push ?? true),
    interrupt: () => (log.push('interrupt'), over.interrupt?.() ?? Promise.resolve()),
    lost: (id) => log.push('lost ' + id),
    cutting: (ids, s: Step) => log.push(`cutting ${ids} ${s.command}`),
    graceMs: 30, waitMs: 50,
  });
  return { c, log, texts };
}

test('Claude：命令在跑时先中断、再推消息，并说清楚打断了哪条', async () => {
  const { c, log, texts } = claude();
  c.onMessage(use('t1', 'python -m unittest'));
  c.send('a', '别跑了', true);
  assert.deepEqual(log, [], '先等一下，快做完的不砍');
  await wait(60);
  assert.deepEqual(log, ['cutting a true', 'interrupt', 'push a']);
  assert.match(texts[0], /python -m unittest[\s\S]*打断[\s\S]*别跑了$/);
  assert.ok(c.wasCut('t1'));
});

test('Claude：等的时候命令自己做完了：不算打断它，马上推', async () => {
  const { c, log, texts } = claude();
  c.onMessage(use('t1', 'git status'));
  c.send('a', '改做 B', true);
  c.onMessage(done('t1'));
  await wait(60);
  assert.deepEqual(log, ['interrupt', 'push a']);
  assert.ok(!c.wasCut('t1'));
  assert.doesNotMatch(texts[0], /git status/);
});

test('Claude：不打断的插话扣到命令做完；中间来了要打断的，一起送', async () => {
  const a = claude();
  a.c.onMessage(use('t1', 'sleep'));
  a.c.send('soft', '提醒', false);
  await wait(60);
  assert.deepEqual(a.log, []);
  a.c.onMessage(done('t1'));
  assert.deepEqual(a.log, ['push soft']);
  const b = claude();
  b.c.onMessage(use('t1', 'sleep'));
  b.c.send('soft', '提醒', false);
  b.c.send('hard', '停', true);
  await wait(60);
  assert.deepEqual(b.log, ['cutting soft,hard true', 'interrupt', 'push soft', 'push hard']);
});

test('Claude：还没开口不中断（免得丢掉原任务）；中断没回执也照样送；输入关了报没送到', async () => {
  const a = claude();
  a.c.send('a', 'x', true);
  assert.deepEqual(a.log, ['push a']);
  const b = claude({ interrupt: () => new Promise(() => {}), push: false });
  b.c.onMessage(use('t1', 'sleep'));
  b.c.send('b', 'x', true);
  await wait(150);
  assert.deepEqual(b.log, ['cutting b true', 'interrupt', 'push b', 'lost b']);
});

test('没打断到东西就是普通插话', () => assert.doesNotMatch(cutText('x', []), /打断/));

/** 假的 app-server：两条命令（bg 先开、fg 后开），认 steer / interrupt / terminate */
function fakeCodex(noTerminate = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutin-'));
  const file = path.join(dir, 's.mjs');
  const log = path.join(dir, 'log');
  fs.writeFileSync(file, `
import {createInterface} from 'node:readline'; import {appendFileSync} from 'node:fs';
const out=m=>console.log(JSON.stringify(m)); let n=0;
const item=(m,turnId,item)=>out({method:'item/'+m,params:{threadId:'th',turnId,item}});
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params:p}=JSON.parse(line); appendFileSync(${JSON.stringify(log)},line+'\\n');
  if(method==='initialize') out({id,result:{}});
  if(method==='thread/start') out({id,result:{thread:{id:'th'}}});
  if(method==='turn/start'){ const t='turn'+(++n); out({id,result:{turn:{id:t}}});
    if(n===1){ item('started',t,{type:'commandExecution',id:'bg',command:'dev server',processId:'1'});
      out({method:'thread/tokenUsage/updated',params:{threadId:'th',turnId:t,tokenUsage:{}}});
      item('started',t,{type:'commandExecution',id:'fg',command:'unittest',processId:'2'}); }
    else { item('completed',t,{type:'agentMessage',id:'m',text:'好'}); out({method:'turn/completed',params:{threadId:'th',turn:{id:t,status:'completed'}}}); } }
  if(method==='turn/interrupt'){ out({id,result:{}}); out({method:'turn/completed',params:{threadId:'th',turn:{id:p.turnId,status:'interrupted'}}}); }
  if(method==='thread/backgroundTerminals/terminate') out(${noTerminate} ? {id,error:{code:-32601,message:'unknown'}} : {id,result:{terminated:true}});
}`);
  return { file, reqs: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

for (const old of [false, true]) test(`Codex：停这一轮 + 停正在等的命令（留在后台的不动），同一会话开新一轮${old ? '；旧版停不掉命令时告诉它' : ''}`, async () => {
  const f = fakeCodex(old);
  const events: SessionEventBody[] = [];
  const items: any[] = [];
  let steer: Steer | undefined;
  const end = await runServer({ cwd: os.tmpdir(), model: 'gpt', signal: new AbortController().signal, emit: (e: SessionEventBody) => events.push(e), onSteer: (s?: Steer) => (steer = s) } as any,
    { cmd: process.execPath, pre: [f.file] }, process.env, [], '原任务', { a: 1 }, undefined, (ev) => {
      items.push(ev);
      if (ev.type === 'item.started' && ev.item.id === 'fg') setTimeout(() => steer!('q', '别跑了', true), 0);
    });
  assert.equal(end, 'completed');
  const r = f.reqs();
  assert.deepEqual(r.filter((m) => /terminate/.test(m.method)).map((m) => m.params.processId), ['2']);
  const starts = r.filter((m) => m.method === 'turn/start');
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1].params.outputSchema, { a: 1 });
  assert.match(starts[1].params.input[0].text, /unittest[\s\S]*别跑了$/);
  assert.equal(/停不掉/.test(starts[1].params.input[0].text), old);
  assert.ok(!r.some((m) => m.method === 'turn/steer'));
  assert.deepEqual(events.filter((e) => e.kind.startsWith('inject')), [{ kind: 'inject_cutting', id: 'q', what: 'command' }, { kind: 'inject', id: 'q', ok: true }]);
  assert.ok(items.some((e) => e.type === 'item.completed' && e.item.id === 'fg' && e.item.aggregated_output === CUT_RESULT));
});

test('Gemini：先 session/cancel 停命令，再在同一会话发新 prompt；停不下来就退回交棒', async () => {
  for (const stuck of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutin-'));
    const file = path.join(dir, 'a.mjs');
    const log = path.join(dir, 'log');
    fs.writeFileSync(file, `
import {createInterface} from 'node:readline'; import {appendFileSync} from 'node:fs';
const out=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m})); let first, n=0;
const up=update=>out({method:'session/update',params:{sessionId:'s',update}});
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params:p}=JSON.parse(line); appendFileSync(${JSON.stringify(log)},line+'\\n');
  if(method==='initialize') out({id,result:{}});
  if(method==='session/new') out({id,result:{sessionId:'s',models:{currentModelId:'g'}}});
  if(method==='session/cancel' && !${stuck}) out({id:first,result:{stopReason:'cancelled'}});
  if(method==='session/prompt'){ if(++n===1){ first=id; up({sessionUpdate:'tool_call',toolCallId:'c',name:'run_command',args:{CommandLine:'unittest'},status:'in_progress'}); }
    else { if(${stuck}) out({id:first,result:{stopReason:'end_turn'}}); up({sessionUpdate:'agent_message_chunk',content:{text:'好'}}); out({id,result:{stopReason:'end_turn'}}); } }
}`);
    const events: SessionEventBody[] = [];
    let steer: Steer | undefined;
    const res = await runGeminiAcp({
      turn: { cwd: dir, model: 'g', signal: new AbortController().signal, onSteer: (s?: Steer) => (steer = s), emit: (e: SessionEventBody) => { events.push(e); if (e.kind === 'tool') setTimeout(() => steer!('q', '别跑了', true), 0); } } as any,
      cmd: { cmd: process.execPath, pre: [file] }, env: process.env, prompt: '原任务', freshPrompt: '原任务', state: {} as any, timeouts: { graceMs: 20, cancelMs: 100 },
    });
    assert.equal(res.outcome, 'completed');
    const reqs = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => /prompt|cancel/.test(m.method));
    assert.deepEqual(reqs.map((m) => m.method), ['session/prompt', 'session/cancel', 'session/prompt']);
    assert.match(reqs[2].params.prompt[0].text, stuck ? /^别跑了$/ : /unittest[\s\S]*别跑了$/);
    assert.deepEqual(events.filter((e) => e.kind.startsWith('inject')), [{ kind: 'inject_cutting', id: 'q', what: 'command' }, { kind: 'inject', id: 'q', ok: true }]);
    if (!stuck) assert.ok(events.some((e) => e.kind === 'tool_result' && !e.ok && e.output === CUT_RESULT));
  }
});

test('Codex：在想的时候点的已收下、还没读到就跑起命令：照样打断，并进新一轮不丢；读到了的不重发', async () => {
  for (const read of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutin-'));
    const file = path.join(dir, 's.mjs');
    const log = path.join(dir, 'log');
    fs.writeFileSync(file, `
import {createInterface} from 'node:readline'; import {appendFileSync} from 'node:fs';
const out=m=>console.log(JSON.stringify(m)); let n=0;
const item=(m,turnId,item)=>out({method:'item/'+m,params:{threadId:'th',turnId,item}});
const fin=(t,status)=>out({method:'turn/completed',params:{threadId:'th',turn:{id:t,status}}});
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params:p}=JSON.parse(line); appendFileSync(${JSON.stringify(log)},line+'\\n');
  if(method==='initialize') out({id,result:{}});
  if(method==='thread/start') out({id,result:{thread:{id:'th'}}});
  if(method==='turn/start'){ const t='turn'+(++n); out({id,result:{turn:{id:t}}}); if(n>1) fin(t,'completed'); }
  if(method==='turn/steer'){ out({id,result:{turnId:'turn1'}}); if(${read}) item('started','turn1',{type:'userMessage',id:'u',content:p.input});
    item('started','turn1',{type:'commandExecution',id:'fg',command:'unittest',processId:'2'}); if(${read}) setTimeout(()=>fin('turn1','completed'),2600); }
  if(method==='turn/interrupt'){ out({id,result:{}}); fin(p.turnId,'interrupted'); }
  if(/terminate/.test(method)) out({id,result:{terminated:true}});
}`);
    const events: SessionEventBody[] = [];
    let first = true;
    await runServer({ cwd: dir, model: 'gpt', signal: new AbortController().signal, emit: (e: SessionEventBody) => events.push(e),
      onSteer: (s?: Steer) => { if (s && first) { first = false; setTimeout(() => s('q', '改做 "B"\n别跑测试', true), 0); } } } as any,
      { cmd: process.execPath, pre: [file] }, process.env, [], '原任务', {}, undefined, () => {});
    const starts = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((m) => m.method === 'turn/start');
    assert.equal(starts.length, read ? 1 : 2);
    if (!read) assert.match(starts[1].params.input[0].text, /unittest[\s\S]*改做 "B"\n别跑测试$/);
    assert.deepEqual(events.filter((e) => e.kind === 'inject'), [{ kind: 'inject', id: 'q', ok: true }]);
  }
});
