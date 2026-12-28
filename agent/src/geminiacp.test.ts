// Gemini ACP 交互模式（geminiacp.ts + geminirun.ts + runner.ts）：npx tsx --test src/geminiacp.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';
import { GEMINI_QUEUE_ONLY } from '../../shared/gemini';
import type { AgentConfig } from './config';
import { extractAcpToolResult } from './geminiacp';
import { geminiTool, runGeminiTurn } from './geminirun';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const cfg: AgentConfig = { relayUrl: 'ws://x', agentToken: 't', machineId: 'pc', machineName: 'pc', projects: [] };

/**
 * 假的 agy acp 服务端，覆盖各种交互与异常模式：
 * - steer：首条 prompt 发出 tool_call，收到第二条 prompt 后立刻结算第一条（交棒），支持连续插话、-32601 不支持、未确认收尾
 * - cancel：收到 session/cancel 后把工具标成 failed 并返回 stopReason='cancelled'，下一轮 session/resume 保留上下文
 * - missing-resume：第一次 session/resume 报 Failed to read session，随后允许 session/new 重开
 * - plain-retry：第一条 prompt 回复普通文本，追问 JSON 后返回合法 JSON
 * - unauth：session/new 报 -32000 Authentication required
 * - no-acp：acp 子命令直接退出码 2，回退到 -p 兼容模式
 */
