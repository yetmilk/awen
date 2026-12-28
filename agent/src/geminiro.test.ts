import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GEMINI_READONLY_SETTINGS, GEMINI_RO_HOOK, geminiReadOnlyDir } from './geminiro';
import { NEED_TASK_MARK, readOnlyToolReason } from './readonly';

function runHook(toolName: string, args: Record<string, unknown> = {}) {
  const r = spawnSync(process.execPath, [GEMINI_RO_HOOK], {
    input: JSON.stringify({ hookEventName: 'PreToolUse', toolCall: { id: 'c1', name: toolName, args } }),
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('Gemini 只读设置：放行只读文件与命令（由钩子把关），底层硬拒写文件', () => {
  assert.deepEqual(GEMINI_READONLY_SETTINGS.permissions.allow, ['read_file(*)', 'command(*)', 'read_url(*)', 'mcp(errand/*)']);
  assert.deepEqual(GEMINI_READONLY_SETTINGS.permissions.deny, ['write_file(*)']);
});

test('geminiReadOnlyDir 写入 .agents/hooks.json 指向 PreToolUse 只读钩子', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'geminiro-test-'));
  try {
    const dir = geminiReadOnlyDir(tmp);
    assert.equal(dir, tmp);
    const hooks = JSON.parse(fs.readFileSync(path.join(tmp, '.agents', 'hooks.json'), 'utf8'));
    const pre = hooks['errand-readonly']?.PreToolUse;
    assert.equal(pre?.length, 1);
    assert.equal(pre[0].matcher, '*');
    assert.ok(String(pre[0].hooks[0].command).includes('readonly-hook.mjs'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PreToolUse 钩子：放行只读工具与白名单命令，硬拦写命令、写文件、子代理与外部 MCP', () => {
  assert.equal(runHook('read_file', { Path: '/Users/someone/.errand/log.txt' }).decision, 'allow');
  assert.equal(runHook('grep_search', { Query: 'quick_query' }).decision, 'allow');
  assert.equal(runHook('run_command', { CommandLine: 'git log -n 5 --oneline | head -n 3' }).decision, 'allow');

  const writeCmd = runHook('run_command', { CommandLine: 'touch /tmp/bad.txt' });
  assert.equal(writeCmd.decision, 'deny');
  assert.ok(String(writeCmd.reason).includes(NEED_TASK_MARK));

  const sub = runHook('invoke_subagent', { TypeName: 'research', Role: 'r', Prompt: 'hi' });
  assert.equal(sub.decision, 'deny');
  assert.match(String(sub.reason), /invoke_subagent/);

  const wf = runHook('run_workflow', { Script: 'pass' });
  assert.equal(wf.decision, 'deny');

  const wfEdit = runHook('edit_file', { Path: 'a.ts' });
  assert.equal(wfEdit.decision, 'deny');

  const mcp = runHook('call_mcp_tool', { ServerName: 'x', ToolName: 'y' });
  assert.equal(mcp.decision, 'deny');
  assert.equal(runHook('call_mcp_tool', { ServerName: 'errand', ToolName: 'save_file', Arguments: {} }).decision, 'allow');
  assert.equal(runHook('mcp_errand_save_file', {}).decision, 'allow');
  assert.equal(runHook('call_mcp_tool', { ServerName: 'errand', ToolName: 'ask_awen' }).decision, 'deny');
  assert.equal(runHook('call_mcp_tool', { ServerName: 'x', ToolName: 'save_file' }).decision, 'deny');

  // readonly.ts 同源校验一致
  assert.equal(readOnlyToolReason('run_command', { CommandLine: 'ls -la' }), undefined);
  assert.ok(readOnlyToolReason('invoke_subagent', {}));
});
