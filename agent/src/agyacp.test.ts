import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { AgyAcpWarmPool, AgyAcpWarmProc, agyAcpWarmKey, pickSafePermissionOption, type AgyAcpWarmSpec } from './agyacp';
import { BatchEnd } from './roundend';

/** 创建一个假的 agy acp 可执行脚本：支持 initialize / session/new / session/set_model / session/prompt / session/cancel */
function makeFakeAgyAcp(dir: string, mode: 'normal' | 'fail_init' = 'normal'): string {
  const script = path.join(dir, `fake-agy-${mode}.mjs`);
  fs.writeFileSync(
    script,
    `import readline from 'node:readline';
const mode = ${JSON.stringify(mode)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let curPromptId = null;
let curTimer = null;
let turnCount = 0;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    if (mode === 'fail_init') {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'acp unsupported' } });
      return;
    }
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  } else if (m.method === 'session/new') {
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'acp-sess-1', models: { currentModelId: 'gemini-3.5-flash' } } });
  } else if (m.method === 'session/set_model') {
    send({ jsonrpc: '2.0', id: m.id, result: {} });
  } else if (m.method === 'session/prompt') {
    turnCount++;
    curPromptId = m.id;
    const text = m.params?.prompt?.[0]?.text || '';
    if (text.includes('TRIGGER_END')) {
      // 模拟模型调完 post_message 后原本还要多耗 3 秒写收尾；如果收到 session/cancel 立即返回 cancelled 并保活
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', name: 'post_message', status: 'in_progress' } } });
      setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', name: 'post_message', status: 'completed' } } });
      }, 20);
      curTimer = setTimeout(() => {
        if (curPromptId === m.id) {
          curPromptId = null;
          send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        }
      }, 4000);
    } else if (text.includes('TRIGGER_INTERRUPT')) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-int', content: { text: '好的我先查一下' } } } });
      curTimer = setTimeout(() => {
        if (curPromptId === m.id) {
          curPromptId = null;
          send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
        }
      }, 4000);
    } else {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-' + turnCount, content: { text: '流式首句来了。' } } } });
      setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-' + turnCount, content: { text: 'turn=' + turnCount + ' input=' + text } } } });
        curPromptId = null;
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20, thoughtTokens: 15 } } });
      }, 20);
    }
  } else if (m.method === 'session/cancel') {
    if (curTimer) { clearTimeout(curTimer); curTimer = null; }
    if (curPromptId != null) {
      const pid = curPromptId;
      curPromptId = null;
      send({ jsonrpc: '2.0', id: pid, result: { stopReason: 'cancelled' } });
    }
  }
});
`,
  );
  return script;
}