function fakeAcp(
  mode:
    | 'steer'
    | 'cancel'
    | 'missing-resume'
    | 'plain-retry'
    | 'unauth'
    | 'no-acp'
    | 'silent-hang-cancel'
    | 'silent-hang-stuck'
    | 'active-tool-long'
    | 'stream-alive',
) {
  const dir = tmp('fakeacp-');
  const f = path.join(dir, 'agy.mjs');
  const log = path.join(dir, 'log.jsonl');
  const pidFile = path.join(dir, 'pid.txt');
  fs.writeFileSync(
    f,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
const logFile = ${JSON.stringify(log)};
const pidFile = ${JSON.stringify(pidFile)};
fs.writeFileSync(pidFile, String(process.pid));
if (mode === 'silent-hang-stuck') {
  process.on('SIGTERM', () => {});
}
const rec = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');

if (args[0] !== 'acp') {
  // 兼容模式 agy -p
  let input = '';
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    rec({ mode: 'compat', args });
    out({ event: 'init', conversation_id: 'compat-conv-1', init: { model: 'gemini-4-carbon-low' } });
    out({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'echo compat' } } } });
    setTimeout(() => {
      out({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'echo compat' }, output: 'compat ok' } } });
      const json = JSON.stringify({ status: 'done', message: '兼容模式完成', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
      out({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: json } });
      out({ event: 'result', result: { conversation_id: 'compat-conv-1', status: 'SUCCESS', response: json, usage: { input_tokens: 5, output_tokens: 2, thinking_tokens: 0, cache_read_tokens: 0 } } });
    }, 80);
  });
} else {
  if (mode === 'no-acp') {
    rec({ mode: 'no-acp' });
    process.stderr.write('unknown command "acp"\\n');
    process.exit(2);
  }
  let sid = 'acp-conv-1';
  let activePromptId = null;
  let promptCount = 0;
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    rec({ rpc: msg.method, id: msg.id, params: msg.params });
    const { id, method, params } = msg;
    const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });

    if (method === 'initialize') {
      out({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: 'Fake ACP', version: '1.5.31' } } });
      return;
    }
    if (method === 'session/new') {
      if (mode === 'unauth') {
        out({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } });
        return;
      }
      sid = 'acp-conv-new';
      out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-neon-high' } } });
      return;
    }
    if (method === 'session/resume') {
      if (mode === 'missing-resume') {
        out({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Failed to read session ' + params.sessionId + '; retry, or load it with session/load' } });
        return;
      }
      sid = params.sessionId;
      out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
      return;
    }
    if (method === 'session/set_model') {
      out({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'session/cancel') {
      if (mode === 'silent-hang-stuck') {
        // 模拟彻底僵死：忽略 session/cancel，不回复任何内容
        return;
      }
      if (activePromptId != null) {
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-long', name: 'run_command', status: 'failed', rawOutput: { output: 'cancelled', exit_code: 1 } });
        out({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 2 } } });
        activePromptId = null;
      }
      return;
    }
    if (method === 'session/prompt') {
      promptCount++;
      const text = params.prompt?.[0]?.text ?? '';
      if (mode === 'steer') {
        if (promptCount === 1) {
          activePromptId = id;
          update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '内部思考不应入正文' } });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先跑' }, messageId: 'm1' });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '命令' }, messageId: 'm1' });
          update({ sessionUpdate: 'tool_call', toolCallId: 'call-mcp', name: 'call_mcp_tool', args: { ServerName: 'errand', ToolName: 'ask_awen', Arguments: { id: 'a1', title: '问一下' } }, status: 'completed', rawOutput: 'ok' });
          update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', name: 'run_command', args: { CommandLine: 'sleep 3' }, status: 'in_progress' });
          return;
        }
        if (text.includes('不支持')) {
          out({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not supported' } });
          return;
        }
        if (text.includes('未确认')) {
          // 模拟进程在确认插话前意外结束：未确认插话应退回 ok: false
          process.exit(1);
          return;
        }
        // 正常交棒：立刻结算前一个 prompt，由当前 prompt 接管
        const prev = activePromptId;
        activePromptId = id;
        out({ jsonrpc: '2.0', id: prev, result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 4, cachedReadTokens: 3 } } });
        if (text.includes('结束')) {
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', name: 'run_command', status: 'completed', rawOutput: { output: '通过', exit_code: 0 } });
          const doneJson = JSON.stringify({ status: 'done', message: '收到两次插话并完成', goal_done: false, waiting_for: null, options: [], tests: '通过', commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm3' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 8, outputTokens: 6, cachedReadTokens: 2, thoughtTokens: 1 } } });
          activePromptId = null;
        }
        return;
      }
      if (mode === 'cancel') {
        activePromptId = id;
        if (text.includes('长任务')) {
          update({ sessionUpdate: 'tool_call', toolCallId: 'call-long', name: 'run_command', args: { CommandLine: 'sleep 30' }, status: 'in_progress' });
        } else {
          const doneJson = JSON.stringify({ status: 'done', message: '续聊成功:' + sid, goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-resume' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 3 } } });
          activePromptId = null;
        }
        return;
      }
      if (mode === 'missing-resume') {
        const doneJson = JSON.stringify({ status: 'done', message: '重开会话成功', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-new' });
        out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3 } } });
        return;
      }
      if (mode === 'plain-retry') {
        if (promptCount === 1) {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '我改完了，忘了写 JSON。' }, messageId: 'm-plain' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 6, outputTokens: 3 } } });
        } else {
          const doneJson = JSON.stringify({ status: 'done', message: '补交 JSON 结论', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-json' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 2 } } });
        }
        return;
      }
      if (mode === 'silent-hang-cancel' || mode === 'silent-hang-stuck') {
        activePromptId = id;
        if (text.includes('续跑恢复')) {
          const doneJson = JSON.stringify({ status: 'done', message: '超时回收后续跑完成:' + sid, goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-recover' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 4, outputTokens: 2 } } });
          activePromptId = null;
          return;
        }
        // 复现 #765：写完文件（工具已完成）后彻底静默卡住，不退出、不再发任何事件
        update({ sessionUpdate: 'tool_call', toolCallId: 'call-write', name: 'write_file', args: { Path: 'a.txt' }, status: 'completed', rawOutput: 'ok' });
        return;
      }
      if (mode === 'active-tool-long') {
        activePromptId = id;
        // 正在执行耗时命令：期间无额外输出，但工具处于活跃状态，绝不能误杀
        update({ sessionUpdate: 'tool_call', toolCallId: 'call-build', name: 'run_command', args: { CommandLine: 'xcodebuild' }, status: 'in_progress' });
        setTimeout(() => {
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-build', name: 'run_command', status: 'completed', rawOutput: { output: 'build ok', exit_code: 0 } });
          const doneJson = JSON.stringify({ status: 'done', message: '长命令构建完成', goal_done: false, waiting_for: null, options: [], tests: '通过', commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-build' });
          out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 9, outputTokens: 4 } } });
          activePromptId = null;
        }, 550);
        return;
      }
      if (mode === 'stream-alive') {
        activePromptId = id;
        let ticks = 0;
        const iv = setInterval(() => {
          ticks++;
          update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考 ' + ticks } });
          if (ticks >= 5) {
            clearInterval(iv);
            const doneJson = JSON.stringify({ status: 'done', message: '持续思考输出完成', goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-stream' });
            out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 6, outputTokens: 3 } } });
            activePromptId = null;
          }
        }, 100);
        return;
      }
    }
  });
}
`,
  );
  return {
    cmd: { cmd: process.execPath, pre: [f] },
    file: f,
    pid: () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : undefined),
    logs: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

test('MCP 工具 call_mcp_tool 映射成 mcp__server__tool，失败 exit_code 标成 ok: false', () => {
  assert.deepEqual(
    geminiTool('call_mcp_tool', { ServerName: 'errand', ToolName: 'ask_awen', Arguments: { id: '1', title: 'hi' } }),
    { name: 'mcp__errand__ask_awen', input: { id: '1', title: 'hi' } },
  );
  assert.deepEqual(extractAcpToolResult({ status: 'completed', rawOutput: { output: 'err', exit_code: 2 } }), { ok: false, output: 'err' });
  assert.deepEqual(extractAcpToolResult({ status: 'completed', rawOutput: { output: 'ok', exit_code: 0 } }), { ok: true, output: 'ok' });
  assert.deepEqual(extractAcpToolResult({ status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'killed' } }] }), { ok: false, output: 'killed' });
});

test('ACP 交互模式：运行中连续插话交棒确认、拒绝过期/授权、处理 -32601、累加用量', async () => {
  const fake = fakeAcp('steer');
  process.env.AGY_BIN = fake.file;
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const sessionId = 'gem-steer';
    let turnId = '';
    let sent = false;
    const runner = new Runner(cfg, { canFailover: false } as never, (_, e) => {
      events.push(e);
      if (e.kind === 'init' && e.steerTurnId) turnId = e.steerTurnId;
      if (!sent && e.kind === 'tool' && e.name === 'Bash') {
        sent = true;
        runner.injectNow({ sessionId, id: 'expired', steerTurnId: 'old-turn', text: '忽略' });
        runner.injectNow({ sessionId, id: 'auth', steerTurnId: turnId, source: 'user-confirmed', text: '忽略' });
        runner.injectNow({ sessionId, id: 's1', steerTurnId: turnId, text: '补充方向' });
        runner.injectNow({ sessionId, id: 'unsup', steerTurnId: turnId, text: '不支持' });
        runner.injectNow({ sessionId, id: 's2', steerTurnId: turnId, text: '最后补充并结束' });
      }
    });
    runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gemini-4-carbon-low', text: '原任务' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
    assert.ok(turnId.startsWith('acp-'));
    const replies = events.filter((e): e is Extract<SessionEventBody, { kind: 'inject' }> => e.kind === 'inject');
    const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
    assert.equal(byId.expired.ok, false);
    assert.match(byId.expired.reason!, /已结束/);
    assert.equal(byId.auth.ok, false);
    assert.match(byId.auth.reason!, /系统的执行消息/);
    assert.equal(byId.s1.ok, true);
    assert.equal(byId.unsup.ok, false);
    assert.equal(byId.unsup.unsupported, true);
    assert.equal(byId.s2.ok, true);
    // 思考块不应进入正文；工具前文字已分段吐出；一步 completed 的 MCP 工具同时有 tool 和 tool_result
    assert.ok(events.some((e) => e.kind === 'text' && e.text === '先跑命令'));
    assert.ok(!events.some((e) => e.kind === 'text' && e.text.includes('内部思考')));
    assert.ok(events.some((e) => e.kind === 'tool' && e.name === 'mcp__errand__ask_awen'));
    assert.ok(events.some((e) => e.kind === 'tool_result' && e.id === 'call-mcp' && e.ok));
    assert.ok(events.some((e) => e.kind === 'report' && e.text === '收到两次插话并完成'));
    // 用量合并了两次交棒（各 12/3/4）和最终结算（8/2/6，6 里含思考 1）
    const res = events.find((e): e is Extract<SessionEventBody, { kind: 'result' }> => e.kind === 'result')!;
    assert.deepEqual(res.usage, { input: 32, cached: 8, output: 14 });
    // 验证传了 errand mcpServers 且切了模型
    const logs = fake.logs();
    const sNew = logs.find((l) => l.rpc === 'session/new');
    assert.equal(sNew.params.mcpServers[0].name, 'errand');
    assert.ok(logs.some((l) => l.rpc === 'session/set_model' && l.params.modelId === 'gemini-4-carbon-low'));
  } finally {
    delete process.env.AGY_BIN;
  }
});

test('ACP 中途打断（session/cancel）：优雅取消当前轮次并保留会话，下一轮 session/resume 续聊', async () => {
  const fake = fakeAcp('cancel');
  process.env.AGY_BIN = fake.file;
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const sessionId = 'gem-cancel';
    let stopped = false;
    const runner = new Runner(cfg, { canFailover: false } as never, (_, e) => {
      events.push(e);
      if (!stopped && e.kind === 'tool' && e.name === 'Bash') {
        stopped = true;
        runner.stop(sessionId);
      }
    });
    runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gemini-4-carbon-low', text: '跑个长任务' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.deepEqual(events.at(-1), { kind: 'status', state: 'stopped' });
    assert.ok(fake.logs().some((l) => l.rpc === 'session/cancel' && l.params.sessionId === 'acp-conv-new'));

    // 下一轮继续对话：自动用同一 sessionId 调 session/resume
    events.length = 0;
    runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gemini-4-carbon-low', text: '继续刚才的活' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
    assert.ok(fake.logs().some((l) => l.rpc === 'session/resume' && l.params.sessionId === 'acp-conv-new'));
    assert.ok(events.some((e) => e.kind === 'report' && e.text === '续聊成功:acp-conv-new'));
  } finally {
    delete process.env.AGY_BIN;
  }
});

test('ACP 续聊会话找不到：同进程提示并带近期记录 session/new 重开', async () => {
  const fake = fakeAcp('missing-resume');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '接着改',
    resume: 'gone-id',
    history: '[{"role":"user","text":"上一轮历史"}]',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'idle');
  assert.ok(events.some((e) => e.kind === 'notice' && /重开/.test(e.text)));
  assert.ok(events.some((e) => e.kind === 'report' && e.text === '重开会话成功'));
  const prompts = fake.logs().filter((l) => l.rpc === 'session/prompt');
  assert.match(prompts[0].params.prompt[0].text, /上一轮历史/);
});

test('ACP 未按格式交 JSON：同进程追问一次即可产出 report', async () => {
  const fake = fakeAcp('plain-retry');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '修 bug',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'idle');
  assert.ok(events.some((e) => e.kind === 'text' && e.text === '我改完了，忘了写 JSON。'));
  assert.ok(events.some((e) => e.kind === 'report' && e.text === '补交 JSON 结论'));
  assert.equal(fake.logs().filter((l) => l.rpc === 'initialize').length, 1, '同进程追问，不重起进程');
  assert.equal(fake.logs().filter((l) => l.rpc === 'session/prompt').length, 2);
});

test('ACP 未登录报错（-32000）：直接报登录失效，不回退再起 agy -p', async () => {
  const fake = fakeAcp('unauth');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '修 bug',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
  });
  assert.equal(state, 'error');
  assert.ok(events.some((e) => e.kind === 'error' && /Gemini 登录失效/.test(e.message)));
  assert.ok(!fake.logs().some((l) => l.mode === 'compat'), '未登录不回退兼容模式');
});

test('ACP 不可用：发提示并平滑回退到 agy -p 兼容模式，期间插话报 GEMINI_QUEUE_ONLY', async () => {
  const fake = fakeAcp('no-acp');
  process.env.AGY_BIN = fake.file;
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const sessionId = 'gem-fallback';
    let injected = false;
    const runner = new Runner(cfg, { canFailover: false } as never, (_, e) => {
      events.push(e);
      if (!injected && e.kind === 'tool') {
        injected = true;
        runner.injectNow({ sessionId, id: 'q1', text: '中途插话' });
      }
    });
    runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gemini-4-carbon-low', text: '原任务' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.deepEqual(events.at(-1), { kind: 'status', state: 'idle' });
    assert.ok(events.some((e) => e.kind === 'notice' && /兼容模式/.test(e.text)));
    const inj = events.find((e): e is Extract<SessionEventBody, { kind: 'inject' }> => e.kind === 'inject');
    assert.ok(inj && !inj.ok && inj.reason === GEMINI_QUEUE_ONLY);
    assert.ok(events.some((e) => e.kind === 'report' && e.text === '兼容模式完成'));
  } finally {
    delete process.env.AGY_BIN;
  }
});

test('ACP 轮次提前结束时：尚未确认的插话自动退回 ok: false', async () => {
  const fake = fakeAcp('steer');
  process.env.AGY_BIN = fake.file;
  process.env.ERRAND_HOME = tmp('errandhome-');
  try {
    const { Runner } = await import('./runner');
    const { CHAT_PROJECT } = await import('./config');
    const events: SessionEventBody[] = [];
    const sessionId = 'gem-unacked';
    let turnId = '';
    let sent = false;
    const runner = new Runner(cfg, { canFailover: false } as never, (_, e) => {
      events.push(e);
      if (e.kind === 'init' && e.steerTurnId) turnId = e.steerTurnId;
      if (!sent && e.kind === 'tool' && e.name === 'Bash') {
        sent = true;
        runner.injectNow({ sessionId, id: 'u1', steerTurnId: turnId, text: '未确认' });
      }
    });
    runner.enqueue({ sessionId, projectId: CHAT_PROJECT.id, model: 'gemini-4-carbon-low', text: '原任务' });
    for (let i = 0; i < 300 && !events.some((e) => e.kind === 'status' && e.state !== 'running'); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const u1 = events.find((e): e is Extract<SessionEventBody, { kind: 'inject' }> => e.kind === 'inject' && e.id === 'u1');
    assert.ok(u1 && !u1.ok && /已结束/.test(u1.reason ?? ''));
  } finally {
    delete process.env.AGY_BIN;
  }
});

test('ACP 静默卡死超时：先优雅发 session/cancel 回收并报 error（不伪装为用户停止），下一轮可续聊', async () => {
  const fake = fakeAcp('silent-hang-cancel');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '写完文件后静默卡住',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
    acpTimeouts: { idleMs: 200, idleCheckMs: 40, cancelMs: 200 },
  });
  assert.equal(state, 'error', '静默超时应返回 error，触发上游接管而非当成用户手动停止');
  assert.ok(fake.logs().some((l) => l.rpc === 'session/cancel' && l.params.sessionId === 'acp-conv-new'));
  assert.ok(events.some((e) => e.kind === 'error' && /静默超过/.test(e.message)));
  assert.ok(events.some((e) => e.kind === 'result' && !e.ok && /静默超过/.test(e.summary)));

  // 下一轮带 sessionId 续聊能正常恢复
  const events2: SessionEventBody[] = [];
  const state2 = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '续跑恢复',
    resume: 'acp-conv-new',
    signal: new AbortController().signal,
    emit: (e) => events2.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
    acpTimeouts: { idleMs: 500, idleCheckMs: 50, cancelMs: 200 },
  });
  assert.equal(state2, 'idle');
  assert.ok(events2.some((e) => e.kind === 'report' && e.text === '超时回收后续跑完成:acp-conv-new'));
});

test('ACP 彻底僵死忽略 session/cancel 与 SIGTERM：超时兜底强杀回收子进程并报 error', async () => {
  const fake = fakeAcp('silent-hang-stuck');
  const events: SessionEventBody[] = [];
  const state = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '彻底僵死',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    onSteer: () => {},
    cmd: fake.cmd,
    acpTimeouts: { idleMs: 180, idleCheckMs: 40, cancelMs: 120 },
  });
  assert.equal(state, 'error');
  assert.ok(fake.logs().some((l) => l.rpc === 'session/cancel'));
  assert.ok(events.some((e) => e.kind === 'error' && /静默超过/.test(e.message)));
  const pid = fake.pid();
  assert.ok(pid && pid > 0);
  // 等待 SIGKILL 兜底回收完成，确认无僵尸残留
  let alive = true;
  for (let i = 0; i < 40; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
      break;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(alive, false, `僵死子进程 pid=${pid} 必须被兜底强杀回收`);
});

test('ACP 防误杀：长工具（in_progress）和持续流式思考期间超过 idleMs 也不得误杀', async () => {
  // 1) 长工具执行 550ms > idleMs 200ms：因工具活跃不误杀
  const fakeLong = fakeAcp('active-tool-long');
  const ev1: SessionEventBody[] = [];
  const s1 = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '跑长构建',
    signal: new AbortController().signal,
    emit: (e) => ev1.push(e),
    onSteer: () => {},
    cmd: fakeLong.cmd,
    acpTimeouts: { idleMs: 200, idleCheckMs: 40, cancelMs: 150 },
  });
  assert.equal(s1, 'idle');
  assert.ok(!fakeLong.logs().some((l) => l.rpc === 'session/cancel'), '活跃长工具绝不触发 session/cancel');
  assert.ok(ev1.some((e) => e.kind === 'report' && e.text === '长命令构建完成'));

  // 2) 持续流式思考（每 100ms 有 chunk，总计 500ms > idleMs 220ms）：不误杀
  const fakeStream = fakeAcp('stream-alive');
  const ev2: SessionEventBody[] = [];
  const s2 = await runGeminiTurn({
    cfg,
    cwd: tmp('gwork-'),
    model: 'gemini-4-carbon-low',
    prompt: '慢慢想',
    signal: new AbortController().signal,
    emit: (e) => ev2.push(e),
    onSteer: () => {},
    cmd: fakeStream.cmd,
    acpTimeouts: { idleMs: 220, idleCheckMs: 40, cancelMs: 150 },
  });
  assert.equal(s2, 'idle');
  assert.ok(!fakeStream.logs().some((l) => l.rpc === 'session/cancel'), '持续流式输出绝不触发 session/cancel');
  assert.ok(ev2.some((e) => e.kind === 'report' && e.text === '持续思考输出完成'));
});
