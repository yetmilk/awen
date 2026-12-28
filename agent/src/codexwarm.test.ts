import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { CodexWarmPool, type CodexWarmSpec } from './codexwarm';
import { BatchEnd } from './roundend';

function makeFakeCodexAppServer(dir: string): string {
  const script = path.join(dir, 'fake-codex-app.mjs');
  fs.writeFileSync(
    script,
    `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let turnSeq = 0;
let activeTurn = null;
let activeTimer = null;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    send({ id: m.id, result: {} });
  } else if (m.method === 'thread/start') {
    send({ id: m.id, result: { thread: { id: 'th-warm-1' } } });
  } else if (m.method === 'turn/start') {
    turnSeq++;
    const tid = 'turn-' + turnSeq;
    activeTurn = tid;
    const text = m.params?.input?.[0]?.text || '';
    send({ id: m.id, result: { turn: { id: tid } } });
    if (text.includes('TRIGGER_END')) {
      send({ method: 'item/started', params: { threadId: 'th-warm-1', turnId: tid, item: { id: 'mc1', type: 'mcpToolCall' } } });
      setTimeout(() => {
        send({ method: 'item/completed', params: { threadId: 'th-warm-1', turnId: tid, item: { id: 'mc1', type: 'mcpToolCall' } } });
      }, 20);
      activeTimer = setTimeout(() => {
        if (activeTurn === tid) {
          activeTurn = null;
          send({ method: 'turn/completed', params: { threadId: 'th-warm-1', turn: { id: tid, status: 'completed' } } });
        }
      }, 4000);
    } else if (text.includes('TRIGGER_INTERRUPT')) {
      send({ method: 'item/agentMessage/delta', params: { threadId: 'th-warm-1', turnId: tid, delta: '好的我看看' } });
      activeTimer = setTimeout(() => {
        if (activeTurn === tid) {
          activeTurn = null;
          send({ method: 'turn/completed', params: { threadId: 'th-warm-1', turn: { id: tid, status: 'completed' } } });
        }
      }, 4000);
    } else {
      send({ method: 'item/agentMessage/delta', params: { threadId: 'th-warm-1', turnId: tid, delta: 'Codex流式首句。' } });
      setTimeout(() => {
        send({ method: 'item/completed', params: { threadId: 'th-warm-1', turnId: tid, item: { type: 'agentMessage', text: 'Codex流式首句。turn=' + turnSeq + ' ' + text } } });
        activeTurn = null;
        send({ method: 'turn/completed', params: { threadId: 'th-warm-1', turn: { id: tid, status: 'completed' } } });
      }, 20);
    }
  } else if (m.method === 'turn/interrupt') {
    send({ id: m.id, result: {} });
    if (activeTimer) { clearTimeout(activeTimer); activeTimer = null; }
    if (activeTurn) {
      const tid = activeTurn;
      activeTurn = null;
      send({ method: 'turn/completed', params: { threadId: 'th-warm-1', turn: { id: tid, status: 'interrupted' } } });
    }
  }
});
`,
  );
  return script;
}

describe('CodexWarmProc & CodexWarmPool', () => {
  it('流式首句 + 发完早停(turn/interrupt) + 打断保热进程与 threadId 续聊', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codexwarm-test-'));
    try {
      const bin = makeFakeCodexAppServer(tmp);
      const spec: CodexWarmSpec = {
        cfg: {} as any,
        cwd: tmp,
        model: 'gpt-5.4-mini',
        system: '你是 Awen',
        tools: [{ name: 'post_message', desc: '发消息', schema: { title: z.string() } }],
        cmd: { cmd: process.execPath, pre: [bin] },
      };
      const pool = new CodexWarmPool();
      pool.warm(spec, 60_000);
      const proc = pool.acquire(spec);
      assert.ok(proc);
      await proc.waitReady();

      // Turn 1: 流式文本
      const deltas: string[] = [];
      const r1 = await proc.run({
        fullPrompt: '你好',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        onTextDelta: (d) => deltas.push(d),
        keepAlive: true,
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.kept, true);
      assert.equal(r1.session, 'th-warm-1');
      assert.equal(deltas.join(''), 'Codex流式首句。');

      // Turn 2: end:true 发 turn/interrupt 早停且保留热进程
      const end2 = new BatchEnd(50);
      const t0 = Date.now();
      setTimeout(() => end2.request(), 35);
      const r2 = await proc.run({
        fullPrompt: 'FULL',
        deltaPrompt: 'TRIGGER_END',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        end: end2,
        keepAlive: true,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.cut, true);
      assert.equal(r2.kept, true);
      assert.equal(r2.continued, true);
      assert.ok(Date.now() - t0 < 1500);
      assert.equal(proc.alive, true);

      // Turn 3: 语音打断发 turn/interrupt 并保留 threadId
      const ac3 = new AbortController();

      const r3 = await proc.run({
        fullPrompt: 'FULL',
        deltaPrompt: 'TRIGGER_INTERRUPT',
        call: async () => ({ text: '{}' }),
        signal: ac3.signal,
        onTextDelta: () => ac3.abort(),
        keepAlive: true,
        shouldKeepOnAbort: () => true,
      });
      assert.equal(r3.ok, false);
      assert.equal(r3.canceled, true);
      assert.equal(r3.kept, true);
      assert.equal(r3.session, 'th-warm-1');
      assert.equal(proc.alive, true);

      // Turn 4: 同一热进程增量续聊
      const proc4 = await pool.acquireWait(spec, 'th-warm-1');
      assert.equal(proc4, proc);
      const r4 = await proc4!.run({
        fullPrompt: 'FULL_UNUSED',
        deltaPrompt: 'DELTA_OK',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        keepAlive: true,
      });
      assert.equal(r4.ok, true);
      assert.equal(r4.continued, true);
      assert.ok(r4.text?.includes('DELTA_OK'));

      pool.drop();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
