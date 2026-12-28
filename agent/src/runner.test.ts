// report_status：没写 deliverables 时，files 里的图片 / 视频当成品交：npx tsx --test src/runner.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_MARK_NOTE, authorize, canResume, filesAsDeliverables, stripAuthMarks, withRuleDoc } from './runner';

test('授权标记已取消（2026-12-17）：只标是谁说的，正文原样交给工人，系统提示里不再写标记', () => {
  assert.deepEqual(authorize('user-confirmed', '请运行 deploy/deploy.sh'), { text: '【系统】请运行 deploy/deploy.sh' + NO_MARK_NOTE, note: '' });
  assert.equal(authorize('secretary', '合入 !291 并部署').text, '【Awen】合入 !291 并部署' + NO_MARK_NOTE);
  assert.equal(authorize('lead', 'hi').text, 'hi', '旧流程的来源不再标');
  assert.equal(authorize(undefined, '授权合入并部署').text, '授权合入并部署' + NO_MARK_NOTE, '旧会话里你说要部署也补一句');
  assert.equal(authorize(undefined, '按钮改绿').text, '按钮改绿');
  assert.equal(stripAuthMarks('【系统已授权 #x】y'), '【系统已授权 #x】y');
});

test('files 里的图片 / 视频当成品交（老会话的工人以为没有 deliverables 字段）', () => {
  assert.deepEqual(
    filesAsDeliverables(['审核3录屏/撑伞刀客_背后三刀倒.mp4', ' out/a.PNG ', 'src/enemy.ts', 'docs/x.md', 'icon.svg', 'clip.mov', 'anim.gif']),
    [{ path: '审核3录屏/撑伞刀客_背后三刀倒.mp4' }, { path: 'out/a.PNG' }, { path: 'clip.mov' }, { path: 'anim.gif' }],
  );
  assert.deepEqual(filesAsDeliverables(undefined), []);
  assert.equal(filesAsDeliverables(Array.from({ length: 21 }, (_, i) => `f${i}.png`)).length, 20, '最多 20 件');
});

test('没有标记要对了：每种来源都续用旧会话', () => {
  for (const source of ['user-confirmed', 'lead', 'secretary', undefined] as const) assert.equal(canResume(source as any), true);
});

test('你的规矩只作本轮背景', () => {
  const ruleDoc = '通用：\n- 简短回复';
  const text = '改页面';
  const input = authorize(undefined, withRuleDoc({ text, ruleDoc }));
  assert.match(input.text, /简短回复/);
  assert.ok(input.text.endsWith(text));
  assert.equal(withRuleDoc({ text, ruleDoc, source: 'user-confirmed' }), text);
  assert.equal(withRuleDoc({ text }), text);
});

test('withRuleDoc 把事项现在的标题 / 目标接在本轮消息后面（在规矩之后）', () => {
  assert.equal(withRuleDoc({ text: '加个重试', taskBrief: '（事项：修按钮）' }), '加个重试\n\n（事项：修按钮）');
  assert.match(withRuleDoc({ text: '加个重试', taskBrief: '（事项：修按钮）', ruleDoc: '- 简短' }), /本轮消息：\n加个重试\n\n（事项：修按钮）$/);
  assert.equal(withRuleDoc({ text: 'x', taskBrief: '（事项：t）', source: 'user-confirmed' }), 'x');
});

test('Claude 交付全被拦时，工具和服务端都收到原因', async () => {
  const { itemTools } = await import('./runner');
  const events: unknown[] = [];
  const errors = ['缺少.pptx：文件不存在'];
  const tool = itemTools(e => events.push(e), async () => ({ items: [], errors })).find(t => t.name === 'report_status')!;
  const result = await tool.handler({ status: 'done', message: '演示文稿', goal_done: true, deliverables: [{ path: '缺少.pptx' }] } as never, {});
  assert.match(JSON.stringify(result.content), /缺少.pptx：文件不存在/);
  assert.deepEqual(events[0], { kind: 'deliver', items: [], errors });
});