describe('AgyAcpWarmProc & AgyAcpWarmPool', () => {
  it('pickSafePermissionOption 放行 errand 工具与懒加载 schema，拒绝越权读文件与命令', () => {
    const opts = [
      { kind: 'allow_once', optionId: 'allow' },
      { kind: 'reject_once', optionId: 'deny' },
    ];
    assert.equal(
      pickSafePermissionOption({ toolCall: { kind: 'read', name: 'read_file', rawInput: { Path: '/Users/u/.gemini/antigravity-cli/mcp/errand/read_task.json' } }, options: opts }, '/tmp/img'),
      'allow',
    );
    assert.equal(
      pickSafePermissionOption({ toolCall: { kind: 'read', name: 'read_file', rawInput: { Path: '/tmp/img/a.jpg' } }, options: opts }, '/tmp/img'),
      'allow',
    );
    assert.equal(
      pickSafePermissionOption({ toolCall: { kind: 'read', name: 'read_file', rawInput: { Path: '/etc/passwd' } }, options: opts }, '/tmp/img'),
      'deny',
    );
    assert.equal(
      pickSafePermissionOption({ toolCall: { kind: 'execute', name: 'run_command', rawInput: { CommandLine: 'ls' } }, options: opts }, '/tmp/img'),
      'deny',
    );
  });

  it('流式首句 + 发完早停(session/cancel) + 打断保热进程与会话上下文续聊', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agyacp-test-'));
    try {
      const bin = makeFakeAgyAcp(tmp, 'normal');
      const spec: AgyAcpWarmSpec = {
        cmd: { cmd: process.execPath, pre: [bin] },
        model: 'gemini-3.5-flash',
        system: '你是 Awen',
        tools: [{ name: 'post_message', desc: '发消息', schema: { title: z.string() } }],
        env: process.env,
      };
      const pool = new AgyAcpWarmPool();
      pool.warm(spec, 60_000);
      const proc = pool.acquire(spec);
      assert.ok(proc, '预热进程应立即可取');
      await proc.waitReady();

      // Turn 1: 纯文本流式输出
      const deltas1: string[] = [];
      const first = proc.run({
        fullPrompt: '你好',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        onTextDelta: (d) => deltas1.push(d),
        keepAlive: true,
      });
      assert.ok(proc.isBusy);
      pool.releaseIdle();
      pool.warm({ ...spec, model: 'different' });
      const r1 = await first;
      assert.equal(r1.ok, true);
      assert.equal(r1.usage?.output, 20, 'outputTokens 已含思考，不再加');
      assert.equal(r1.kept, true);
      assert.equal(r1.session, 'acp-sess-1');
      assert.equal(r1.continued, false);
      assert.ok(deltas1.join('').includes('流式首句来了'));
      assert.equal(proc.alive, true, 'Turn 1 后热进程仍活着');

      // Turn 2: post_message 返回 end:true 后立刻用 session/cancel 早停但不销毁热进程
      const end2 = new BatchEnd(50);
      const t2Start = Date.now();
      const proc2 = await pool.acquireWait(spec, 'acp-sess-1');
      assert.equal(proc2, proc, '应复用同一个热进程');
      setTimeout(() => end2.request(), 35);
      const r2 = await proc2!.run({
        fullPrompt: 'FULL_SHOULD_NOT_USE',
        deltaPrompt: 'TRIGGER_END',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        end: end2,
        keepAlive: true,
      });
      const t2Ms = Date.now() - t2Start;
      assert.equal(r2.ok, true);
      assert.equal(r2.cut, true);
      assert.equal(r2.kept, true);
      assert.equal(r2.continued, true);
      assert.ok(t2Ms < 1500, `早停应远快于 4000ms，实际 ${t2Ms}ms`);
      assert.equal(proc.alive, true, '早停后热进程仍活着');

      // Turn 3: 语音打断（softAbort）发 session/cancel 并保留热进程与会话
      const ac3 = new AbortController();
      setTimeout(() => ac3.abort(), 40);
      const r3 = await proc.run({
        fullPrompt: 'FULL',
        deltaPrompt: 'TRIGGER_INTERRUPT',
        call: async () => ({ text: '{}' }),
        signal: ac3.signal,
        keepAlive: true,
        shouldKeepOnAbort: () => true,
      });
      assert.equal(r3.ok, false);
      assert.equal(r3.canceled, true);
      assert.equal(r3.kept, true);
      assert.equal(r3.session, 'acp-sess-1');
      assert.equal(proc.alive, true, '打断后热进程仍活着');

      // Turn 4: 紧接着在同一个热进程上增量续聊
      const proc4 = await pool.acquireWait(spec, 'acp-sess-1');
      assert.equal(proc4, proc);
      const r4 = await proc4!.run({
        fullPrompt: 'FULL_UNUSED',
        deltaPrompt: 'DELTA_AFTER_CANCEL',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        keepAlive: true,
      });
      assert.equal(r4.ok, true);
      assert.equal(r4.continued, true);
      assert.ok(r4.text?.includes('DELTA_AFTER_CANCEL'));
      assert.ok(r4.text?.includes('turn=4'));

      pool.drop();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ACP 初始化失败时返回 retryFallback 供平滑回退 agy -p', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agyacp-fb-'));
    try {
      const bin = makeFakeAgyAcp(tmp, 'fail_init');
      const spec: AgyAcpWarmSpec = {
        cmd: { cmd: process.execPath, pre: [bin] },
        model: 'gemini-3.5-flash',
        system: '你是 Awen',
        tools: [],
        env: process.env,
      };
      const proc = AgyAcpWarmProc.start(spec, agyAcpWarmKey(spec));
      const r = await proc.run({
        fullPrompt: 'hi',
        call: async () => ({ text: '{}' }),
        signal: new AbortController().signal,
        keepAlive: true,
      });
      assert.equal(r.ok, false);
      assert.equal(r.retryFallback, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
