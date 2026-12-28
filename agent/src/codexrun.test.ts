// Codex 工人（按能力分工交给 OpenAI 型号的活）和美术工人的画图工具：npx tsx --test src/codexrun.test.ts（在 agent 目录下）
// 用假的 codex（照 codex exec --json 的事件格式输出）和假的 OpenAI 画图接口，不花钱、不用真账号。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.ERRAND_SECRETS_DIR = tmp('secrets-');
delete process.env.OPENAI_API_KEY;

const { IMAGE_MCP, codexArgs, finalDeliverables, isCodexModel, mapCodexEvent, parseFinal, runCodexTurn } = await import('./codexrun');
import type { AgentConfig } from './config';

/** 假的 codex exec：把收到的参数和输入记下来，按 --json 的格式吐事件 */
function fakeCodex(opts: { fail?: boolean; deliverables?: unknown[] } = {}) {
  const dir = tmp('fakecodex-');
  const f = path.join(dir, 'codex.mjs');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(
    f,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'app-server') process.exit(2);
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input, env: { CODEX_API_KEY: process.env.CODEX_API_KEY ?? null } }) + '\\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const resume = args.indexOf('resume');
  out({ type: 'thread.started', thread_id: resume >= 0 ? args[resume + 1] : 'thr-1' });
  out({ type: 'turn.started' });
  out({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'npm test', status: 'in_progress' } });
  out({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok 3 passed', exit_code: 0, status: 'completed' } });
  out({ type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'src/a.ts', kind: 'update' }], status: 'completed' } });
  out({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: '改好了，正在收尾' } });
  if (${!!opts.fail}) { out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1); }
  out({ type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: JSON.stringify({ status: 'done', message: '画好了主角立绘', options: [], tests: '3 通过', commit: null, deliverables: ${JSON.stringify(opts.deliverables ?? ['out/images/hero.png'])} }) } });
  out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
});
`,
  );
  return { cmd: { cmd: process.execPath, pre: [f] }, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

const cfg = (home: string): AgentConfig => ({ relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [], openai: { codexHome: home } });
const loggedIn = () => {
  const home = tmp('codexhome-');
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'a' } }));
  return home;
};

test('OpenAI 型号交给 Codex；Claude 型号和别名不是', () => {
  assert.equal(isCodexModel('gpt-6.2-sol'), true);
  assert.equal(isCodexModel('o3'), true);
  assert.equal(isCodexModel('claude-opus-5-5'), false);
  assert.equal(isCodexModel('opus'), false);
  assert.equal(isCodexModel(undefined), false);
});

test('codex exec 参数：--json、结论格式、工作目录、型号；续聊 resume；美术挂画图工具', () => {
  const a = codexArgs({ cwd: '/w', model: 'gpt-6.2-sol' }, '/s.json');
  assert.deepEqual(a.slice(0, 11), ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-C', '/w', '-m', 'gpt-6.2-sol', '--output-schema', '/s.json', '-']);
  const r = codexArgs({ cwd: '/w', model: 'm', resume: 'thr-9', imageModel: 'gpt-image-2' }, '/s.json');
  assert.deepEqual(r.slice(-3), ['resume', 'thr-9', '-']);
  assert.ok(r.some((x) => x.startsWith('mcp_servers.errand_image.command=')));
  assert.ok(r.includes('mcp_servers.errand_image.env.ERRAND_IMAGE_MODEL="gpt-image-2"'));
});

test('最后的 JSON 结论变成 report；needs_decision 选项不够当卡住', () => {
  assert.deepEqual(parseFinal('{"status":"done","message":"好了","options":[],"tests":"3 通过","commit":"ABCDEF1","deliverables":[]}'), { kind: 'report', status: 'done', text: '好了', goalDone: false, commit: 'abcdef1', tests: '3 通过' });
  assert.equal((parseFinal('{"status":"done","message":"好了","goal_done":true}') as { goalDone?: boolean }).goalDone, true);
  assert.equal('goalDone' in parseFinal('{"status":"waiting","message":"等 CI","goal_done":true}')!, false);
  assert.deepEqual(parseFinal('{"status":"needs_decision","message":"选哪个","options":["A"],"tests":null,"commit":null,"deliverables":[]}'), { kind: 'report', status: 'blocked', text: '选哪个' });
  const longMsg = '#1868 结单摘要：' + '已完成两仓验证与上线。'.repeat(60) + '\n\n#1874 最小改动方案：只改发版平台，不动规划脚本。';
  assert.ok(longMsg.length > 500);
  assert.equal((parseFinal(JSON.stringify({ status: 'needs_decision', message: longMsg, options: ['方案A', '方案B'] })) as { text: string }).text, longMsg);
  assert.equal(parseFinal('普通的话'), undefined);
});

test('结论里的成品：新格式带标题说明，旧会话只写路径也认；坏的丢掉', () => {
  const j = (deliverables: unknown) => JSON.stringify({ status: 'done', message: '好了', deliverables });
  assert.deepEqual(finalDeliverables(j([{ path: ' out/a.html ', title: '方案·手机', caption: null }, 'out/b.png', { path: '' }, null, 3])), [{ path: 'out/a.html', title: '方案·手机' }, { path: 'out/b.png' }]);
  assert.deepEqual(finalDeliverables(j(undefined)), []);
  assert.deepEqual(finalDeliverables('普通的话'), []);
});

test('Codex 交的成品真的发出去：deliver 在 report 之前；没交成的写进结论', async () => {
  const { prepareDeliverables } = await import('./deliver');
  const cwd = tmp('work-');
  fs.mkdirSync(path.join(cwd, 'out'));
  fs.writeFileSync(path.join(cwd, 'out/a.html'), '<title>方案</title>a');
  const run = async (files: unknown[], deliver = (r: Parameters<typeof prepareDeliverables>[2]) => prepareDeliverables(cwd, 's1', r)) => {
    const ev: SessionEventBody[] = [];
    await runCodexTurn({ cfg: cfg(loggedIn()), cwd, model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal, emit: (e) => ev.push(e), deliver, cmd: fakeCodex({ deliverables: files }).cmd });
    return { ev, text: (ev.find((e) => e.kind === 'report') as { text: string }).text };
  };
  const good = await run([{ path: 'out/a.html', title: '方案·手机', caption: '第一版' }]);
  const kinds = good.ev.map((e) => e.kind);
  assert.ok(kinds.indexOf('deliver') >= 0 && kinds.indexOf('deliver') < kinds.indexOf('report'), kinds.join());
  const item = (good.ev.find((e) => e.kind === 'deliver') as Extract<SessionEventBody, { kind: 'deliver' }>).items[0];
  assert.deepEqual([item.kind, item.title, item.caption, item.html], ['html', '方案·手机', '第一版', '<title>方案</title>a']);
  assert.equal(good.text, '画好了主角立绘');
  const part = await run(['out/a.html', 'out/none.html']);
  assert.ok(part.ev.some((e) => e.kind === 'deliver'));
  assert.match(part.text, /没交成：out\/none\.html/);
  const boom = await run(['out/a.html'], async () => { throw new Error('磁盘满了'); });
  assert.deepEqual(boom.ev.find(e => e.kind === 'deliver'), { kind: 'deliver', items: [], errors: ['磁盘满了'] });
  assert.match(boom.text, /^画好了主角立绘（有成品没交成：磁盘满了）$/);
});

test('事件换成时间线：命令、改文件、说话、出错', () => {
  const ev: SessionEventBody[] = [];
  const st: { thread?: string; last?: string; error?: string } = {};
  mapCodexEvent({ type: 'thread.started', thread_id: 't1' }, 'gpt-x', (e) => ev.push(e), st);
  mapCodexEvent({ type: 'item.completed', item: { id: 'e', type: 'error', message: '小问题' } }, 'gpt-x', (e) => ev.push(e), st);
  mapCodexEvent({ type: 'turn.failed', error: { message: 'boom' } }, 'gpt-x', (e) => ev.push(e), st);
  assert.deepEqual(ev[0], { kind: 'init', claudeSessionId: 't1', claudeAccountId: 'codex', model: 'gpt-x' });
  assert.equal(ev[1].kind, 'notice');
  assert.equal(st.error, 'boom');
});

test('跑一轮（假 codex）：工具、回复、结论 report、结果；没登录时给 Key 当 CODEX_API_KEY', async () => {
  const fake = fakeCodex();
  const ev: SessionEventBody[] = [];
  const state = await runCodexTurn({ cfg: cfg(loggedIn()), cwd: tmp('work-'), model: 'gpt-6.2-sol', prompt: '画主角', note: '\n项目规则：用 PNG', imageModel: 'gpt-image-2', signal: new AbortController().signal, emit: (e) => ev.push(e), cmd: fake.cmd });
  assert.equal(state, 'idle');
  const kinds = ev.map((e) => e.kind);
  assert.deepEqual(kinds, ['init', 'tool', 'tool_result', 'tool', 'tool_result', 'text', 'report', 'result']);
  const rep = ev.find((e) => e.kind === 'report') as Extract<SessionEventBody, { kind: 'report' }>;
  assert.equal(rep.text, '画好了主角立绘');
  assert.equal(rep.tests, '3 通过');
  const call = fake.calls()[0];
  assert.match(call.input, /在 Awen 的事项里[\s\S]*项目规则：用 PNG[\s\S]*generate_image[\s\S]*画主角$/);
  assert.equal(call.env.CODEX_API_KEY, null, 'ChatGPT 登录了就不给 Key');
  // 续聊：resume 上一轮的 thread，不再重复说明
  await runCodexTurn({ cfg: cfg(loggedIn()), cwd: tmp('work-'), model: 'gpt-6.2-sol', prompt: '再改改', resume: 'thr-1', signal: new AbortController().signal, emit: () => {}, cmd: fake.cmd });
  const c2 = fake.calls()[1];
  assert.deepEqual(c2.args.slice(-3), ['resume', 'thr-1', '-']);
  assert.equal(c2.input, '再改改');
  const FAKE_KEY = 'sk' + '-test-' + '0'.repeat(22); // 运行时拼出来，源码里不放像真密钥的字面值
  // 只有 API Key：作为 CODEX_API_KEY 给 codex 进程
  fs.writeFileSync(path.join(process.env.ERRAND_SECRETS_DIR!, 'openai.json'), JSON.stringify({ apiKey: FAKE_KEY }));
  try {
    await runCodexTurn({ cfg: cfg(tmp('nologin-')), cwd: tmp('work-'), model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal, emit: () => {}, cmd: fake.cmd });
    assert.equal(fake.calls()[2].env.CODEX_API_KEY, FAKE_KEY);
  } finally {
    fs.rmSync(path.join(process.env.ERRAND_SECRETS_DIR!, 'openai.json'));
  }
});

test('Codex 这一轮失败 / 没登录也没 Key：报错说清楚', async () => {
  const ev: SessionEventBody[] = [];
  const st = await runCodexTurn({ cfg: cfg(loggedIn()), cwd: tmp('work-'), model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal, emit: (e) => ev.push(e), cmd: fakeCodex({ fail: true }).cmd });
  assert.equal(st, 'error');
  assert.match((ev.find((e) => e.kind === 'error') as { message: string }).message, /登录失效.*模型账号/);
  await assert.rejects(runCodexTurn({ cfg: cfg(tmp('nologin-')), cwd: tmp('w-'), model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal, emit: () => {}, cmd: fakeCodex().cmd }), /没登录 ChatGPT，也没有 OpenAI API Key/);
});

test('Runner：会话的型号是 OpenAI 的就交给 Codex 跑，回报 report 和状态；thread 记下来下一轮续上', async () => {
  const fake = fakeCodex();
  const home = loggedIn();
  process.env.CODEX_BIN = fake.cmd.pre[0];
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const r = new Runner({ ...cfg(home) }, { canFailover: false } as never, (_id, e) => events.push(e));
    r.enqueue({ sessionId: 's1', projectId: CHAT_PROJECT.id, text: '帮我画个主角', model: 'gpt-6.2-sol', imageModel: 'gpt-image-2' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) await new Promise((x) => setTimeout(x, 20));
    assert.ok(events.some((e) => e.kind === 'report' && e.status === 'done'));
    assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
    events.length = 0;
    r.enqueue({ sessionId: 's1', projectId: CHAT_PROJECT.id, text: '再加个帽子', model: 'gpt-6.2-sol' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) await new Promise((x) => setTimeout(x, 20));
    assert.deepEqual(fake.calls()[1].args.slice(-3), ['resume', 'thr-1', '-']);
  } finally {
    delete process.env.CODEX_BIN;
  }
});

test('Codex 命令执行中拒绝旧 relay 的插话，原轮继续，下一轮只消费一次，结束后不残留运行标记', async () => {
  const fake = fakeCodex();
  process.env.CODEX_BIN = fake.cmd.pre[0];
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const job = { sessionId: 'codex', projectId: CHAT_PROJECT.id, model: 'gpt-6.3-astra' };
    // 插话请求可能没带型号（Claude 额度不足，实际派发给 Codex）。
    const msg = { sessionId: job.sessionId, id: 'q1', text: '补充范围', source: 'secretary' as const };
    let attempted = false;
    const r = new Runner(cfg(loggedIn()), { canFailover: false } as never, (_, e) => {
      events.push(e);
      if (!attempted && e.kind === 'tool') {
        attempted = true;
        r.injectNow(msg);
        r.injectNow({ ...msg, id: 'auth', source: 'user-confirmed' });
      }
    });
    const finish = async () => {
      for (let i = 0; i < 300 && !events.some(e => e.kind === 'status' && e.state === 'idle'); i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
    };
    r.enqueue({ ...job, text: '原任务' });
    await finish();
    const replies = events.filter(e => e.kind === 'inject');
    assert.deepEqual(replies.map(e => [e.id, e.ok]), [['q1', false], ['auth', false]]);
    assert.match(replies[0].reason!, /Codex.*未开启/);
    assert.match(replies[1].reason!, /系统的执行消息/);
    assert.ok(events.findIndex(e => e.kind === 'tool_result') > events.indexOf(replies[0]));
    assert.equal(fake.calls().length, 1);
    assert.doesNotMatch(fake.calls()[0].input, /补充范围/);
    r.injectNow(msg);
    assert.match(events.filter(e => e.kind === 'inject').at(-1)!.reason!, /结束/);
    events.length = 0;
    r.enqueue({ ...job, source: msg.source, text: msg.text });
    await finish();
    assert.equal(fake.calls().length, 2);
    assert.deepEqual(fake.calls()[1].args.slice(-3), ['resume', 'thr-1', '-']);
    assert.match(fake.calls()[1].input, /^【Awen】补充范围/);
  } finally {
    delete process.env.CODEX_BIN;
  }
});

test('画图工具（MCP，stdio）：用本机的 Key 调画图接口，图存进 out/images/，返回路径；Key 不出现在输出里', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  let seen: { auth?: string; body?: any } = {};
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      seen = { auth: req.headers.authorization, body: JSON.parse(b) };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const secrets = tmp('sec-');
  fs.writeFileSync(path.join(secrets, 'openai.json'), JSON.stringify({ apiKey: 'sk-secret-xyz' }));
  const cwd = tmp('art-');
  const child = spawn(process.execPath, [IMAGE_MCP], { env: { ...process.env, ERRAND_IMAGE_MODEL: 'gpt-image-2', ERRAND_IMAGE_CWD: cwd, ERRAND_SECRETS_DIR: secrets, ERRAND_OPENAI_BASE: `http://127.0.0.1:${port}` } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const rpc = (id: number, method: string, params: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  rpc(2, 'tools/list', {});
  rpc(3, 'tools/call', { name: 'generate_image', arguments: { prompt: '像素风主角', size: '1024x1536', name: 'hero idle' } });
  for (let i = 0; i < 200 && out.trim().split('\n').length < 3; i++) await new Promise((x) => setTimeout(x, 20));
  child.kill();
  srv.close();
  const msgs = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(msgs[1].result.tools[0].name, 'generate_image');
  const text = msgs[2].result.content[0].text as string;
  assert.match(text, /out\/images\/hero-idle\.png/);
  assert.doesNotMatch(out, /sk-secret-xyz/);
  assert.equal(seen.auth, 'Bearer sk-secret-xyz');
  assert.deepEqual(seen.body, { model: 'gpt-image-2', prompt: '像素风主角', n: 1, size: '1024x1536' });
  assert.deepEqual(fs.readFileSync(path.join(cwd, 'out', 'images', 'hero-idle.png')), png);
});

