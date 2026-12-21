// node relay/test/e2e-switching.mjs relay （真 relay，模拟电脑端与客户端，不用真实模型）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-model-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_RESUME_TICK_MS: '30', AUTO_RESUME_FAILOVER_MS: '40' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] ?? 'relay', env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', d => log += d);
relay.stderr.on('data', d => log += d);
const sockets = [];
async function connect(role, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=${role}&token=${token}`);
  sockets.push(ws);
  const messages = [];
  ws.onmessage = e => messages.push(JSON.parse(e.data));
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  return {
    send: m => ws.send(JSON.stringify(m)),
    queued: (t, pred) => messages.filter(m => m.t === t && pred(m)),
    async next(t, pred = () => true) {
      for (let i = 0; i < 250; i++) {
        const j = messages.findIndex(m => m.t === t && pred(m));
        if (j !== -1) return messages.splice(j, 1)[0];
        await sleep(20);
      }
      throw new Error(`没有收到 ${t}\n${log.slice(-1500)}`);
    },
  };
}
try {
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(base + '/api/version'); break; } catch { await sleep(100); }
  }
  const { token } = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: env.RELAY_PASSWORD }) })).json();
  const a = await connect('agent', env.RELAY_AGENT_TOKEN);
  const features = ['supervisor', 'secretary', 'providers', 'claude_accounts', 'auto_resume', 'codex_worker', 'secretary_codex', 'readonly_query', 'readonly_codex', 'codex_fallback', 'sup_memory'];
  a.send({ t: 'hello', machine: { id: 'pc', name: 'PC' }, running: [], features, projects: [{ id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }] });
  a.send({ t: 'synced' });
  const gpt = 'gpt-6.2-sol';
  const openai = { id: 'openai', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', models: [{ id: 'gpt-image-2', kind: 'image' }, { id: gpt, kind: 'text' }] }] };
  a.send({ t: 'providers', providers: [{ id: 'claude', ready: true }, openai] });
  const c = await connect('client', token);
  const done = (r, extra) => a.send({ t: 'sup_done', roundId: r.roundId, ok: true, model: r.model, text: '已回答', ...extra });
  const sec = text => { c.send({ t: 'sup_send', text }); return a.next('sup_run', x => x.role === 'secretary'); };
  const quota = until => ({ ok: false, error: '额度或请求频率已达上限', quota: { until } });

  const action = async (target, act, patch={}) => {
    const reqId = Math.random().toString(36);
    c.send({ t:'switch_policy',reqId, ...target,action:act,...patch });
    return c.next('reply',r=>r.reqId===reqId);
  };
  const task = async (id,pred) => (await c.next('tasks',m=>m.tasks.some(t=>t.id===id&&pred(t)))).tasks.find(t=>t.id===id);
  const normal = await sec('第一次请求');
  done(normal, quota(Date.now()+60000));
  const paused = (await c.next('supervisor', r=>r.supervisor.switchWait?.backup === gpt)).supervisor;
  assert.equal(paused.settings.switching.claude,'ask');
  const ticket={waitId:paused.switchWait.id};
  assert.ok((await action({sessionId:paused.id},'once',ticket)).ok);
  const handoff=await a.next('sup_run');
  assert.equal(handoff.model,gpt);
  assert.equal(handoff.claudeFallback,'subscription');
  assert.equal((await action({sessionId:paused.id},'once',ticket)).ok,false);
  done(handoff);
  console.log('✔ 新用户先询问，Awen 仅这次接手，旧选择不能重复使用');

  c.send({ t:'create_session',reqId:'work',projectId:'pc/chat',text:'只查构建记录',model:'opus' });
  const s=(await c.next('session',m=>m.session.fixedModel&&m.session.switchWait)).session;
  assert.ok(!s.switchWait.backup);
  assert.equal(s.queued.length,1);
  assert.ok((await action({sessionId:s.id},'follow')).ok);
  // 恢复跟随：按全局设置先问你，选了“仅这次”才交给 GPT
  const asked=(await c.next('session',m=>m.session.id===s.id&&!m.session.fixedModel&&m.session.switchWait?.backup===gpt)).session;
  assert.ok((await action({sessionId:s.id},'once',{waitId:asked.switchWait.id})).ok);
  const work=await a.next('run',r=>r.sessionId===s.id);
  assert.equal(work.model,gpt);
  assert.equal(work.claudeFallback,'subscription');
  assert.match(work.text,/只查构建记录/);
  console.log('✔ 固定型号的会话不自动换，恢复跟随后只发原始消息');
  a.send({ t:'event',sessionId:s.id,event:{kind:'status',state:'running'} });
  a.send({ t:'event',sessionId:s.id,event:{kind:'status',state:'idle'} });
  // 事项的执行会话在等模型时你暂停了事项：之后账号恢复也不能把它叫醒
  c.send({ t:'task_create',reqId:'new',title:'检查日志',text:'查构建状态',projectId:'pc/chat',machineId:'pc' });
  const made=(await c.next('reply',r=>r.reqId==='new')).data.task;
  const id=made.id, ts=made.sessionIds[0];
  await c.next('session',m=>m.session.id===ts&&m.session.switchWait);
  c.send({ t:'task_pause',reqId:'p',taskId:id,pause:true });
  await c.next('reply',r=>r.reqId==='p');
  assert.equal((await action({taskId:id},'once',ticket)).ok,false);
  // A fresh Claude profile is a change in availability, not a reason to reclaim active work.
  a.send({ t:'usage',usage:null,claudeAccounts:{active:'b',rotation:['b'],profiles:[{id:'b',label:'B',auth:'signed_in'}]} });
  await sleep(350);
  assert.equal(a.queued('run',m=>m.sessionId===ts).length,0);
  console.log('✔ 旧接手指令和账号恢复都不能唤醒暂停事项');
  c.send({ t:'send',sessionId:s.id,text:'继续核对构建结果' });
  const sameWorker=await a.next('run',r=>r.sessionId===s.id);
  assert.equal(sameWorker.model,'opus','“仅这次”接手过，首选恢复后回到原型号');
  a.send({ t:'event',sessionId:s.id,event:{kind:'status',state:'running'} });
  a.send({ t:'event',sessionId:s.id,event:{kind:'status',state:'idle'} });
  c.send({ t:'create_session',reqId:'fresh',projectId:'pc/chat',text:'新工人' });
  const fresh=await a.next('run',r=>r.sessionId!==s.id&&r.sessionId!==ts);
  assert.equal(fresh.model,undefined);
  console.log('✔ 首选恢复后原工人回到首选型号，新工人按原分工');
} finally {
  for (const s of sockets) s.close();
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
