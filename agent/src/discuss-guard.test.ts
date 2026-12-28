import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HANDS_LINE, SECRETARY_FULL_PROMPT, SECRETARY_OWN_TOOLS } from './secretary';
import { NEED_TASK_MARK, PLAN_ONLY_NOTE, planDenyText, planToolReason } from './readonly';
import { codexArgs } from './codexrun';
import { geminiArgs } from './geminirun';
import { GEMINI_RO_HOOK, geminiReadOnlyDir } from './geminiro';
import { nodeBin } from './nodeenv';

test('主聊天提示与 create_task 描述对齐：统一 Awen 单线深聊+执行能力，且不教何时开深聊', () => {
  const createTask = SECRETARY_OWN_TOOLS.find((t) => t.name === 'create_task')!;
  assert.doesNotMatch(HANDS_LINE, /改项目里的文件要开事项/);
  assert.doesNotMatch(SECRETARY_FULL_PROMPT, /每个事项绑定一个执行会话/);
  assert.match(SECRETARY_FULL_PROMPT, /单线深聊/);
  assert.match(SECRETARY_FULL_PROMPT, /独立上下文/);
  assert.match(createTask.desc, /单线深聊/);
  assert.match(createTask.desc, /装软件/);
  assert.ok('discussing' in createTask.schema, 'create_task 支持 discussing 可选参数');
  // 硬原则：只写能力与参数，不写死什么时候该开深聊事项
  assert.doesNotMatch(SECRETARY_FULL_PROMPT, /聊深了.*开事项|超过.*轮.*开事项/);
  assert.doesNotMatch(createTask.desc, /聊深了.*开事项|什么时候.*开/);
});

test('讨论方案阶段工具硬拦截（Claude/通用）：拦写文件、装软件与写命令，放行只读与事项内 errand 工具', () => {
  for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'Task', 'Agent', 'invoke_subagent', 'swarm', 'run_workflow', 'mcp__feishu__send_message']) {
    const why = planToolReason(t, {});
    assert.ok(why, `应拦 ${t}`);
    assert.ok(!planDenyText(why).includes(NEED_TASK_MARK), '讨论态拦截不应要求【需要开事项】');
  }
  for (const cmd of ['npm install lodash', 'brew install jq', 'rm -rf tmp.txt', 'git commit -m x', 'echo hi > a.txt', "sed -i '' 's/a/b/' a.txt"]) {
    assert.ok(planToolReason('Bash', { command: cmd }), `应拦命令: ${cmd}`);
    assert.ok(planToolReason('run_command', { CommandLine: cmd }), `Gemini 应拦命令: ${cmd}`);
  }
  for (const [tool, input] of [
    ['Read', { file_path: 'README.md' }],
    ['Grep', { pattern: 'foo' }],
    ['Glob', { pattern: '*.ts' }],
    ['WebSearch', { query: 'test' }],
    ['read_file', { Path: '/tmp/a.ts' }],
    ['Bash', { command: 'git status && ls -la' }],
    ['run_command', { CommandLine: 'rg -n foo src/' }],
    ['mcp__errand__report_status', {}],
    ['mcp__errand__ask_awen', {}],
    ['mcp__errand__withdraw_ask', {}],
    ['mcp__errand__remember_rule', {}],
    ['call_mcp_tool', { ServerName: 'errand', ToolName: 'ask_awen' }],
  ] as const) {
    assert.equal(planToolReason(tool, input as Record<string, unknown>), undefined, `应放行 ${tool}`);
  }
  assert.match(PLAN_ONLY_NOTE, /讨论方案阶段/);
  assert.match(PLAN_ONLY_NOTE, /goal_done: false/);
});

test('Gemini PreToolUse hook --plan 实跑：硬拦写工具与装包，放行只读与 errand 协调工具', () => {
  const runHook = (toolCall: { name: string; args: Record<string, unknown> }) =>
    JSON.parse(execFileSync(nodeBin(), [GEMINI_RO_HOOK, '--plan'], { input: JSON.stringify({ toolCall }), encoding: 'utf8' }));

  const w = runHook({ name: 'write_file', args: { Path: '/tmp/x.ts', Content: 'x' } });
  assert.equal(w.decision, 'deny');
  assert.match(w.reason, /讨论方案阶段/);
  assert.ok(!w.reason.includes(NEED_TASK_MARK));

  const inst = runHook({ name: 'run_command', args: { CommandLine: 'npm install left-pad' } });
  assert.equal(inst.decision, 'deny');

  assert.equal(runHook({ name: 'read_file', args: { Path: '/tmp/x.ts' } }).decision, 'allow');
  assert.equal(runHook({ name: 'run_command', args: { CommandLine: 'git log -n 3 --oneline' } }).decision, 'allow');
  assert.equal(runHook({ name: 'call_mcp_tool', args: { ServerName: 'errand', ToolName: 'ask_awen' } }).decision, 'allow');
});

test('Codex 与 Gemini 参数在讨论态下启用只读沙箱/权限且保留多轮会话续聊', () => {
  const cArgs = codexArgs({ cwd: '/p', model: 'gpt-6', resume: 'th-1', discussing: true }, 'schema.json').join(' ');
  assert.match(cArgs, /--sandbox read-only/);
  assert.doesNotMatch(cArgs, /--dangerously-bypass-approvals-and-sandbox/);
  assert.doesNotMatch(cArgs, /--ephemeral/);
  assert.match(cArgs, /--output-schema schema\.json/);
  assert.match(cArgs, /resume th-1/);

  const gArgs = geminiArgs({ model: 'gemini-3-pro', resume: 'cv-1', discussing: true, addDir: '/tmp/d' }, 'hi').args.join(' ');
  assert.match(gArgs, /--settings/);
  assert.match(gArgs, /write_file\(\*\)/);
  assert.doesNotMatch(gArgs, /--dangerously-skip-permissions/);
  assert.match(gArgs, /--conversation cv-1/);
  assert.match(gArgs, /--add-dir \/tmp\/d/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-hook-'));
  try {
    geminiReadOnlyDir(tmp, GEMINI_RO_HOOK, { plan: true });
    const hooks = fs.readFileSync(path.join(tmp, '.agents/hooks.json'), 'utf8');
    assert.match(hooks, /--plan/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
