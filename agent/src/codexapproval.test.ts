import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { AgentConfig } from './config';
import { runLeadCodex } from './leadcodex';

// CODEX_TEST_BIN=codex npx tsx --test src/codexapproval.test.ts
// 真实 CLI 负责执行 MCP 审批和调用，模型回复由本地 Responses 服务模拟，不发真实任务。
test('真实 Codex 能在无人审批时调用本轮的读取和派工工具', { skip: !process.env.CODEX_TEST_BIN }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-approval-'));
  const calls: string[] = [];
  const inputs: string[] = [];
  const tools = ['read_worker', 'create_worker'].map(name => ({ name, desc: name, schema: { text: z.string() } }));
  const server = http.createServer(async (req, res) => {
    if (!req.url?.endsWith('/responses')) return void res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const i = inputs.length;
    inputs.push(JSON.stringify(JSON.parse(body).input));
    const item = i < tools.length
      ? { type: 'function_call', id: 'fc_' + i, call_id: 'call_' + i, namespace: 'mcp__errand', name: tools[i].name, arguments: JSON.stringify({ text: 'fixture' }) }
      : { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'finished' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id: 'resp_' + i, status: 'in_progress' } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_' + i, status: 'completed', output: [item] } },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const config = ['model_provider="fixture"', 'model_providers.fixture.name="fixture"',
      `model_providers.fixture.base_url="http://127.0.0.1:${addr.port}/v1"`,
      'model_providers.fixture.wire_api="responses"', 'model_providers.fixture.requires_openai_auth=false'];
    const result = await runLeadCodex({
      cmd: { cmd: process.env.CODEX_TEST_BIN!, pre: config.flatMap(c => ['-c', c]) },
      cfg: { openai: { codexHome: dir } } as AgentConfig, cwd: dir, model: 'gpt-5.4',
      signal: AbortSignal.timeout(20_000), system: 'test', prompt: 'test', tools,
      call: async (name, args) => {
        calls.push(name + '/' + args.text);
        return { text: 'received_' + name };
      },
    });
    assert.equal(result.ok, true, result.error);
    assert.doesNotMatch(inputs.join(''), /MCP tool call requires approval/);
    assert.deepEqual(calls, ['read_worker/fixture', 'create_worker/fixture']);
    assert.match(inputs[1], /received_read_worker/);
    assert.match(inputs[2], /received_create_worker/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
