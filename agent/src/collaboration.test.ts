import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PeerAgent, PEER_CALL_WAIT, PEER_STOP_TEXT } from './collaboration';
import { agyMcpConfig } from './agywarm';
import { leadCodexArgs } from './leadcodex';
import { peerTools } from './peer-tools';
import type { PeerAgentMessage } from '../../shared/collaboration';

const runner = { enqueue() {}, stop() {} };
const flush = () => new Promise(r => setImmediate(r));

function borrow(tool: string, awen = false) {
  const sent: PeerAgentMessage[] = [];
  const job = (abort: AbortController, call: (n: string, a: Record<string, unknown>) => Promise<unknown>) =>
    new Promise<string>((resolve, reject) => {
      abort.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
      void call(tool, {}).then(r => resolve(JSON.stringify(r)));
    });
  const agent = new PeerAgent(runner as never, m => sent.push(m), (_m, _p, abort, call) => job(abort, call as never), (_msg, abort, call) => job(abort, call as never));
  agent.receive(awen ? { t: 'peer_awen', turn: 't1', model: 'opus', prompt: 'x' } as never : { t: 'peer_model', turn: 't1', model: 'opus', prompt: 'x' });
  return { agent, sent, end: () => sent.filter(m => m.t === 'peer_end') };
}

test('要人确认的工具：115 秒后还在等，不停；10 分钟没确认才停，并说清是等确认超时', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const b = borrow('apply_patch');
    await flush();
    assert.equal(b.sent[0]?.t, 'peer_call');
    mock.timers.tick(PEER_CALL_WAIT.run + 1000);
    await flush();
    assert.equal(b.end().length, 0);
    mock.timers.tick(PEER_CALL_WAIT.review);
    await flush();
    assert.deepEqual(b.end().map(m => (m as { text: string }).text), [PEER_STOP_TEXT.review]);
  } finally { mock.timers.reset(); }
});

test('确认后回来了结果：照常交回', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const b = borrow('run_test');
    await flush();
    mock.timers.tick(5 * 60000);
    const call = b.sent[0] as Extract<PeerAgentMessage, { t: 'peer_call' }>;
    b.agent.receive({ t: 'peer_reply', turn: 't1', call: call.call, text: 'ok' });
    await flush(); await flush();
    const ends = b.end() as { text: string; error?: boolean }[];
    assert.equal(ends.length, 1);
    assert.ok(!ends[0].error);
  } finally { mock.timers.reset(); }
});

test('读文件 115 秒没回：按执行超时停，不说成等确认', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const b = borrow('read_file');
    await flush();
    mock.timers.tick(PEER_CALL_WAIT.run + 1);
    await flush();
    assert.deepEqual(b.end().map(m => (m as { text: string }).text), [PEER_STOP_TEXT.call]);
  } finally { mock.timers.reset(); }
});

test('借给 Awen 的一轮：工具仍按 115 秒算', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const b = borrow('apply_patch', true);
    await flush();
    mock.timers.tick(PEER_CALL_WAIT.run + 1);
    await flush();
    assert.deepEqual(b.end().map(m => (m as { text: string }).text), [PEER_STOP_TEXT.call]);
  } finally { mock.timers.reset(); }
});

test('对方取消：说模型端已停止', async () => {
  const b = borrow('read_file');
  await flush();
  b.agent.receive({ t: 'peer_cancel', turn: 't1' });
  await flush();
  assert.deepEqual(b.end().map(m => (m as { text: string }).text), [PEER_STOP_TEXT.stopped]);
});

test('项目端 WebSocket 断开：按出错结束，断连原因交给 runner 报，不再静默 stopped', async () => {
  const abort = new AbortController();
  let done: Promise<string> | undefined, cut: (() => string | undefined) | undefined;
  const guest = new PeerAgent({
    enqueue(job) {
      cut = job.peerCut;
      done = job.peerRun!(process.cwd(), abort.signal, () => {}, {} as never);
    },
    stop() { abort.abort(); },
  }, () => {}, async () => '');
  guest.receive({ t: 'peer_prepare', turn: 't-disc', sessionId: 's1', projectId: 'p1' });
  await flush();
  guest.disconnected();
  assert.equal(cut?.(), undefined); // 先留着，等服务器说还算不算数
  guest.receive({ t: 'peer_held', turns: [] });
  const state = await done;
  assert.equal(state, 'error');
  assert.equal(cut?.(), PEER_STOP_TEXT.disconnected);
});

test('等人确认的工具：Codex、Gemini 自己的工具超时都比 10 分钟长；不是协作的照旧', () => {
  const need = PEER_CALL_WAIT.review / 1000;
  const names = peerTools.map(t => t.name);
  const codex = (projectPeer: boolean) => Number(/tool_timeout_sec=(\d+)/.exec(leadCodexArgs({ projectPeer, cwd: '/w', model: 'm', mcp: 'x', bridge: { url: 'u', token: 't' }, tools: peerTools }).join(' '))![1]);
  assert.ok(codex(true) > need);
  assert.equal(codex(false), 120);
  const agy = (tools: string[]) => agyMcpConfig({ mcp: 'x', tools }).mcpServers.errand.timeoutSeconds;
  assert.ok(agy(names) > need);
  assert.equal(agy(['create_task']), 180);
});

test('一次发出很多个读取：前面的陆续回来，后面排队的不算超时；真没动静了才停', async () => {
  // node 的模拟计时器里 refresh() 是空操作，这里用真计时、把等待调短
  const run = PEER_CALL_WAIT.run;
  PEER_CALL_WAIT.run = 400;
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
  try {
    const sent: PeerAgentMessage[] = [];
    const ends = () => sent.filter(m => m.t === 'peer_end').map(m => (m as { text: string }).text);
    const agent = new PeerAgent(runner as never, m => sent.push(m), async (_m, _p, abort, call) => {
      await Promise.all([1, 2, 3].map(() => call('search_files', {})));
      abort.signal.throwIfAborted();
      return 'done';
    });
    agent.receive({ t: 'peer_model', turn: 't1', model: 'opus', prompt: 'x' });
    await flush();
    const calls = sent.filter(m => m.t === 'peer_call') as Extract<PeerAgentMessage, { t: 'peer_call' }>[];
    for (const c of calls.slice(0, 2)) {
      await wait(250);
      agent.receive({ t: 'peer_reply', turn: 't1', call: c.call, text: 'ok' });
    }
    await wait(250); // 离发出已经 750ms，超过 400ms
    assert.deepEqual(ends(), []);
    await wait(400);
    assert.deepEqual(ends(), [PEER_STOP_TEXT.call]);
  } finally { PEER_CALL_WAIT.run = run; }
});
