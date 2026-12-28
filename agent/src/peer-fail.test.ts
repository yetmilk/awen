import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config';
import { codexFail } from './peer-fail';
import { PeerFail } from './peer-gemini';
import { peerModel } from './peer-model';
import { PeerAgent } from './collaboration';
import { Runner } from './runner';
import { isPeerCut } from '../../shared/collaboration';

test('借出方 Claude 5 小时额度用完：告诉对方是额度、几点恢复，不说成笼统的没跑成', { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const claudePath = path.join(dir, 'claude'), until = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(claudePath, `#!/usr/bin/env node
    const send = value => console.log(JSON.stringify(value));
    if (process.argv[2] === 'auth') { send({ loggedIn:true, apiProvider:'firstParty', authMethod:'claude.ai' }); process.exit(0); }
    require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.type === 'control_request') send({ type:'control_response', response:{ subtype:'success', request_id:m.request_id, response:{} } });
      if (m.type !== 'user') return;
      send({ type:'rate_limit_event', rate_limit_info:{ status:'rejected', resetsAt:${until}, rateLimitType:'five_hour' }, uuid:'u', session_id:'test' });
      send({ type:'result', subtype:'success', is_error:true, result:"You've hit your 5-hour limit · resets 12:30am (Asia/Taipei)", session_id:'test' });
    });
  `, { mode: 0o700 });
  const abort = new AbortController();
  t.after(() => abort.abort());
  await assert.rejects(peerModel({ claudePath } as AgentConfig, { active: { id: 'default', label: '某账号', env: { PATH: process.env.PATH, HOME: dir } } } as never,
    'opus', 'x', abort, async () => ({ text: '' })), (e: Error) => e instanceof PeerFail && /Claude 额度.*预计 .*恢复/.test(e.message) && !/某账号/.test(e.message));
});

test('Codex 的额度、登录、网络各说各的；认不出来的不外传', () => {
  assert.match(codexFail("Codex：You've hit your usage limit").message, /Codex 额度/);
  assert.match(codexFail('Codex 登录失效：401').message, /重新登录/);
  assert.match(codexFail('连不上 OpenAI：x').message, /连不上/);
  assert.ok(!(codexFail('Codex：/Users/me/secret') instanceof PeerFail));
});

test('还在准备工作目录时断线：也带上断线原因；没断线的没有', () => {
  const jobs: { peerCut?: () => string | undefined }[] = [], stopped: string[] = [];
  const agent = new PeerAgent({ enqueue: (j: (typeof jobs)[number]) => void jobs.push(j), stop: (s: string) => void stopped.push(s) } as never, () => {}, async () => '');
  agent.receive({ t: 'peer_prepare', turn: 't', sessionId: 's', projectId: 'p' });
  assert.equal(jobs[0].peerCut?.(), undefined);
  agent.disconnected();
  assert.deepEqual(stopped, []);
  agent.receive({ t: 'peer_held', turns: [] });
  assert.deepEqual(stopped, ['s']);
  assert.ok(isPeerCut(jobs[0].peerCut?.() ?? ''));
});

test('真的 Runner：协作跑着时断线，先报断线原因、再报 error；用户点停止、已经交了结果的不算断线', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-cut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const how of ['cut', 'stop', 'stop+cut', 'end+cut']) {
    const events: { kind: string; state?: string; message?: string }[] = [];
    const runner = new Runner({ projects: [{ id: 'p', name: 'p', path: dir }] } as never, { canFailover: false } as never, (_, e) => void events.push(e as never));
    let ready = () => {};
    const on = new Promise<void>(r => (ready = r));
    const agent = new PeerAgent(runner, m => { if (m.t === 'peer_ready') ready(); }, async () => '');
    agent.receive({ t: 'peer_prepare', turn: 't', sessionId: 's' + how, projectId: 'p' });
    await on;
    if (how === 'end+cut') agent.receive({ t: 'peer_end', turn: 't', text: '做完了' }); // 结果到了、还在收尾时断线：结果不丢，不重跑
    if (how.startsWith('stop')) runner.stop('s' + how);
    if (how.endsWith('cut')) { agent.disconnected(); agent.receive({ t: 'peer_held', turns: [] }); }
    for (let i = 0; i < 200 && !events.some(e => e.kind === 'status' && e.state !== 'running'); i++) await new Promise(r => setTimeout(r, 20));
    const tail = events.filter(e => e.kind === 'error' || e.kind === 'status').slice(1);
    assert.deepEqual(tail.map(e => e.state ?? isPeerCut(e.message!)), how === 'cut' ? [true, 'error'] : how === 'end+cut' ? ['idle'] : ['stopped'], how);
    if (how === 'end+cut') assert.ok(events.some(e => e.kind === 'text'));
  }
});