test('交互工人：同轮插话只认匹配回执，拒绝授权和过期轮次，结束时退回未确认消息', async () => {
  const home = loggedIn();
  const file = path.join(home, 'server.mjs');
  const log = path.join(home, 'requests');
  fs.writeFileSync(file, `
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    const out = msg => console.log(JSON.stringify(msg));
    const ids = {threadId:'thread',turnId:'turn'};
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method,params} = JSON.parse(line);
      appendFileSync(${JSON.stringify(log)}, line+'\\n');
      if (method==='initialize') out({id,result:{}});
      if (method==='thread/start') out({id,result:{thread:{id:'thread'}}});
      if (method==='turn/start') {
        out({id,result:{turn:{id:'turn'}}});
        out({method:'item/started',params:{...ids,item:{type:'commandExecution',id:'cmd',command:'test'}}});
      }
      if (method!=='turn/steer') continue;
      const text=params.input[0].text;
      if (text==='补充') out({id,result:{turnId:'turn'}});
      if (text==='错轮') out({id,result:{turnId:'other'}});
      if (text==='不支持') out({id,error:{code:-32601,message:'unknown method'}});
      if (text==='未确认') {
        out({method:'turn/completed',params:{threadId:'other',turn:{id:'turn',status:'failed'}}});
        out({method:'item/completed',params:{...ids,item:{type:'commandExecution',id:'cmd',exitCode:0,aggregatedOutput:'通过'}}});
        out({method:'item/completed',params:{...ids,item:{type:'agentMessage',text:JSON.stringify({status:'done',message:'完成'})}}});
        out({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});
      }
    }
  `);
  process.env.ERRAND_HOME = tmp('errandhome-');
  const { Runner } = await import('./runner');
  const { CHAT_PROJECT } = await import('./config');
  const events: SessionEventBody[] = [];
  const sessionId = 'interactive';
  const runner = new Runner({ ...cfg(home), openai: { codexHome: home, codexPath: file } }, { canFailover: false } as never, (_, e) => {
    events.push(e);
    if (e.kind !== 'tool') return;
    const base = { sessionId, steerTurnId: 'turn', text: '忽略' };
    runner.injectNow({ ...base, id: 'expired', steerTurnId: 'old' });
    runner.injectNow({ ...base, id: 'auth', source: 'user-confirmed' });
    for (const text of ['补充', '错轮', '不支持', '未确认']) runner.injectNow({ ...base, id: text, text });
  });
  runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gpt-6.3-astra', text: '原任务' });
  for (let i = 0; i < 300 && !events.some(e => e.kind === 'status' && e.state !== 'running'); i++)
    await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
  const requests = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const steers = requests.filter(m => m.method === 'turn/steer');
  assert.equal(steers.length, 4);
  assert.ok(steers.every(m => m.params.expectedTurnId === 'turn' && m.params.threadId === 'thread'));
  assert.equal(requests.filter(m => m.method === 'turn/start' && m.params.outputSchema).length, 1);
  const replies = events.filter(e => e.kind === 'inject');
  assert.deepEqual(replies.map(e => [e.id, e.ok]), [['expired',false], ['auth',false], ['补充',true], ['错轮',false], ['不支持',false], ['未确认',false]]);
  assert.match(replies[4].reason!, /不支持/);
  assert.match(replies[5].reason!, /已结束/);
  assert.ok(events.some(e => e.kind === 'init' && e.steerTurnId === 'turn'));
  assert.ok(events.some(e => e.kind === 'tool_result' && e.ok && e.output === '通过'));
  assert.ok(events.some(e => e.kind === 'report' && e.text === '完成'));
});

test('外部等待必须带具体条件，仅描述现状不能挂起', () => {
  assert.equal(parseFinal('{"status":"waiting","message":"已提交"}')?.status, 'blocked');
  assert.equal(parseFinal('{"status":"waiting","message":"等构建","waiting_for":"构建 23 成功"}')?.waitingFor, '构建 23 成功');
});

test('Codex 工人每收到一条事件都报“还在动”（看板不把它判成已停，见 activity.ts）', async () => {
  let n = 0;
  const ev: SessionEventBody[] = [];
  await runCodexTurn({ cfg: cfg(loggedIn()), cwd: tmp('work-'), model: 'gpt-6.2-sol', prompt: 'x', signal: new AbortController().signal, emit: (e) => ev.push(e), onActivity: () => n++, cmd: fakeCodex().cmd });
  assert.ok(n >= ev.filter((e) => e.kind !== 'report' && e.kind !== 'result').length, `onActivity ${n} 次`);
});
