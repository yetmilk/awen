import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RoundTimer, appendTimingLine, timingLine } from './roundtiming';
import { stamp } from './logstamp';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('按 SDK 消息分出 init、首条输出、模型调用次数（同一个 message.id 算一次）和工具', async () => {
  const t = new RoundTimer('rid-12345678', 'user', 'opus');
  const logs: string[] = [];
  const orig = console.log;
  console.log = (s: string) => void logs.push(s);
  try {
    t.spawned();
    await sleep(20);
    t.observe({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'errand', status: 'connected' }] });
    await sleep(20);
    t.observe({ type: 'assistant', message: { id: 'm1' } });
    t.observe({ type: 'assistant', message: { id: 'm1' } });
    t.tool('read_task', 15, false);
    t.observe({ type: 'user' });
    await sleep(10);
    t.observe({ type: 'assistant', message: { id: 'm2' } });
    t.tool('post_message', 30, true);
    t.observe({ type: 'user' });
    t.observe({ type: 'assistant', message: { id: 'm3' } });
    t.observe({ type: 'result', duration_ms: 900, duration_api_ms: 700, num_turns: 3 });
    const r = t.finish({ ok: true, model: 'claude-opus-5-5' });
    assert.equal(r.engine, 'claude');
    assert.equal(r.attempts, 1);
    assert.ok(r.initMs! >= 15, `init ${r.initMs}`);
    assert.ok(r.firstOutMs! >= 15);
    assert.equal(r.modelCalls, 3);
    assert.equal(r.toolCalls, 2);
    assert.equal(r.toolMs, 45);
    assert.equal(r.mcp, 'errand:connected');
    assert.equal(r.apiMs, 700);
    assert.equal(r.turns, 3);
    assert.deepEqual(r.tools?.find((x) => x.name === 'post_message'), { name: 'post_message', n: 1, ms: 30, fail: 1 });
  } finally {
    console.log = orig;
  }
  assert.match(logs[0], /^\[timing\] awen r=rid-1234 user claude\/claude-opus-5-5 总 /);
  assert.match(logs[0], /模型 3 次/);
  assert.match(logs[0], /工具 2 次 45ms（post_message 30ms 失败1, read_task 15ms）/);
});

test('timing 日志超过上限轮转一份', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtiming-'));
  appendTimingLine({ a: 1 }, dir, 'x.jsonl', 5);
  appendTimingLine({ a: 2 }, dir, 'x.jsonl', 5);
  assert.ok(fs.existsSync(path.join(dir, 'x.jsonl.1')));
  assert.equal(fs.readFileSync(path.join(dir, 'x.jsonl'), 'utf8'), '{"a":2}\n');
});

test('失败的一轮也有一行', () => {
  const l = timingLine('r', 'manager', 'sonnet', { engine: 'codex', recvAt: 1, totalMs: 1200 }, { ok: false, error: '已停止' });
  assert.match(l, /manager codex\/sonnet 总 1\.2s｜工具 0 次｜失败：已停止/);
});

test('日志时间戳到毫秒', () => {
  assert.equal(stamp(new Date(2026, 11, 20, 9, 5, 7, 42)), '2026-12-20 09:05:07.042');
});
