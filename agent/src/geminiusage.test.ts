// Gemini 续聊的用量：agy 的 result.usage 是整段会话的累计，每轮只能记本轮新增。数字取自 agy 1.5.31 实测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SessionEventBody } from '../../shared/protocol';
import { mapGeminiEvent, newGeminiState, runGeminiTurn } from './geminirun';
import { runLeadGemini } from './leadgemini';

const g = (input_tokens: number, cache_read_tokens: number, output_tokens: number, thinking_tokens = 0) => ({ input_tokens, output_tokens, thinking_tokens, cache_read_tokens });
const step = (step_index: number, usage?: object) => ({ event: 'step_update', step_update: { step_index, state: 'DONE', step_type: 'agent_response', text_delta: 'x', usage } });
const result = (usage: object) => ({ event: 'result', result: { conversation_id: 'c', status: 'SUCCESS', response: 'x', usage } });
const play = (evs: object[], resumed = false) => {
  const st = { ...newGeminiState(), session: 'c', resumed };
  for (const e of evs) mapGeminiEvent(e, 'm', () => {}, st);
  return st.usage;
};

test('续聊只记各步相加，不记 result 的累计；同一步重报只算一次；新会话两种算法一致', () => {
  assert.deepEqual(play([step(1, g(12317, 0, 2)), result(g(12317, 0, 2))]), { input_tokens: 12317, cached_input_tokens: 0, output_tokens: 2 });
  assert.deepEqual(play([step(6, g(2256, 10347, 2)), step(6, g(2256, 10347, 2)), step(8, g(100, 12000, 7, 4)), result(g(16941, 32473, 13, 4))], true),
    { input_tokens: 2356, cached_input_tokens: 22347, output_tokens: 9 });
});

test('各步没报用量：新会话用 result；续聊分不出本轮的就不记', () => {
  assert.deepEqual(play([step(1), result(g(10, 2, 5, 2))]), { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5 });
  assert.equal(play([step(6), result(g(16841, 20473, 6))], true), undefined);
});

test('output_tokens 已经含思考，不再加一遍（agy 1.5.31 实测：total = input + output）', () => {
  assert.deepEqual(play([step(1, g(12595, 0, 315, 199))]), { input_tokens: 12595, cached_input_tokens: 0, output_tokens: 315 });
});

/** 假 agy：会话累计存在文件里，每轮新增 input 100、cached 1000、output 8（其中思考 1），result 报累计（和真的一样） */
function fakeAgy(dir: string) {
  const f = path.join(dir, 'agy.cjs');
  fs.writeFileSync(f, `
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), r = a.indexOf('--conversation');
const cid = r >= 0 ? a[r + 1] : 'conv-1', f = path.join(${JSON.stringify(dir)}, cid + '.n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const turn = () => {
  const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1;
  fs.writeFileSync(f, String(n));
  const text = JSON.stringify({ status: 'done', message: '好了', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], handoff: false, endpoint: null, remember: [] });
  const u = (k) => ({ input_tokens: 100 * k, output_tokens: 8 * k, thinking_tokens: k, cache_read_tokens: 1000 * k });
  out({ event: 'step_update', step_update: { conversation_id: cid, step_index: n * 3, state: 'DONE', step_type: 'agent_response', text_delta: text, usage: u(1) } });
  out({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: text, usage: u(n) } });
};
out({ event: 'init', conversation_id: cid, init: { model: 'gemini-4-carbon-low' } });
if (a.some((x) => x.startsWith('-p=') && x.length > 3)) turn();
else { let b = ''; process.stdin.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\\n')) >= 0) { b = b.slice(i + 1); turn(); } }); process.stdin.on('end', () => process.exit(0)); }
`);
  return { cmd: process.execPath, pre: [f] };
}

test('事项和聊天连着几轮（同进程、换进程续聊）：每轮都只记本轮新增', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-usage-'));
  const one = { input: 100, cached: 1000, output: 8 };
  try {
    const cmd = fakeAgy(dir);
    for (const resume of [undefined, 'conv-1', 'conv-1']) {
      const ev: SessionEventBody[] = [];
      await runGeminiTurn({ cfg: {} as never, cwd: dir, model: 'gemini-4-carbon-low', prompt: '干活', resume, signal: AbortSignal.timeout(20_000), emit: (e) => ev.push(e), cmd });
      assert.deepEqual(ev.flatMap((e) => (e.kind === 'result' ? [e.usage] : [])), [one]);
    }
    fs.rmSync(path.join(dir, 'conv-1.n'));
    const chat = (o: object) => runLeadGemini({ cfg: {} as never, model: 'gemini-4-carbon-low', system: 's', prompt: 'p', tools: [], call: async () => ({ text: '' }), signal: AbortSignal.timeout(20_000), cmd, ...o });
    const a = await chat({ keepAlive: true });
    assert.deepEqual(a.usage, one);
    const b = await chat({ keepAlive: true, resume: a.session, liveProc: a.keptProc });
    assert.deepEqual(b.usage, one, '同一个进程的第二轮');
    await b.keptProc?.dispose();
    const c = await chat({ resume: a.session });
    assert.deepEqual(c.usage, one, '换进程续聊');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
