// 模型用简称调工具（No such tool available: update_status）：发给 Claude 的系统提示 / 工具说明 / 报错里不再出现简称
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECRETARY_OWN_TOOLS } from './secretary';
import { awenRoundSpec } from './supervisor';
import { peerAwenSpec } from './peer-awen';
import { TOOL_PREFIX, ToolWatch, fullNameSystem, toolNamesNote, withFullToolNames } from './suptools';

// 工具名只是名字（以前负责 AI 的那套，测的是 suptools 的通用逻辑）
const NAMES = [...new Set(['list_workers', 'read_worker', 'create_worker', 'send_to_worker', 'say', 'update_status', 'request_confirm', 'check_commit', 'mark_done', 'list_tasks', 'read_task', ...SECRETARY_OWN_TOOLS.map((t) => t.name)])];
/** 文字里还剩的不带前缀的工具名 */
const bareLeft = (text: string) => NAMES.filter((n) => new RegExp(`(?<![A-Za-z0-9_])${n}(?![A-Za-z0-9_])`).test(text));

test('系统提示里的工具简称换成完整调用名，不会加两遍前缀；再换一遍不变', () => {
  const sys = '先 say(awaitUser) 问用户，再用 send_to_worker 派活，做完 mark_done。';
  const out = withFullToolNames(sys, NAMES);
  assert.deepEqual(bareLeft(out), []);
  assert.ok(out.includes(`${TOOL_PREFIX}say(awaitUser)`));
  assert.ok(out.includes(`${TOOL_PREFIX}send_to_worker`));
  assert.ok(!out.includes(`${TOOL_PREFIX}${TOOL_PREFIX}`));
  assert.equal(withFullToolNames(out, NAMES), out);
});

test('只换整词：别的单词里含工具名的不动', () => {
  const t = 'essay saying say_more mark_done_x x_say say。update_status(…) `list_workers` mcp__errand__say';
  assert.equal(
    withFullToolNames(t, NAMES),
    `essay saying say_more mark_done_x x_say ${TOOL_PREFIX}say。${TOOL_PREFIX}update_status(…) \`${TOOL_PREFIX}list_workers\` mcp__errand__say`,
  );
});

test('relay 回的报错（mark_done 被拒的原文）里的简称也换掉', () => {
  const err = '失败：你写了建议下一步（…），但这次还没问过用户。先 say(awaitUser) 带 options 问用户，说不用再 mark_done（不带这条）。要的话先 request_confirm 合并';
  const out = withFullToolNames(err, NAMES);
  assert.deepEqual(bareLeft(out), []);
  assert.ok(out.includes(`先 ${TOOL_PREFIX}say(awaitUser)`));
});

test('工具说明里的简称也换掉；空文字、空名单原样返回', () => {
  for (const t of SECRETARY_OWN_TOOLS) assert.deepEqual(bareLeft(withFullToolNames(t.desc, NAMES)), [], t.name);
  assert.equal(withFullToolNames('', NAMES), '');
  assert.equal(withFullToolNames('say hi', []), 'say hi');
});

test('末尾说明列出完整调用名；简称调错后改用完整名调通，不算故障', () => {
  const note = toolNamesNote(['say', 'update_status']);
  assert.ok(note.includes(`${TOOL_PREFIX}say、${TOOL_PREFIX}update_status`));
  const w = new ToolWatch(NAMES);
  const use = (id: string, name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name }] } });
  const res = (id: string, text: string, is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: text }] } });
  w.observe(use('1', 'update_status'));
  assert.equal(w.observe(res('1', '<tool_use_error>Error: No such tool available: update_status</tool_use_error>', true))[0].kind, 'misnamed');
  w.observe(use('2', `${TOOL_PREFIX}update_status`));
  w.observe(res('2', '{"ok":true}'));
  assert.equal(w.summary(), undefined);
});

test('没有工具的轮次（判断、验收、转述、回看规矩）提示词原样发：动作名 restart_agent 不能换成工具全名（12-22 重启误转）', () => {
  for (const t of ['manager', 'accept', 'voice', 'habits'] as const) {
    const { system, tools, allNames } = awenRoundSpec(t);
    assert.equal(fullNameSystem(system, allNames, tools.map((x) => x.name)), system, t);
  }
  assert.match(awenRoundSpec('manager').system, /"action":"restart_agent"/);
  assert.ok(!peerAwenSpec({ trigger: 'manager' }).claudeSystem.includes(TOOL_PREFIX), '借来的型号也一样');
  const chat = awenRoundSpec('user');
  assert.ok(fullNameSystem(chat.system, chat.allNames, chat.tools.map((x) => x.name)).includes(TOOL_PREFIX + 'post_message'), '有工具的照旧换');
});
