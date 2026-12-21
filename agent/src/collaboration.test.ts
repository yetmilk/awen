import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PeerAgent, PEER_CALL_WAIT, PEER_STOP_TEXT } from './collaboration';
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
